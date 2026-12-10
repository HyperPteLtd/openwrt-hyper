package router

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net/netip"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	phone  = "aa:00:00:00:00:20"
	laptop = "aa:00:00:00:00:30"
)

func testUsage(now time.Time) *Usage {
	u := NewUsage()
	u.lan = []netip.Prefix{netip.MustParsePrefix("192.168.1.0/24"), netip.MustParsePrefix("2001:db8:1::/64")}
	u.local = map[netip.Addr]bool{}
	for _, a := range []string{"192.168.1.1", "203.0.113.2", "2001:db8:1::1", "127.0.0.1"} {
		u.local[netip.MustParseAddr(a)] = true
	}
	u.addHost(phone, "192.168.1.20", now)
	u.addHost(laptop, "192.168.1.30", now)
	u.addHost(laptop, "2001:db8:1::30", now)
	return u
}

// flowLine is a /proc/net/nf_conntrack entry: the original direction src→dst and the reply
// from replySrc to replyDst.
func flowLine(proto, src, dst string, sport, dport int, out uint64, replySrc, replyDst string, back uint64) string {
	family, number := "ipv4     2", map[string]int{"tcp": 6, "udp": 17}[proto]
	if strings.Contains(src, ":") {
		family = "ipv6     10"
	}
	state := ""
	if proto == "tcp" {
		state = "ESTABLISHED "
	}
	return fmt.Sprintf("%s %s      %d 7438 %ssrc=%s dst=%s sport=%d dport=%d packets=3 bytes=%d src=%s dst=%s sport=%d dport=%d packets=4 bytes=%d [ASSURED] mark=0 zone=0 use=2",
		family, proto, number, state, src, dst, sport, dport, out, replySrc, replyDst, dport, sport, back)
}

// read passes the lines to u as one read of /proc/net/nf_conntrack.
func read(t *testing.T, u *Usage, now time.Time, lines ...string) {
	t.Helper()
	counted, err := u.measure(now, func(visit func(ctFlow)) (bool, error) {
		u.use(false)
		counted, _, err := readProcTable(strings.NewReader(strings.Join(append(lines, ""), "\n")), &u.hash, visit)
		return counted, err
	})
	if err != nil || !counted {
		t.Fatal(counted, err)
	}
	u.setCounted(counted)
	u.credit(now)
}

func today(u *Usage, now time.Time, elapsed time.Duration) map[string]DeviceUsage {
	devices := []Device{{MAC: phone}, {MAC: laptop}}
	u.Fill(devices, now, elapsed)
	out := map[string]DeviceUsage{}
	for _, d := range devices {
		if d.Today != nil {
			out[d.MAC] = *d.Today
		}
	}
	return out
}

