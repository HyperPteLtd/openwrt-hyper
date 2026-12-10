package router

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/cnlist"
	"github.com/HyperPteLtd/openwrt-hyper/internal/kernel"
	"github.com/HyperPteLtd/openwrt-hyper/internal/subscription"
)

func textSet(tag, behavior, body string) subscription.BinarySet {
	sum := sha256.Sum256([]byte(body))
	return subscription.BinarySet{Tag: tag, Format: "text", Behavior: behavior, Data: []byte(body), SHA256: hex.EncodeToString(sum[:])}
}

func TestTraceMatcherDecidesEachRuleKind(t *testing.T) {
	sets := &traceSets{
		providers: map[string]obj{
			"Streaming":                 {"type": "file", "behavior": "domain", "path": "./rulesets/a.list"},
			"Mixed":                     {"type": "file", "behavior": "classical", "path": "./rulesets/b.list"},
			"Addresses":                 {"type": "file", "behavior": "ipcidr", "path": "./rulesets/c.list"},
			proxiedCNSet:                {"type": "inline", "behavior": "domain", "payload": proxiedCN},
			"hyper-device-aabbccddeeff": {"type": "file", "format": "text", "behavior": "ipcidr", "path": "./devices/hyper-device-aabbccddeeff.txt"},
		},
		profile: map[string]subscription.BinarySet{
			"Streaming": textSet("Streaming", "domain", "+.netflix.com\n"),
			"Mixed":     textSet("Mixed", "classical", "DOMAIN-KEYWORD,video\nIP-CIDR,198.51.100.0/24\n"),
			"Addresses": textSet("Addresses", "ipcidr", "203.0.113.0/24\n"),
		},
	}
	const (
		match, miss = "match", ""
	)
	for _, tt := range []struct{ query, line, want string }{
		{"music.163.com", "DOMAIN,music.163.com,DIRECT", match},
		{"Music.163.com.", "DOMAIN,MUSIC.163.com,DIRECT", match},
		{"music.163.com", "DOMAIN,163.com,DIRECT", miss},
		{"music.163.com", "DOMAIN-SUFFIX,163.com,DIRECT", match},
		{"163.com", "DOMAIN-SUFFIX,163.com,DIRECT", match},
		{"music.163.com", "DOMAIN-SUFFIX,63.com,DIRECT", miss},
		{"music.163.com", "domain-keyword,music,DIRECT", match},
		{"music.163.com", `DOMAIN-REGEX,^music\.,DIRECT`, match},
		{"music.163.com", `DOMAIN-REGEX,(?<=a)b,DIRECT`, "unsupported"},
		{"music.163.com", "DOMAIN-WILDCARD,*.163.com,DIRECT", match},
		{"music.163.com", "DOMAIN-WILDCARD,m?sic.163.com,DIRECT", match},
		{"music.163.com", "DOMAIN-WILDCARD,*.126.com,DIRECT", miss},
		{"10.1.2.3", "DOMAIN,music.163.com,DIRECT", miss},
		// An address rule needs the name resolved; the trace does not resolve.
		{"music.163.com", "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", "resolve"},
		{"10.1.2.3", "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", match},
		{"8.8.8.8", "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", miss},
		{"2001:db8::1", "IP-CIDR6,2001:db8::/32,DIRECT", match},
		{"::ffff:10.0.0.1", "IP-CIDR,10.0.0.0/8,DIRECT", match},
		{"8.8.8.8", "IP-SUFFIX,0.0.0.8/8,DIRECT", match},
		{"8.8.8.9", "IP-SUFFIX,0.0.0.8/8,DIRECT", miss},
		{"8.8.8.8", "IP-VERSION,4,DIRECT", match},
		{"music.163.com", "IP-VERSION,6,DIRECT", "resolve"},
		{"music.163.com", "SRC-IP-CIDR,192.168.1.2/32,DIRECT", "source"},
		{"music.163.com", "DOMAIN-SUFFIX,163.com,DIRECT,src", "source"},
		{"music.163.com", "DST-PORT,443,DIRECT", "port"},
		{"music.163.com", "SRC-PORT,5000,DIRECT", "port"},
		{"music.163.com", "NETWORK,UDP,DIRECT", "network"},
		{"music.163.com", "IN-TYPE,TPROXY,DIRECT", "inbound"},
		{"music.163.com", "IN-NAME,telegram-lan,REJECT", "inbound"},
		{"music.163.com", "PROCESS-NAME,curl,DIRECT", "process"},
		{"music.163.com", "GEOSITE,google,DIRECT", "geodata"},
		{"8.8.8.8", "GEOIP,US,DIRECT", "geodata"},
		{"music.163.com", "SCRIPT,x,DIRECT", "unsupported"},
		{"music.163.com", "MATCH,group:main", match},
		// Rule sets: a profile's set by its contents, an address set needs a resolved name, a
		// device set the connection's source, and an inline set its payload.
		{"www.netflix.com", "RULE-SET,Streaming,group:watch", match},
		{"music.163.com", "RULE-SET,Streaming,group:watch", miss},
		{"203.0.113.9", "RULE-SET,Streaming,group:watch", miss},
		{"myvideo.example", "RULE-SET,Mixed,group:watch", match},
		{"198.51.100.7", "RULE-SET,Mixed,group:watch", match},
		{"music.163.com", "RULE-SET,Addresses,REJECT,no-resolve", "resolve"},
		{"203.0.113.9", "RULE-SET,Addresses,REJECT", match},
		{"music.163.com", "RULE-SET,hyper-device-aabbccddeeff,group:watch,src", "source"},
		{"203.0.113.9", "RULE-SET,hyper-device-aabbccddeeff,group:watch", "source"},
		{"dl.googleapis.cn", "RULE-SET," + proxiedCNSet + ",group:main", match},
		{"music.163.com", "RULE-SET,Unknown,DIRECT", "unsupported"},
		// Logical rules in three values: a decisive condition wins over a skipped one.
		{"dl.googleapis.cn", quicProxied, "network"},
		{"music.163.com", quicProxied, miss},
		{"music.163.com", "AND,((NETWORK,UDP),(DOMAIN,other.example)),REJECT", miss},
		{"music.163.com", "AND,((DOMAIN-SUFFIX,163.com),(DOMAIN-KEYWORD,music)),REJECT", match},
		{"music.163.com", "OR,((NETWORK,UDP),(DOMAIN-SUFFIX,163.com)),REJECT", match},
		{"music.163.com", "OR,((NETWORK,UDP),(DOMAIN,other.example)),REJECT", "network"},
		{"music.163.com", "OR,((DOMAIN,a.example),(DOMAIN,b.example)),REJECT", miss},
		{"music.163.com", "NOT,((DOMAIN,other.example)),REJECT", match},
		{"music.163.com", "NOT,((NETWORK,UDP)),REJECT", "network"},
		{"music.163.com", "AND,((NOT,((RULE-SET,Streaming))),(DOMAIN-SUFFIX,163.com)),group:x", match},
		{"music.163.com", "AND,((IN-TYPE,TPROXY),(NOT,((SRC-IP-CIDR,192.168.1.5/32))),(NOT,((RULE-SET,hyper-device-aabbccddeeff,src)))),DIRECT", "inbound"},
		{"music.163.com", "AND,((DOMAIN,music.163.com),(NETWORK,TCP),REJECT", "unsupported"},
		{"music.163.com", "NOT,((DOMAIN,a.example),(DOMAIN,b.example)),REJECT", "unsupported"},
	} {
		domain, ip, err := subscription.ParseSetQuery(tt.query)
		if err != nil {
			t.Fatal(tt.query, err)
		}
		sets.query, sets.domain, sets.seen = tt.query, domain, map[string]verdict{}
		m := traceMatcher{domain: domain, ip: ip, set: sets.match}
		_, _, _, v := m.line(tt.line)
		got := v.skipped
		if v.matched {
			got = match
		}
		if got != tt.want || v.matched && v.skipped != "" {
			t.Errorf("%s against %s = %+v, want %q", tt.query, tt.line, v, tt.want)
		}
	}
}

