package router

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/maphash"
	"io"
	"math"
	"net"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	// Every time zone's midnight falls on a quarter hour, so a day adds up from whole quarters.
	usageQuarter = 15 * time.Minute
	// The longest local day (a daylight-saving one) and the viewer's clock drift fit in this.
	usageKept = 26 * time.Hour
	// A connection the kernel saw close stays in its table 10 seconds or more (TCP after a
	// reset), so a read every 5 seconds sees each one's last count.
	usageEvery = 5 * time.Second
	// /proc/net/nf_conntrack walks the table from its start for every 4 KiB it returns, a cost
	// that grows with the square of the connections: a larger table is read less often, up to
	// every 20 seconds, and a connection reset in between loses what it carried since the last
	// read. kmod-nf-conntrack-netlink avoids both.
	usageProcLines    = 2000
	usageProcSlowest  = 4
	usageNetlinkRetry = 10 * time.Minute
	// A walk of the table can step over a connection when another is removed in front of it. A
	// connection is forgotten only when this many reads and usageForget passed without it: one
	// that comes back later is counted from zero, as a new one.
	usageGrace  = 3
	usageForget = 2 * time.Minute
	// Growth of an address no neighbour owns yet waits this many reads for the neighbour table.
	usagePending    = 12
	usageHostsEvery = 10 * time.Second
	usageLANEvery   = time.Minute
	usageSaveEvery  = time.Minute
)

const (
	conntrackTable = "/proc/net/nf_conntrack"
	usageRun       = RunDir + "/usage.json"
	usageDisk      = Root + "/private/usage.json"
)

// errNoNetlink: the kernel has no conntrack netlink (kmod-nf-conntrack-netlink).
var errNoNetlink = errors.New("conntrack netlink unavailable")

// DeviceUsage is what one device sent (Up) and received (Down), in bytes.
type DeviceUsage struct {
	Up   uint64 `json:"up"`
	Down uint64 `json:"down"`
}

// Usage adds up each LAN device's traffic from the kernel's connection tracking, which every
// flow of a device passes, proxied or direct; fw4's flowtable keeps counting offloaded flows
// there. The core's own connections leave with a router address and count for no device.
type Usage struct {
	mu       sync.Mutex
	quarters map[string]map[int64]*DeviceUsage // device MAC → quarter start (Unix ms)
	counted  bool                              // a read of the table carried byte counts
	unsaved  bool

	// Only the goroutine that reads the table touches the rest.
	flows         map[uint64]*trackedFlow
	now           time.Time // of the read under way
	pass          uint32
	gen           uint32 // changes with what attribute() knows
	read          bool
	viaNetlink    bool
	netlinkFailed time.Time
	hash          maphash.Hash
	lan           []netip.Prefix
	ifaces        map[string]bool
	local         map[netip.Addr]bool
	hosts         map[netip.Addr]usageHost
	lanAt         time.Time
	hostsAt       time.Time
	grew          map[netip.Addr]*pendingUsage
	quarter       int64
	savePath      []string
}

// ctFlow is one connection as connection tracking has it: the original direction src→dst,
// the reply from replySrc, and the bytes each direction carried. key names the connection.
type ctFlow struct {
	key                uint64
	src, dst, replySrc netip.Addr
	out, back          uint64
}

type trackedFlow struct {
	device  netip.Addr // none: no device's internet traffic, as far as the last check knew
	inbound bool       // started from outside: the reply direction is the device's upload
	checked uint32
	seen    uint32
	seenAt  time.Time
	out     uint64
	back    uint64
}

type pendingUsage struct {
	DeviceUsage
	waited int
}

type usageHost struct {
	mac  string
	seen time.Time
}

func NewUsage() *Usage {
	u := &Usage{quarters: map[string]map[int64]*DeviceUsage{}, flows: map[uint64]*trackedFlow{}, gen: 1,
		hosts: map[netip.Addr]usageHost{}, grew: map[netip.Addr]*pendingUsage{}, savePath: []string{usageRun, usageDisk}}
	u.hash.SetSeed(maphash.MakeSeed())
	return u
}