func TestUsageCountsEachDevicesInternetTrafficProxiedAndDirect(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	u := testUsage(now)
	table := func(scale uint64) []string {
		return []string{
			// The phone through the core: tproxy keeps the destination.
			flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, 100*scale, "93.184.216.34", "192.168.1.20", 1000*scale),
			// The phone through redirect: the reply comes from the router.
			flowLine("tcp", "192.168.1.20", "198.18.0.7", 50001, 443, 10*scale, "192.168.1.1", "192.168.1.20", 20*scale),
			// The laptop direct, masqueraded.
			flowLine("udp", "192.168.1.30", "1.1.1.1", 40000, 443, 7*scale, "1.1.1.1", "203.0.113.2", 70*scale),
			// The laptop over IPv6, as the kernel writes it.
			flowLine("tcp", "2001:0db8:0001:0000:0000:0000:0000:0030", "2606:4700:0000:0000:0000:0000:0000:1111", 40001, 443, 5*scale, "2606:4700:0000:0000:0000:0000:0000:1111", "2001:0db8:0001:0000:0000:0000:0000:0030", 50*scale),
			// A port forward to the laptop: it sends the replies.
			flowLine("tcp", "198.51.100.7", "203.0.113.2", 61000, 8080, 3*scale, "192.168.1.30", "198.51.100.7", 300*scale),
			// None of these are a device's internet traffic: DNS from the router, the router's
			// page on its WAN address, a LAN share, the core's own connection, discovery, a VPN
			// peer's subnet and a peer reaching in.
			flowLine("udp", "192.168.1.20", "192.168.1.1", 53000, 53, 9*scale, "192.168.1.1", "192.168.1.20", 9*scale),
			flowLine("tcp", "192.168.1.20", "203.0.113.2", 50005, 443, 9*scale, "203.0.113.2", "192.168.1.20", 9*scale),
			flowLine("tcp", "192.168.1.20", "192.168.1.30", 50002, 445, 9*scale, "192.168.1.30", "192.168.1.20", 9*scale),
			flowLine("tcp", "203.0.113.2", "198.51.100.9", 52000, 443, 9*scale, "198.51.100.9", "203.0.113.2", 9*scale),
			flowLine("udp", "192.168.1.20", "239.255.255.250", 1900, 1900, 9*scale, "239.255.255.250", "192.168.1.20", 9*scale),
			flowLine("tcp", "192.168.1.20", "10.8.0.5", 50003, 22, 9*scale, "10.8.0.5", "192.168.1.20", 9*scale),
			flowLine("tcp", "10.8.0.5", "192.168.1.30", 50004, 445, 9*scale, "192.168.1.30", "10.8.0.5", 9*scale),
		}
	}
	// What the connections carried before counting started is not today's.
	read(t, u, now, table(1)...)
	if got := today(u, now, 9*time.Hour); got[phone] != (DeviceUsage{}) || got[laptop] != (DeviceUsage{}) {
		t.Fatal(got)
	}
	read(t, u, now.Add(5*time.Second), table(3)...)
	got := today(u, now, 9*time.Hour)
	if want := (DeviceUsage{Up: 2 * 110, Down: 2 * 1020}); got[phone] != want {
		t.Fatalf("phone %+v, want %+v", got[phone], want)
	}
	if want := (DeviceUsage{Up: 2 * (7 + 5 + 300), Down: 2 * (70 + 50 + 3)}); got[laptop] != want {
		t.Fatalf("laptop %+v, want %+v", got[laptop], want)
	}
}

func TestUsageCountsNewAndReusedConnectionsWhole(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	u := testUsage(now)
	read(t, u, now, flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, 500, "93.184.216.34", "192.168.1.20", 5000))
	read(t, u, now,
		flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, 600, "93.184.216.34", "192.168.1.20", 5100),
		flowLine("tcp", "192.168.1.20", "93.184.216.35", 50003, 443, 40, "93.184.216.35", "192.168.1.20", 400))
	// The first connection closed and the same ports opened again, smaller.
	read(t, u, now, flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, 30, "93.184.216.34", "192.168.1.20", 300))
	if got, want := today(u, now, time.Hour)[phone], (DeviceUsage{Up: 100 + 40 + 30, Down: 100 + 400 + 300}); got != want {
		t.Fatalf("%+v, want %+v", got, want)
	}
}

// A walk of the table can miss a connection when another one in front of it is removed.
func TestUsageCountsOnlyTheGrowthOfAConnectionOneReadMissed(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	u := testUsage(now)
	big := func(out, back uint64) string {
		return flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, out, "93.184.216.34", "192.168.1.20", back)
	}
	read(t, u, now, big(1<<30, 5<<30))
	// Even missed by several reads in a row, a connection is remembered for a while.
	for i := range usageGrace + 1 {
		read(t, u, now.Add(time.Duration(i+1)*20*time.Second))
	}
	read(t, u, now.Add(100*time.Second), big(1<<30+10, 5<<30+200))
	if got := today(u, now, time.Hour)[phone]; got != (DeviceUsage{Up: 10, Down: 200}) {
		t.Fatal(got)
	}
	read(t, u, now.Add(110*time.Second))
	read(t, u, now.Add(120*time.Second))
	if len(u.flows) != 1 {
		t.Fatalf("a connection was forgotten after %d reads", 2)
	}
	read(t, u, now.Add(100*time.Second+usageForget))
	if len(u.flows) != 0 {
		t.Fatalf("closed connections are still tracked: %d", len(u.flows))
	}
}