func TestTraceTargetsAndRuleParts(t *testing.T) {
	for _, tt := range []struct{ line, kind, payload, rest string }{
		{"MATCH,group:x", "MATCH", "", "group:x"},
		{"IP-CIDR,10.0.0.0/8,DIRECT,no-resolve", "IP-CIDR", "10.0.0.0/8", "DIRECT|no-resolve"},
		{"AND,((NETWORK,UDP),(DST-PORT,443)),REJECT", "AND", "((NETWORK,UDP),(DST-PORT,443))", "REJECT"},
		{"RULE-SET,hyper-device-aa,group:x,src", "RULE-SET", "hyper-device-aa", "group:x|src"},
	} {
		kind, payload, rest := splitRule(tt.line)
		if kind != tt.kind || payload != tt.payload || strings.Join(rest, "|") != tt.rest {
			t.Errorf("%s = %q %q %q", tt.line, kind, payload, rest)
		}
	}
	if pageTarget("DIRECT") != subscription.Direct || pageTarget("REJECT") != subscription.Reject || pageTarget("group:x") != "group:x" || pageTarget(Global) != Global {
		t.Fatal("core targets not read back as page ids")
	}
}

// traceFixture is a smart-mode router with device routes, custom rules and a profile whose rules
// use its own sets, a moved set and the mainland lists.
func traceFixture(t *testing.T) (Intent, subscription.Profile, kernel.TargetCapabilities, Network) {
	t.Helper()
	savedDir, savedPackaged := cnlist.Dir, cnlist.Packaged
	t.Cleanup(func() { cnlist.Dir, cnlist.Packaged = savedDir, savedPackaged })
	cnlist.Dir, cnlist.Packaged = t.TempDir(), "../../files/usr/share/hyper/rules"
	p := baseProfile(t, "fixture")
	p.Local = false
	const main, watch = "group:main", "group:watch"
	p.Groups = []subscription.Group{
		{ID: main, Kind: "selector", Members: []string{p.Nodes[0].ID, subscription.Direct}},
		{ID: watch, Kind: "selector", Members: []string{p.Nodes[1].ID}},
	}
	p.Final = main
	p.BinarySets = []subscription.BinarySet{textSet("Streaming", "domain", "+.netflix.com\n"), textSet("hyper-x", "classical", "DOMAIN-SUFFIX,moved.example\n")}
	rule := func(clash, set, target string) subscription.Rule {
		return subscription.Rule{Match: obj{"clash": clash}, RuleSet: set, Target: target}
	}
	p.Rules = []subscription.Rule{
		rule("DOMAIN-SUFFIX,a.example", "", main),
		rule("DOMAIN-SUFFIX,b.example", "", main),
		rule("IP-CIDR,203.0.113.0/24", "", subscription.Reject),
		rule("RULE-SET,Streaming", "Streaming", watch),
		rule("RULE-SET,hyper-x", "hyper-x", subscription.Direct),
		rule("RULE-SET,"+subscription.DomesticDomainSet, subscription.DomesticDomainSet, subscription.Direct),
		{Match: obj{"clash": "RULE-SET," + subscription.DomesticIPSet, "no_resolve": true}, RuleSet: subscription.DomesticIPSet, Target: subscription.Direct},
	}
	i := initial()
	i.Enabled = true
	i.Source = p.Source
	i.Policy.Devices = []DeviceRule{{"192.168.1.5", subscription.Direct}, {"aa:bb:cc:dd:ee:ff", watch}}
	off := false
	i.Policy.Rules = []CustomRule{
		{ID: "off", Enabled: &off, Rule: subscription.Rule{Match: obj{"domain": "music.163.com"}, Target: subscription.Reject}},
		{ID: "music", Rule: subscription.Rule{Match: obj{"domain_suffix": "163.com"}, Target: subscription.Direct}},
		{ID: "udp", Rule: subscription.Rule{Match: obj{"domain_suffix": "netflix.com", "network": "udp"}, Target: subscription.Reject}},
	}
	return i, p, kernel.TargetCapabilities{Control: kernel.Controller, TProxy: true, TUN: true}, Network{Method: "tproxy", Resolver: "192.0.2.53"}
}