// Run reads the table until ctx ends, keeping the counts in the run directory, where a restart
// the same boot finds them.
func (u *Usage) Run(ctx context.Context) {
	for _, path := range u.savePath {
		if u.load(path, time.Now()) {
			break
		}
	}
	saved := time.Now()
	for {
		now := time.Now()
		wait := u.poll(ctx, now)
		if u.unsaved && now.Sub(saved) >= usageSaveEvery {
			u.save(u.savePath[:1], now)
			saved = now
		}
		select {
		case <-ctx.Done():
			u.save(u.savePath[:1], time.Now())
			return
		case <-time.After(wait):
		}
	}
}

// Keep saves the counts on disk too, where a reboot the same day finds them.
func (u *Usage) Keep() { u.save(u.savePath, time.Now()) }

// poll reads the table once, over netlink if the kernel has it, and says when to read again.
func (u *Usage) poll(ctx context.Context, now time.Time) time.Duration {
	if now.Sub(u.lanAt) >= usageLANEvery {
		u.refreshLAN(ctx, now)
	}
	lines := 0
	counted, err := u.measure(now, func(visit func(ctFlow)) (bool, error) {
		if u.netlinkFailed.IsZero() || now.Sub(u.netlinkFailed) >= usageNetlinkRetry {
			counted, err := dumpConntrack(&u.hash, func() { u.use(true) }, visit)
			if !errors.Is(err, errNoNetlink) {
				return counted, err
			}
			u.netlinkFailed = now
		}
		f, err := os.Open(conntrackTable)
		if err != nil {
			return false, err
		}
		defer f.Close()
		u.use(false)
		var counted bool
		counted, lines, err = readProcTable(f, &u.hash, visit)
		return counted, err
	})
	if err == nil {
		u.setCounted(counted)
	}
	for ip := range u.grew {
		if _, ok := u.hosts[ip]; !ok && now.Sub(u.hostsAt) >= usageHostsEvery {
			u.refreshHosts(ctx, now)
			break
		}
	}
	u.credit(now)
	return usageEvery * time.Duration(min(usageProcSlowest, max(1, lines/usageProcLines)))
}

// use names the source of this read. The two name connections differently, so after a switch
// counting starts over from what the connections carry now.
func (u *Usage) use(netlink bool) {
	if u.viaNetlink != netlink {
		u.viaNetlink, u.read = netlink, false
		clear(u.flows)
	}
}

func (u *Usage) setCounted(v bool) {
	u.mu.Lock()
	u.counted = v
	u.mu.Unlock()
}

// refreshLAN reads the managed LAN interfaces, their prefixes and the router's own addresses.
// A failed read keeps the last good one.
func (u *Usage) refreshLAN(ctx context.Context, now time.Time) {
	u.lanAt = now
	lan, err := managedLAN(strings.Fields(uci(ctx, "network")), true, func(name string) (netifStatus, error) {
		var status netifStatus
		return status, jsonCmd(ctx, &status, "ubus", "call", "network.interface."+name, "status")
	})
	if err == nil {
		u.lan, u.ifaces = nil, map[string]bool{}
		for dev, prefixes := range lan {
			u.ifaces[dev] = true
			u.lan = append(u.lan, prefixes...)
		}
	}
	if addrs, err := net.InterfaceAddrs(); err == nil {
		u.local = map[netip.Addr]bool{}
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a.String()); err == nil {
				u.local[p.Addr().Unmap()] = true
			}
		}
	}
	u.refreshHosts(ctx, now)
}

