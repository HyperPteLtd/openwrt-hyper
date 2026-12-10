package subscription

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

// largeClash is a provider's Clash subscription of nodes nodes and rules routing rules, the size
// that strains a slow router.
func largeClash(nodes, rules int) []byte {
	var b strings.Builder
	b.WriteString("proxies:\n")
	names := make([]string, nodes)
	for i := range nodes {
		names[i] = fmt.Sprintf("node-%04d", i)
		switch i % 3 {
		case 0:
			fmt.Fprintf(&b, "  - {name: %s, type: ss, server: 198.51.100.%d, port: %d, cipher: aes-128-gcm, password: pass%d}\n", names[i], i%250+1, 10000+i, i)
		case 1:
			fmt.Fprintf(&b, "  - {name: %s, type: trojan, server: n%d.example.net, port: 443, password: pass%d, sni: n%d.example.net}\n", names[i], i, i, i)
		default:
			fmt.Fprintf(&b, "  - {name: %s, type: vmess, server: 203.0.113.%d, port: %d, uuid: 8f1e3c6a-%04d-4c1b-9a2e-5d6f7a8b9c0d, alterId: 0, cipher: auto}\n", names[i], i%250+1, 20000+i, i%10000)
		}
	}
	b.WriteString("proxy-groups:\n  - name: Proxy\n    type: select\n    proxies: [" + strings.Join(names, ", ") + "]\n")
	b.WriteString("rules:\n")
	for i := range rules {
		fmt.Fprintf(&b, "  - DOMAIN-SUFFIX,site%d.example.com,Proxy\n", i)
	}
	b.WriteString("  - GEOIP,CN,DIRECT\n  - MATCH,Proxy\n")
	return []byte(b.String())
}

func BenchmarkParseLargeSubscription(b *testing.B) {
	body := largeClash(1000, 5000)
	b.ReportAllocs()
	for b.Loop() {
		if _, err := Parse("bench", body); err != nil {
			b.Fatal(err)
		}
	}
}

// A profile with 70 rule sets of 60 KiB, as a provider's routing can carry.
func setHeavyProfile() Profile {
	p := Profile{Source: "bench"}
	for i := range 70 {
		p.BinarySets = append(p.BinarySets, BinarySet{Tag: fmt.Sprintf("set-%d", i), SHA256: fmt.Sprintf("%064d", i), Data: []byte(strings.Repeat("x", 60<<10))})
	}
	return p
}

func BenchmarkRoutingDigest(b *testing.B) {
	p := setHeavyProfile()
	b.ReportAllocs()
	for b.Loop() {
		_ = digest(p.routing())
	}
}

// A "check" on the mainland domain list, as its details dialog runs it.
func BenchmarkSetMatchMainlandDomains(b *testing.B) {
	site, err := os.ReadFile("../../files/usr/share/hyper/rules/geosite-cn.mrs")
	if err != nil {
		b.Fatal(err)
	}
	set := BinarySet{Format: "mrs", Behavior: "domain", Data: site}
	b.ReportAllocs()
	for b.Loop() {
		if _, err := SetMatch(set, "www.baidu.com"); err != nil {
			b.Fatal(err)
		}
	}
}