// shape is a trace in brief: each step as kind[#index][:set][=count] and its outcome.
func shape(r RuleTrace) []string {
	var out []string
	for _, s := range r.Steps {
		item := s.Kind
		if s.Index > 0 {
			item += fmt.Sprintf("#%d", s.Index)
		}
		if s.Set != "" {
			item += ":" + s.Set
		}
		if s.Count > 0 {
			item += fmt.Sprintf("=%d", s.Count)
		}
		switch {
		case s.Matched:
			item += " match"
		case s.Skipped != "":
			item += " " + s.Skipped
		}
		out = append(out, item)
	}
	return out
}

func TestTraceFollowsTheCompiledOrder(t *testing.T) {
	i, p, c, n := traceFixture(t)
	lan := strings.Repeat("lan resolve,", 8)
	devices := "device#1 source,device#2 source,"
	quic := "builtin,builtin network,"
	for _, tt := range []struct{ query, want, target string }{
		// The custom rules come first; the disabled one is not compiled.
		{"music.163.com", lan + devices + "builtin,builtin,custom#2 match", subscription.Direct},
		// Plain profile rules that came out alike read as one step; the set the profile names wins.
		{"www.netflix.com", lan + devices + quic + "custom#2,custom#3 network,rule#1=2,rule#3 resolve,rule#4:Streaming match", "group:watch"},
		// A moved set reads by its tag.
		{"x.moved.example", lan + devices + quic + "custom#2,custom#3,rule#1=2,rule#3 resolve,rule#4:Streaming,rule#5:hyper-x match", subscription.Direct},
		// Mainland names the proxy must carry take the default route just ahead of the mainland lists.
		{"dl.googleapis.cn", lan + devices + "builtin network,builtin,custom#2,custom#3,rule#1=2,rule#3 resolve,rule#4:Streaming,rule#5:hyper-x,builtin:hyper-cn-proxied match", "group:main"},
		{"www.baidu.com", lan + devices + "builtin,builtin,custom#2,custom#3,rule#1=2,rule#3 resolve,rule#4:Streaming,rule#5:hyper-x,builtin:hyper-cn-proxied,rule#6:hyper-dns-cn match", subscription.Direct},
		{"example.org", lan + devices + quic + "custom#2,custom#3,rule#1=2,rule#3 resolve,rule#4:Streaming,rule#5:hyper-x,builtin:hyper-cn-proxied,rule#6:hyper-dns-cn,rule#7:hyper-ip-cn resolve,final match", "group:main"},
		// An address: the private ranges are decided, and so is a set of names.
		{"203.0.113.9", strings.Repeat("lan,", 8) + devices + quic + "custom#2,custom#3,rule#1=2,rule#3 match", subscription.Reject},
		{"10.0.0.1", "lan match", subscription.Direct},
		{"114.114.114.114", strings.Repeat("lan,", 8) + devices + "builtin,builtin,custom#2,custom#3,rule#1=3,rule#4:Streaming,rule#5:hyper-x,builtin:hyper-cn-proxied,rule#6:hyper-dns-cn,rule#7:hyper-ip-cn match", subscription.Direct},
	} {
		r, err := traceRules(i, p, c, n, tt.query)
		if err != nil {
			t.Fatal(err)
		}
		got := strings.Join(shape(r), ",")
		if got != tt.want || r.Target != tt.target || r.Matched != len(r.Steps)-1 || !r.Steps[r.Matched].Matched || r.Mode != "smart" {
			t.Errorf("%s:\n got %s → %s (%d)\nwant %s → %s", tt.query, got, r.Target, r.Matched, tt.want, tt.target)
		}
	}
	r, _ := traceRules(i, p, c, n, "music.163.com")
	if step := r.Steps[r.Matched]; step.ID != "music" || step.Rule != "DOMAIN-SUFFIX,163.com,DIRECT" || r.Kind != "domain" || r.Query != "music.163.com" {
		t.Fatalf("%+v", r)
	}
	if step := r.Steps[0]; step.Rule != "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve" || step.Target != subscription.Direct {
		t.Fatalf("%+v", step)
	}
	r, _ = traceRules(i, p, c, n, "www.netflix.com")
	if run := r.Steps[len(r.Steps)-3]; run.Rule != "" || run.Target != "" || run.Count != 2 {
		t.Fatalf("a run keeps the rules it stands for: %+v", run)
	}
	b, _ := json.Marshal(r.Steps[0])
	if string(b) != `{"kind":"lan","rule":"IP-CIDR,10.0.0.0/8,DIRECT,no-resolve","target":"@direct","matched":false,"skipped":"resolve"}` {
		t.Fatal(string(b))
	}
	if _, err := traceRules(i, p, c, n, "not a name"); err != subscription.ErrSetQuery {
		t.Fatal(err)
	}
}