func TestUsageWaitsForTheNeighbourOfANewAddress(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	u := testUsage(now)
	read(t, u, now)
	read(t, u, now, flowLine("tcp", "192.168.1.40", "93.184.216.34", 50000, 443, 500, "93.184.216.34", "192.168.1.40", 5000))
	read(t, u, now, flowLine("tcp", "192.168.1.99", "93.184.216.34", 50001, 443, 7, "93.184.216.34", "192.168.1.99", 7))
	u.addHost(phone, "192.168.1.40", now)
	read(t, u, now)
	if got := today(u, now, time.Hour)[phone]; got != (DeviceUsage{Up: 500, Down: 5000}) {
		t.Fatal(got)
	}
	// An address no neighbour ever owns is given up after a minute.
	for range usagePending {
		read(t, u, now)
	}
	if len(u.grew) != 0 {
		t.Fatal(u.grew)
	}
}

// Until the LAN is known no connection is a device's; one becomes so with what it carries
// from then on, not before.
func TestUsageCountsAConnectionFromWhenItsDeviceIsKnown(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	u := testUsage(now)
	lan := u.lan
	u.lan, u.hosts = nil, map[netip.Addr]usageHost{}
	flow := func(n uint64) string {
		return flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, n, "93.184.216.34", "192.168.1.20", 10*n)
	}
	read(t, u, now, flow(100))
	read(t, u, now, flow(200))
	u.lan = lan
	u.addHost(phone, "192.168.1.20", now)
	u.gen++
	read(t, u, now, flow(250))
	if got := today(u, now, time.Hour)[phone]; got != (DeviceUsage{Up: 50, Down: 500}) {
		t.Fatal(got)
	}
}

func TestUsageStartsOverWhenTheTableComesFromElsewhere(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	u := testUsage(now)
	read(t, u, now, flowLine("tcp", "192.168.1.20", "93.184.216.34", 50000, 443, 100, "93.184.216.34", "192.168.1.20", 1000))
	netlink := func(b []byte) {
		t.Helper()
		if _, err := u.measure(now, func(visit func(ctFlow)) (bool, error) {
			u.use(true)
			_, err := ctBatch(b, &u.hash, func(c ctFlow, counted bool) { visit(c) })
			return true, err
		}); err != nil {
			t.Fatal(err)
		}
		u.credit(now)
	}
	netlink(ctMessage(t, "192.168.1.20", "93.184.216.34", 300, "93.184.216.34", 3000, 7))
	if got := today(u, now, time.Hour)[phone]; got != (DeviceUsage{}) {
		t.Fatalf("a connection named anew is counted again: %+v", got)
	}
	netlink(ctMessage(t, "192.168.1.20", "93.184.216.34", 330, "93.184.216.34", 3300, 7))
	if got := today(u, now, time.Hour)[phone]; got != (DeviceUsage{Up: 30, Down: 300}) {
		t.Fatal(got)
	}
}

