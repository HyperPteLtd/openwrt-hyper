package router

import (
	"fmt"
	"strings"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/kernel"
	"github.com/HyperPteLtd/openwrt-hyper/internal/subscription"
)

func BenchmarkCompileLargeSubscription(b *testing.B) {
	var y strings.Builder
	y.WriteString("proxies:\n")
	names := make([]string, 1000)
	for i := range names {
		names[i] = fmt.Sprintf("node-%04d", i)
		fmt.Fprintf(&y, "  - {name: %s, type: ss, server: 198.51.100.%d, port: %d, cipher: aes-128-gcm, password: pass%d}\n", names[i], i%250+1, 10000+i, i)
	}
	y.WriteString("proxy-groups:\n  - name: Proxy\n    type: select\n    proxies: [" + strings.Join(names, ", ") + "]\nrules:\n")
	for i := range 5000 {
		fmt.Fprintf(&y, "  - DOMAIN-SUFFIX,site%d.example.com,Proxy\n", i)
	}
	y.WriteString("  - GEOIP,CN,DIRECT\n  - MATCH,Proxy\n")
	p, err := subscription.Parse("bench", []byte(y.String()))
	if err != nil {
		b.Fatal(err)
	}
	i := initial()
	i.Source = p.Source
	caps := kernel.TargetCapabilities{Control: kernel.Controller, TProxy: true, TUN: true}
	n := Network{Method: "tproxy", DNS: true, FakeIP: true, Bypass: BypassMainland, Resolver: "192.0.2.53"}
	b.ReportAllocs()
	for b.Loop() {
		if _, err := Compile(i, p, caps, n, strings.Repeat("s", 32)); err != nil {
			b.Fatal(err)
		}
	}
}