func TestTraceModesAndBypass(t *testing.T) {
	i, p, c, n := traceFixture(t)
	// Global mode proxies everything past the private ranges and direct devices.
	i.Mode = "global"
	i.Choices = map[string]map[string]string{p.Source: {Global: p.Nodes[0].ID}}
	r, err := traceRules(i, p, c, n, "music.163.com")
	if err != nil || strings.Join(shape(r), ",") != strings.Repeat("lan resolve,", 8)+"device#1 source,builtin,builtin,final match" || r.Target != Global || r.Mode != "global" {
		t.Fatal(err, shape(r), r.Target)
	}
	// Direct mode is traced as the smart rules a start would use.
	i.Mode = "direct"
	if r, err = traceRules(i, p, c, n, "music.163.com"); err != nil || r.Mode != "smart" || r.Steps[r.Matched].ID != "music" {
		t.Fatal(err, r)
	}
	// The overseas bypass carries mainland destinations home through the default route.
	i.Mode = "smart"
	n.Bypass = BypassOverseas
	r, err = traceRules(i, p, c, n, "www.baidu.com")
	if err != nil || strings.Join(shape(r), ",") != strings.Repeat("lan resolve,", 8)+"device#1 source,device#2 source,builtin network,custom#2,custom#3,builtin:hyper-cn-proxied,rule:hyper-dns-cn match" || r.Target != "group:main" {
		t.Fatal(err, shape(r), r.Target)
	}
	if r, _ = traceRules(i, p, c, n, "example.org"); r.Target != subscription.Direct || r.Steps[r.Matched].Kind != "final" {
		t.Fatal(shape(r), r.Target)
	}
}