// ctMessage is a TCP connection's entry in a ctnetlink dump, leaving out the omitted attributes.
func ctMessage(t *testing.T, src, dst string, out uint64, replySrc string, back uint64, id uint32, omit ...uint16) []byte {
	t.Helper()
	attr := func(typ uint16, v []byte) []byte {
		b := binary.NativeEndian.AppendUint16(nil, uint16(4+len(v)))
		b = binary.NativeEndian.AppendUint16(b, typ)
		b = append(b, v...)
		for len(b)%4 != 0 {
			b = append(b, 0)
		}
		return b
	}
	nested := func(typ uint16, parts ...[]byte) []byte {
		return attr(typ|0x8000, slices.Concat(parts...))
	}
	ip := func(typ uint16, s string) []byte {
		a := netip.MustParseAddr(s)
		if a.Is4() {
			return attr(typ, a.AsSlice())
		}
		return attr(typ+2, a.AsSlice())
	}
	tuple := func(typ uint16, from, to string) []byte {
		return nested(typ,
			nested(ctaTupleIP, ip(ctaIPv4Src, from), ip(ctaIPv4Dst, to)),
			nested(2, attr(1, []byte{6}), attr(2, []byte{0xc3, 0x50}), attr(3, []byte{0x01, 0xbb})))
	}
	counters := func(typ uint16, n uint64) []byte {
		return nested(typ, attr(1, binary.BigEndian.AppendUint64(nil, 3)), attr(ctaCountersBytes, binary.BigEndian.AppendUint64(nil, n)))
	}
	parts := map[uint16][]byte{
		ctaTupleOrig:     tuple(ctaTupleOrig, src, dst),
		ctaTupleReply:    tuple(ctaTupleReply, replySrc, src),
		ctaCountersOrig:  counters(ctaCountersOrig, out),
		ctaCountersReply: counters(ctaCountersReply, back),
		ctaID:            attr(ctaID, binary.BigEndian.AppendUint32(nil, id)),
	}
	body := []byte{0, 0, 0, 0}
	for _, typ := range []uint16{ctaTupleOrig, ctaTupleReply, ctaCountersOrig, ctaCountersReply, ctaID} {
		if !slices.Contains(omit, typ) {
			body = append(body, parts[typ]...)
		}
	}
	return netlinkMessage(nfnlSubsysCT<<8|ipctnlMsgCtNew, body)
}

func netlinkMessage(typ uint16, body []byte) []byte {
	b := binary.NativeEndian.AppendUint32(nil, uint32(16+len(body)))
	b = binary.NativeEndian.AppendUint16(b, typ)
	b = binary.NativeEndian.AppendUint16(b, 2) // NLM_F_MULTI
	b = binary.NativeEndian.AppendUint32(b, 1)
	b = binary.NativeEndian.AppendUint32(b, 0)
	return append(b, body...)
}

func TestConntrackDumpEntriesAreRead(t *testing.T) {
	u := NewUsage()
	batch := slices.Concat(
		ctMessage(t, "192.168.1.20", "93.184.216.34", 100, "93.184.216.34", 1000, 1),
		ctMessage(t, "2001:db8:1::30", "2606:4700::1111", 5, "2606:4700::1111", 50, 2),
		ctMessage(t, "192.168.1.20", "93.184.216.34", 100, "93.184.216.34", 1000, 3, ctaCountersOrig, ctaCountersReply))
	var seen []ctFlow
	var withBytes []bool
	done, err := ctBatch(batch, &u.hash, func(c ctFlow, counted bool) { seen, withBytes = append(seen, c), append(withBytes, counted) })
	if err != nil || done || len(seen) != 3 {
		t.Fatal(done, err, len(seen))
	}
	want := []ctFlow{
		{src: netip.MustParseAddr("192.168.1.20"), dst: netip.MustParseAddr("93.184.216.34"), replySrc: netip.MustParseAddr("93.184.216.34"), out: 100, back: 1000},
		{src: netip.MustParseAddr("2001:db8:1::30"), dst: netip.MustParseAddr("2606:4700::1111"), replySrc: netip.MustParseAddr("2606:4700::1111"), out: 5, back: 50},
	}
	for i, w := range want {
		w.key = seen[i].key
		if seen[i] != w || !withBytes[i] {
			t.Fatalf("entry %d: %+v, want %+v", i, seen[i], w)
		}
	}
	if withBytes[2] {
		t.Fatal("an entry without counters carried bytes")
	}
	if seen[0].key == seen[2].key {
		t.Fatal("entries with different ids share a name")
	}
	if done, err = ctBatch(netlinkMessage(nlmsgDone, []byte{0, 0, 0, 0}), &u.hash, nil); !done || err != nil {
		t.Fatal(done, err)
	}
	// Without kmod-nf-conntrack-netlink nfnetlink answers EINVAL.
	code := -int32(syscall.EINVAL)
	refusal := netlinkMessage(nlmsgError, binary.NativeEndian.AppendUint32(nil, uint32(code)))
	if _, err = ctBatch(refusal, &u.hash, nil); !errors.Is(err, syscall.EINVAL) {
		t.Fatal(err)
	}
}