// refreshHosts maps the LAN neighbours' addresses to their MACs. A device that left keeps its
// addresses for an hour, as the connections it had stay in the table a while.
func (u *Usage) refreshHosts(ctx context.Context, now time.Time) {
	u.hostsAt = now
	u.gen++
	// The neighbour table, read last, has the final word over a lease.
	if b, err := os.ReadFile("/tmp/dhcp.leases"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			s := strings.Fields(line)
			if len(s) < 3 {
				continue
			}
			expiry, err := strconv.ParseInt(s[0], 10, 64)
			if ip, err2 := netip.ParseAddr(s[2]); err == nil && err2 == nil && (expiry == 0 || expiry >= now.Unix()) && u.inLAN(ip) {
				u.addHost(s[1], s[2], now)
			}
		}
	}
	if neighbours, err := readNeighbors(ctx); err == nil {
		for _, n := range neighbours {
			if u.ifaces[n.Interface] {
				u.addHost(n.MAC, n.IP, now)
			}
		}
	}
	for ip, h := range u.hosts {
		if now.Sub(h.seen) > time.Hour {
			delete(u.hosts, ip)
		}
	}
}

func (u *Usage) addHost(mac, addr string, now time.Time) {
	hw, err := net.ParseMAC(mac)
	ip, err2 := netip.ParseAddr(addr)
	if err != nil || err2 != nil || len(hw) != 6 || hw[0]&1 != 0 || u.local[ip] {
		return
	}
	u.hosts[ip] = usageHost{mac: hw.String(), seen: now}
}

