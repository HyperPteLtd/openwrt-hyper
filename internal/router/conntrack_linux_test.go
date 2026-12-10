//go:build linux

package router

import (
	"errors"
	"hash/maphash"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"strconv"
	"testing"
)

// Run as root in a fresh network namespace: sudo unshare --net ./router.test -test.run ConntrackDump
func TestConntrackDumpCountsALoopbackConnection(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs CAP_NET_ADMIN")
	}
	if _, e := exec.LookPath("nft"); e != nil {
		t.Skip("needs nft")
	}
	// A namespace tracks connections only once a rule asks for their state.
	name := "ow_ct_" + strconv.Itoa(os.Getpid())
	defer exec.Command("nft", "delete", "table", "inet", name).Run()
	for _, rule := range [][]string{
		{"add", "table", "inet", name},
		{"add", "chain", "inet", name, "out", "{ type filter hook output priority 0; }"},
		{"add", "rule", "inet", name, "out", "ct", "state", "established", "accept"},
	} {
		if out, e := exec.Command("nft", rule...).CombinedOutput(); e != nil {
			t.Fatal(string(out))
		}
	}
	if e := os.WriteFile("/proc/sys/net/netfilter/nf_conntrack_acct", []byte("1"), 0); e != nil {
		t.Fatal(e)
	}
	l, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	received := make(chan int64, 1)
	go func() {
		c, e := l.Accept()
		if e != nil {
			received <- -1
			return
		}
		n, _ := io.Copy(io.Discard, c)
		c.Close()
		received <- n
	}()
	c, e := net.Dial("tcp", l.Addr().String())
	if e != nil {
		t.Fatal(e)
	}
	const sent = 300_000
	if _, e = c.Write(make([]byte, sent)); e != nil {
		t.Fatal(e)
	}
	c.(*net.TCPConn).CloseWrite()
	if n := <-received; n != sent {
		t.Fatal(n)
	}
	// Both ends closed: no packet changes the counts between the two reads below.
	io.Copy(io.Discard, c)
	defer c.Close()
	local := netip.MustParseAddrPort(c.LocalAddr().String())
	var h maphash.Hash
	h.SetSeed(maphash.MakeSeed())
	find := func(flows []ctFlow) *ctFlow {
		for i, f := range flows {
			if f.src == local.Addr() && f.dst == local.Addr() && f.out >= sent && f.out < 2*sent && f.back > 0 {
				return &flows[i]
			}
		}
		return nil
	}
	var dumped []ctFlow
	begun := false
	counted, e := dumpConntrack(&h, func() { begun = true }, func(f ctFlow) {
		if !begun {
			t.Error("an entry came before the dump began")
		}
		dumped = append(dumped, f)
	})
	if e != nil || !counted {
		t.Fatal(counted, e)
	}
	viaNetlink := find(dumped)
	if viaNetlink == nil {
		t.Fatalf("the connection from %s is not among %d dumped", local, len(dumped))
	}
	f, e := os.Open(conntrackTable)
	if errors.Is(e, os.ErrNotExist) {
		t.Log("this kernel has no " + conntrackTable)
		return
	}
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	var listed []ctFlow
	if counted, _, e = readProcTable(f, &h, func(f ctFlow) { listed = append(listed, f) }); e != nil || !counted {
		t.Fatal(counted, e)
	}
	viaProc := find(listed)
	if viaProc == nil || viaProc.out != viaNetlink.out {
		t.Fatalf("%s lists %+v; netlink gave %+v", conntrackTable, viaProc, viaNetlink)
	}
}