func TestUsageDayStartsAtTheViewersMidnight(t *testing.T) {
	// 01:07 in UTC+8 is 17:07 UTC the day before.
	now := time.Date(2026, 12, 9, 17, 7, 0, 0, time.UTC)
	u := testUsage(now)
	u.counted = true
	u.quarters[phone] = map[int64]*DeviceUsage{
		time.Date(2026, 12, 9, 15, 45, 0, 0, time.UTC).UnixMilli(): {Up: 1, Down: 1}, // 23:45 yesterday
		time.Date(2026, 12, 9, 16, 0, 0, 0, time.UTC).UnixMilli():  {Up: 2, Down: 20},
		time.Date(2026, 12, 9, 17, 0, 0, 0, time.UTC).UnixMilli():  {Up: 3, Down: 30},
	}
	// The viewer's clock runs two minutes behind or ahead of the router's.
	for _, elapsed := range []time.Duration{time.Hour + 5*time.Minute, time.Hour + 9*time.Minute} {
		if got := today(u, now, elapsed)[phone]; got != (DeviceUsage{Up: 5, Down: 50}) {
			t.Fatal(elapsed, got)
		}
	}
	if got := today(u, now, 0); len(got) != 0 {
		t.Fatalf("no day was asked for: %v", got)
	}
	u.counted = false
	if got := today(u, now, time.Hour); len(got) != 0 {
		t.Fatalf("a router without counts answered %v", got)
	}
}

func TestUsageNeedsTheKernelsByteCounts(t *testing.T) {
	u := testUsage(time.Now())
	counted, _, err := readProcTable(strings.NewReader("ipv4     2 tcp      6 7438 ESTABLISHED src=192.168.1.20 dst=93.184.216.34 sport=50000 dport=443 src=93.184.216.34 dst=192.168.1.20 sport=443 dport=50000 [ASSURED] mark=0 zone=0 use=2\n"), &u.hash, func(ctFlow) {})
	if err != nil || counted {
		t.Fatal(counted, err)
	}
	if counted, _, err = readProcTable(strings.NewReader(""), &u.hash, func(ctFlow) {}); err != nil || !counted {
		t.Fatal("an empty table is a counted one", counted, err)
	}
}

func TestUsageCarriesOverARestart(t *testing.T) {
	now := time.Date(2026, 12, 10, 9, 2, 0, 0, time.UTC)
	dir := t.TempDir()
	u := testUsage(now)
	u.quarters[phone] = map[int64]*DeviceUsage{
		now.Truncate(usageQuarter).UnixMilli():                      {Up: 7, Down: 70},
		now.Add(-27 * time.Hour).Truncate(usageQuarter).UnixMilli(): {Up: 1, Down: 1},
	}
	paths := []string{filepath.Join(dir, "run.json"), filepath.Join(dir, "disk.json")}
	u.save(paths, now)
	for _, path := range paths {
		v := testUsage(now)
		if !v.load(path, now) {
			t.Fatal(path)
		}
		v.counted = true
		if got := today(v, now, 26*time.Hour)[phone]; got != (DeviceUsage{Up: 7, Down: 70}) {
			t.Fatal(path, got)
		}
		if len(v.quarters[phone]) != 1 {
			t.Fatalf("%s keeps quarters older than any day: %v", path, v.quarters[phone])
		}
	}
}