func (u *Usage) inLAN(ip netip.Addr) bool {
	for _, p := range u.lan {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// device says whether an address is a LAN device's.
func (u *Usage) device(ip netip.Addr) bool {
	if u.local[ip] {
		return false
	}
	_, known := u.hosts[ip]
	return known || u.inLAN(ip)
}

// inside says whether an address is the router's, the LAN's, private or not routed at all:
// traffic to it is not internet traffic.
func (u *Usage) inside(ip netip.Addr) bool {
	return u.local[ip] || u.device(ip) || ip.IsPrivate() || !ip.IsGlobalUnicast()
}

// attribute names the device a connection belongs to: the one that opened it to the internet
// (through the core or not, as tproxy and redirect keep the original destination), or the one
// an outside connection reached (a port forward, an open IPv6 port).
func (u *Usage) attribute(c ctFlow) (device netip.Addr, inbound bool) {
	switch {
	case u.device(c.src) && !u.inside(c.dst):
		return c.src, false
	case u.device(c.replySrc) && !u.inside(c.src):
		return c.replySrc, true
	}
	return netip.Addr{}, false
}

// measure reads one copy of the table through entries, adding each device address's growth
// since the last read to grew. The first read only sets where counting starts. counted is
// false when the kernel keeps no byte counts (nf_conntrack_acct off).
func (u *Usage) measure(now time.Time, entries func(visit func(ctFlow)) (bool, error)) (counted bool, err error) {
	u.pass++
	u.now = now
	if counted, err = entries(u.observe); err != nil {
		return false, err
	}
	for key, f := range u.flows {
		if u.pass-f.seen >= usageGrace && now.Sub(f.seenAt) >= usageForget {
			delete(u.flows, key)
		}
	}
	u.read = true
	return counted, nil
}

func (u *Usage) observe(c ctFlow) {
	f := u.flows[c.key]
	if f == nil {
		f = &trackedFlow{}
		if !u.read {
			f.out, f.back = c.out, c.back
		}
		u.flows[c.key] = f
	}
	f.seen, f.seenAt = u.pass, u.now
	if !f.device.IsValid() && f.checked != u.gen {
		f.checked = u.gen
		f.device, f.inbound = u.attribute(c)
	}
	out, back := growth(f.out, c.out), growth(f.back, c.back)
	f.out, f.back = c.out, c.back
	if !f.device.IsValid() || out == 0 && back == 0 {
		return
	}
	if f.inbound {
		out, back = back, out
	}
	g := u.grew[f.device]
	if g == nil {
		g = &pendingUsage{}
		u.grew[f.device] = g
	}
	g.Up += out
	g.Down += back
}

// growth is how much a count grew; a smaller one belongs to a new connection under the same name.
func growth(was, now uint64) uint64 {
	if now < was {
		return now
	}
	return now - was
}

// credit adds grew to each device's current quarter. Growth of an address no neighbour owns
// waits a minute for one, then is dropped.
func (u *Usage) credit(now time.Time) {
	quarter := now.Truncate(usageQuarter).UnixMilli()
	u.mu.Lock()
	defer u.mu.Unlock()
	if quarter != u.quarter {
		u.quarter = quarter
		u.prune(now)
	}
	for ip, g := range u.grew {
		h, ok := u.hosts[ip]
		if !ok {
			if g.waited++; g.waited > usagePending {
				delete(u.grew, ip)
			}
			continue
		}
		delete(u.grew, ip)
		q := u.quarters[h.mac]
		if q == nil {
			q = map[int64]*DeviceUsage{}
			u.quarters[h.mac] = q
		}
		d := q[quarter]
		if d == nil {
			d = &DeviceUsage{}
			q[quarter] = d
		}
		d.Up += g.Up
		d.Down += g.Down
		u.unsaved = true
	}
}

func (u *Usage) prune(now time.Time) {
	oldest := now.Add(-usageKept).UnixMilli()
	for mac, q := range u.quarters {
		for start := range q {
			if start < oldest {
				delete(q, start)
			}
		}
		if len(q) == 0 {
			delete(u.quarters, mac)
		}
	}
}

// Today is each device's traffic over the viewer's day so far, elapsed since their midnight,
// and false when the router keeps no counts. The viewer's midnight is a quarter hour on the
// router's clock too, unless the two clocks drift apart by more than half of one.
func (u *Usage) Today(now time.Time, elapsed time.Duration) (map[string]DeviceUsage, bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if !u.counted || elapsed <= 0 {
		return nil, false
	}
	since := now.Add(-min(elapsed, usageKept)).Round(usageQuarter).UnixMilli()
	out := map[string]DeviceUsage{}
	for mac, q := range u.quarters {
		total := DeviceUsage{}
		for start, d := range q {
			if start >= since {
				total.Up += d.Up
				total.Down += d.Down
			}
		}
		out[mac] = total
	}
	return out, true
}

// Fill sets each device's Today, leaving it out when the router keeps no counts.
func (u *Usage) Fill(devices []Device, now time.Time, elapsed time.Duration) {
	today, ok := u.Today(now, elapsed)
	if !ok {
		return
	}
	for i := range devices {
		d := today[devices[i].MAC]
		devices[i].Today = &d
	}
}

type usageFile struct {
	Devices map[string][][3]int64 `json:"devices"`
}

func (u *Usage) save(paths []string, now time.Time) {
	u.mu.Lock()
	u.prune(now)
	file := usageFile{Devices: map[string][][3]int64{}}
	for mac, q := range u.quarters {
		for start, d := range q {
			file.Devices[mac] = append(file.Devices[mac], [3]int64{start, int64(d.Up), int64(d.Down)})
		}
	}
	u.unsaved = false
	u.mu.Unlock()
	b, err := json.Marshal(file)
	if err != nil {
		return
	}
	for _, path := range paths {
		_ = Atomic(path, b, 0600)
	}
}

func (u *Usage) load(path string, now time.Time) bool {
	b, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var file usageFile
	if json.Unmarshal(b, &file) != nil {
		return false
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	for mac, rows := range file.Devices {
		hw, err := net.ParseMAC(mac)
		if err != nil || len(hw) != 6 {
			continue
		}
		for _, r := range rows {
			if r[1] < 0 || r[2] < 0 || r[0]%usageQuarter.Milliseconds() != 0 {
				continue
			}
			q := u.quarters[hw.String()]
			if q == nil {
				q = map[int64]*DeviceUsage{}
				u.quarters[hw.String()] = q
			}
			q[r[0]] = &DeviceUsage{Up: uint64(r[1]), Down: uint64(r[2])}
		}
	}
	u.prune(now)
	return true
}

// readProcTable visits the connections of /proc/net/nf_conntrack and counts its lines.
func readProcTable(table io.Reader, h *maphash.Hash, visit func(ctFlow)) (counted bool, lines int, err error) {
	withBytes := 0
	sc := bufio.NewScanner(table)
	sc.Buffer(make([]byte, 0, 64<<10), 64<<10)
	for sc.Scan() {
		if len(bytes.TrimSpace(sc.Bytes())) == 0 {
			continue
		}
		lines++
		if c, ok := parseConntrack(sc.Bytes(), h); ok {
			withBytes++
			visit(c)
		}
	}
	return lines == 0 || withBytes > 0, lines, sc.Err()
}

// parseConntrack reads one line of /proc/net/nf_conntrack:
//
//	ipv4 2 tcp 6 7440 ESTABLISHED src=192.168.1.20 dst=203.0.113.9 sport=50312 dport=443 packets=9 bytes=1204 src=203.0.113.9 dst=192.168.1.20 sport=443 dport=50312 packets=11 bytes=8810 [ASSURED] mark=0 zone=0 use=2
//
// The protocol, the original direction's tuple and the zone name the connection. A line
// without byte counts is not read.
func parseConntrack(line []byte, h *maphash.Hash) (c ctFlow, ok bool) {
	var proto, zone, src, dst, replySrc []byte
	var srcs, dsts, counts int
	tupleFrom, tupleTo := -1, -1
	for at, field := 0, 0; at < len(line); field++ {
		for at < len(line) && line[at] == ' ' {
			at++
		}
		end := bytes.IndexByte(line[at:], ' ')
		if end < 0 {
			end = len(line)
		} else {
			end += at
		}
		tok := line[at:end]
		key, value, pair := bytes.Cut(tok, []byte{'='})
		switch {
		case len(tok) == 0:
		case field == 2:
			proto = tok
		case !pair:
		case string(key) == "src":
			if srcs++; srcs == 1 {
				src, tupleFrom = value, at
			} else if srcs == 2 {
				replySrc = value
			}
		case string(key) == "dst":
			if dsts++; dsts == 1 {
				dst = value
			}
		case string(key) == "packets":
			if tupleTo < 0 {
				tupleTo = at
			}
		case string(key) == "bytes":
			n, valid := parseCount(value)
			if !valid {
				return c, false
			}
			if counts++; counts == 1 {
				c.out = n
			} else if counts == 2 {
				c.back = n
			}
		case string(key) == "zone":
			zone = tok
		}
		at = end
	}
	if proto == nil || counts != 2 || srcs < 2 || dsts < 1 || tupleFrom < 0 || tupleTo < tupleFrom {
		return c, false
	}
	var err1, err2, err3 error
	c.src, err1 = netip.ParseAddr(string(src))
	c.dst, err2 = netip.ParseAddr(string(dst))
	c.replySrc, err3 = netip.ParseAddr(string(replySrc))
	if err1 != nil || err2 != nil || err3 != nil {
		return c, false
	}
	h.Reset()
	h.Write(proto)
	h.Write(line[tupleFrom:tupleTo])
	h.Write(zone)
	c.key = h.Sum64()
	return c, true
}

func parseCount(b []byte) (n uint64, ok bool) {
	if len(b) == 0 {
		return 0, false
	}
	for _, d := range b {
		if d < '0' || d > '9' || n > (math.MaxUint64-uint64(d-'0'))/10 {
			return 0, false
		}
		n = n*10 + uint64(d-'0')
	}
	return n, true
}

// Netlink and ctnetlink numbers, from linux/netlink.h and linux/netfilter/nfnetlink_conntrack.h.
const (
	nlmsgError         = 2
	nlmsgDone          = 3
	nfnlSubsysCT       = 1
	ipctnlMsgCtNew     = 0
	ipctnlMsgCtGet     = 1
	ctaTupleOrig       = 1
	ctaTupleReply      = 2
	ctaCountersOrig    = 9
	ctaCountersReply   = 10
	ctaID              = 12
	ctaZone            = 18
	ctaTupleIP         = 1
	ctaIPv4Src         = 1
	ctaIPv4Dst         = 2
	ctaIPv6Src         = 3
	ctaIPv6Dst         = 4
	ctaCountersBytes   = 2
	ctaCounters32Bytes = 4
)

// ctBatch reads one receive of a conntrack dump. visit sees every entry and whether it carried
// byte counts; done is the end of the dump.
func ctBatch(b []byte, h *maphash.Hash, visit func(c ctFlow, counted bool)) (done bool, err error) {
	for len(b) >= 16 {
		n := int(binary.NativeEndian.Uint32(b))
		if n < 16 || n > len(b) {
			return false, errors.New("truncated netlink message")
		}
		typ, data := binary.NativeEndian.Uint16(b[4:]), b[16:n]
		b = b[min((n+3)&^3, len(b)):]
		switch typ {
		case nlmsgDone:
			return true, nil
		case nlmsgError:
			if len(data) >= 4 {
				if code := int32(binary.NativeEndian.Uint32(data)); code != 0 {
					return false, syscall.Errno(-code)
				}
			}
			return true, nil
		case nfnlSubsysCT<<8 | ipctnlMsgCtNew:
			// A nfgenmsg comes before the attributes.
			if len(data) >= 4 {
				visit(parseCTEntry(data[4:], h))
			}
		}
	}
	return false, nil
}

// parseCTEntry reads a conntrack entry's attributes. The original tuple, the zone and the
// entry's id name the connection.
func parseCTEntry(b []byte, h *maphash.Hash) (c ctFlow, counted bool) {
	var orig, zone, id []byte
	var out, back bool
	nlAttrs(b, func(t uint16, v []byte) {
		switch t {
		case ctaTupleOrig:
			orig = v
			c.src, c.dst = ctTuple(v)
		case ctaTupleReply:
			c.replySrc, _ = ctTuple(v)
		case ctaCountersOrig:
			c.out, out = ctBytes(v)
		case ctaCountersReply:
			c.back, back = ctBytes(v)
		case ctaID:
			id = v
		case ctaZone:
			zone = v
		}
	})
	h.Reset()
	h.Write(orig)
	h.Write(zone)
	h.Write(id)
	c.key = h.Sum64()
	return c, out && back && c.src.IsValid() && c.dst.IsValid() && c.replySrc.IsValid()
}

func ctTuple(b []byte) (src, dst netip.Addr) {
	nlAttrs(b, func(t uint16, v []byte) {
		if t != ctaTupleIP {
			return
		}
		nlAttrs(v, func(t uint16, v []byte) {
			var a netip.Addr
			switch {
			case (t == ctaIPv4Src || t == ctaIPv4Dst) && len(v) == 4:
				a = netip.AddrFrom4([4]byte(v))
			case (t == ctaIPv6Src || t == ctaIPv6Dst) && len(v) == 16:
				a = netip.AddrFrom16([16]byte(v))
			default:
				return
			}
			if t == ctaIPv4Src || t == ctaIPv6Src {
				src = a
			} else {
				dst = a
			}
		})
	})
	return src, dst
}

func ctBytes(b []byte) (n uint64, ok bool) {
	nlAttrs(b, func(t uint16, v []byte) {
		switch {
		case t == ctaCountersBytes && len(v) == 8:
			n, ok = binary.BigEndian.Uint64(v), true
		case t == ctaCounters32Bytes && len(v) == 4:
			n, ok = uint64(binary.BigEndian.Uint32(v)), true
		}
	})
	return n, ok
}

// nlAttrs calls f with each netlink attribute's type, without its flags, and value.
func nlAttrs(b []byte, f func(t uint16, v []byte)) {
	for len(b) >= 4 {
		n := int(binary.NativeEndian.Uint16(b))
		if n < 4 || n > len(b) {
			return
		}
		f(binary.NativeEndian.Uint16(b[2:])&0x3fff, b[4:n])
		b = b[min((n+3)&^3, len(b)):]
	}
}