func TestTraceKeepsLongProfilesSmall(t *testing.T) {
	i, p, c, n := traceFixture(t)
	p.BinarySets = nil
	p.Rules = nil
	for k := range 1200 {
		line := fmt.Sprintf("DOMAIN-SUFFIX,s%d.example", k)
		if k%2 == 1 {
			line = fmt.Sprintf("IP-CIDR,198.18.%d.0/24", k%250)
		}
		p.Rules = append(p.Rules, subscription.Rule{Match: obj{"clash": line}, Target: "group:main"})
	}
	r, err := traceRules(i, p, c, n, "example.org")
	if err != nil {
		t.Fatal(err)
	}
	last := r.Steps[len(r.Steps)-1]
	if len(r.Steps) != maxTraceSteps+1 || r.Matched != maxTraceSteps || last.Kind != "final" || !last.Matched || r.Omitted == 0 {
		t.Fatal(len(r.Steps), r.Matched, last, r.Omitted)
	}
	// Every compiled rule is a step, part of a run or omitted.
	seen := r.Omitted
	for _, s := range r.Steps {
		seen += max(s.Count, 1)
	}
	// The private ranges, two device routes, two QUIC rules, two custom rules, the profile's
	// rules, the mainland names the proxy must carry and MATCH.
	if want := 8 + 2 + 2 + 2 + len(p.Rules) + 1 + 1; seen != want {
		t.Fatal(seen, want)
	}
}
