package router

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"

	"github.com/HyperPteLtd/openwrt-hyper/internal/cnlist"
	"github.com/HyperPteLtd/openwrt-hyper/internal/kernel"
	"github.com/HyperPteLtd/openwrt-hyper/internal/subscription"
)

// RuleStep is one rule of the core's rules, in the order the core checks them. A rule the query
// alone cannot decide is skipped: Skipped names what the connection would need (resolve: the
// name's address; source, port, network, inbound, process), geodata the router does not read, or
// unsupported for a rule it cannot evaluate. Count is set instead of Rule for a run of plain
// profile rules that all came out alike, Index being the first of them.
type RuleStep struct {
	Kind    string `json:"kind"`
	Index   int    `json:"index,omitempty"`
	ID      string `json:"id,omitempty"`
	Set     string `json:"set,omitempty"`
	Rule    string `json:"rule,omitempty"`
	Target  string `json:"target,omitempty"`
	Count   int    `json:"count,omitempty"`
	Matched bool   `json:"matched"`
	Skipped string `json:"skipped,omitempty"`
}

// RuleTrace is where a connection to one domain name or IP address goes. Matched is the index
// in Steps of the rule that decides it; Omitted counts the rules left out past maxTraceSteps.
type RuleTrace struct {
	Query   string     `json:"query"`
	Kind    string     `json:"kind"`
	Mode    string     `json:"mode"`
	Steps   []RuleStep `json:"steps"`
	Omitted int        `json:"omitted,omitempty"`
	Matched int        `json:"matched"`
	Target  string     `json:"target"`
}

const maxTraceSteps = 500

// TraceRules checks query against the rules the router compiles for i, from what a start reads:
// the network, the selected core's capabilities and the active profile. Direct mode is traced as
// smart, as a preflight checks it.
func TraceRules(ctx context.Context, i Intent, query string) (RuleTrace, error) {
	if _, _, err := subscription.ParseSetQuery(query); err != nil {
		return RuleTrace{}, err
	}
	if i.Source == "" {
		return RuleTrace{}, errors.New("no authorized primary source")
	}
	n, err := networkOptions(ctx)
	if err != nil {
		return RuleTrace{}, err
	}
	var st kernel.Status
	var caps kernel.Capabilities
	if err = jsonCmd(ctx, &st, kernelCLI, "status"); err != nil {
		return RuleTrace{}, err
	}
	if err = jsonCmd(ctx, &caps, kernelCLI, "capabilities"); err != nil {
		return RuleTrace{}, err
	}
	c, ok := caps.Targets[st.Target]
	if !ok || caps.Tag != st.Selected || caps.Repository != kernel.Repository {
		return RuleTrace{}, errors.New("capability information does not match selected release")
	}
	p, err := LoadProfile(i, Sources())
	if err != nil {
		return RuleTrace{}, errors.New("active subscription unavailable")
	}
	return traceRules(i, p, c, n, query)
}

func traceRules(i Intent, p subscription.Profile, c kernel.TargetCapabilities, n Network, query string) (RuleTrace, error) {
	domain, ip, err := subscription.ParseSetQuery(query)
	if err != nil {
		return RuleTrace{}, err
	}
	if i.Mode == "direct" {
		i.Mode = "smart"
	}
	var origins []ruleOrigin
	// The secret only reaches the controller's settings.
	config, err := build(i, p, c, n, strings.Repeat("0", 16), &origins)
	if err != nil {
		return RuleTrace{}, err
	}
	sets := &traceSets{providers: config["rule-providers"].(map[string]obj), profile: map[string]subscription.BinarySet{}, query: query, domain: domain, seen: map[string]verdict{}}
	for _, set := range p.BinarySets {
		sets.profile[profileSet(set.Tag)] = set
	}
	m := traceMatcher{domain: domain, ip: ip, set: sets.match}
	out := RuleTrace{Query: domain, Kind: "domain", Mode: i.Mode, Matched: -1}
	if ip.IsValid() {
		out.Query, out.Kind = ip.String(), "ip"
	}
	push := func(s RuleStep) {
		if len(out.Steps) >= maxTraceSteps && !s.Matched {
			out.Omitted += max(s.Count, 1)
			return
		}
		out.Steps = append(out.Steps, s)
	}
	var run *RuleStep
	flush := func() {
		if run == nil {
			return
		}
		if run.Count > 1 {
			run.Rule, run.Target = "", ""
		} else {
			run.Count = 0
		}
		push(*run)
		run = nil
	}
	for k, line := range config["rules"].([]string) {
		o := origins[k]
		kind, payload, target, v := m.line(line)
		step := RuleStep{Kind: o.kind, Index: o.index, Rule: line, Target: target, Matched: v.matched, Skipped: v.skipped}
		switch {
		case o.kind == "custom":
			step.ID = i.Policy.Rules[o.index-1].ID
		case kind == "RULE-SET" && o.kind != "device":
			step.Set = sets.tag(payload)
		case o.kind == "rule" && o.index > 0 && !v.matched:
			if run != nil && run.Skipped == v.skipped && run.Index+run.Count == o.index {
				run.Count++
			} else {
				flush()
				step.Count = 1
				run = &step
			}
			continue
		}
		flush()
		push(step)
		if v.matched {
			out.Matched, out.Target = len(out.Steps)-1, step.Target
			break
		}
	}
	flush()
	return out, nil
}

func pageTarget(core string) string {
	switch core {
	case "DIRECT":
		return subscription.Direct
	case "REJECT":
		return subscription.Reject
	}
	return core
}

// verdict is a condition's outcome for the query: matched, or skipped with the reason the query
// cannot decide it.
type verdict struct {
	matched bool
	skipped string
}

// The conditions a bare domain name or address has nothing for, by the reason the trace reports.
var undecided = map[string]string{
	"SRC-IP-CIDR": "source", "SRC-IP-SUFFIX": "source", "SRC-GEOIP": "source", "SRC-IP-ASN": "source",
	"SRC-PORT": "port", "DST-PORT": "port",
	"IN-TYPE": "inbound", "IN-NAME": "inbound", "IN-PORT": "inbound", "IN-USER": "inbound",
	"NETWORK": "network", "DSCP": "network",
	"PROCESS-NAME": "process", "PROCESS-PATH": "process", "PROCESS-NAME-REGEX": "process", "PROCESS-PATH-REGEX": "process", "UID": "process",
	"GEOSITE": "geodata", "GEOIP": "geodata", "IP-ASN": "geodata",
}

type traceMatcher struct {
	domain string
	ip     netip.Addr
	set    func(name string) verdict
}

// line evaluates a rule line and returns its type, payload and target as the pages name it.
func (m traceMatcher) line(line string) (kind, payload, target string, v verdict) {
	kind, payload, rest := splitRule(line)
	if len(rest) == 0 {
		return kind, payload, "", verdict{skipped: "unsupported"}
	}
	return kind, payload, pageTarget(strings.TrimSpace(rest[0])), m.rule(kind, payload, rest[1:])
}

// rule evaluates a condition of the given kind and payload; params are the fields after it, such
// as no-resolve and src.
func (m traceMatcher) rule(kind, payload string, params []string) verdict {
	if slices.ContainsFunc(params, func(p string) bool { return strings.EqualFold(strings.TrimSpace(p), "src") }) {
		return verdict{skipped: "source"}
	}
	value := strings.ToLower(payload)
	switch kind {
	case "MATCH":
		return verdict{matched: true}
	case "AND", "OR", "NOT":
		return m.logical(kind, payload)
	case "RULE-SET":
		return m.set(payload)
	case "DOMAIN":
		return m.name(func(d string) bool { return d == value })
	case "DOMAIN-SUFFIX":
		return m.name(func(d string) bool { return d == value || strings.HasSuffix(d, "."+value) })
	case "DOMAIN-KEYWORD":
		return m.name(func(d string) bool { return strings.Contains(d, value) })
	case "DOMAIN-WILDCARD":
		if _, err := path.Match(value, ""); err != nil {
			break
		}
		return m.name(func(d string) bool { ok, _ := path.Match(value, d); return ok })
	case "DOMAIN-REGEX":
		re, err := regexp.Compile(payload)
		if err != nil {
			break
		}
		return m.name(re.MatchString)
	case "IP-CIDR", "IP-CIDR6", "IP-SUFFIX":
		p, err := netip.ParsePrefix(payload)
		if err != nil {
			break
		}
		if kind == "IP-SUFFIX" {
			return m.address(func(a netip.Addr) bool { return suffixMatch(p, a) })
		}
		return m.address(func(a netip.Addr) bool {
			return p.Masked().Contains(a) || p.Addr().Is4In6() && a.Is4() && p.Bits() >= 96 &&
				netip.PrefixFrom(p.Addr().Unmap(), p.Bits()-96).Masked().Contains(a)
		})
	case "IP-VERSION":
		switch value {
		case "4", "ipv4":
			return m.address(netip.Addr.Is4)
		case "6", "ipv6":
			return m.address(netip.Addr.Is6)
		}
	default:
		if reason, ok := undecided[kind]; ok {
			return verdict{skipped: reason}
		}
	}
	return verdict{skipped: "unsupported"}
}

func (m traceMatcher) name(match func(string) bool) verdict {
	return verdict{matched: m.domain != "" && match(m.domain)}
}

// address leaves an address condition undecided for a name: the core would have to resolve it.
func (m traceMatcher) address(match func(netip.Addr) bool) verdict {
	if !m.ip.IsValid() {
		return verdict{skipped: "resolve"}
	}
	return verdict{matched: match(m.ip)}
}

// logical combines its conditions in three values: a condition that decides the result does so
// even when another is skipped.
func (m traceMatcher) logical(kind, payload string) verdict {
	terms, ok := logicTerms(payload)
	if !ok || kind == "NOT" && len(terms) != 1 {
		return verdict{skipped: "unsupported"}
	}
	skipped := ""
	for _, term := range terms {
		k, p, params := splitRule(term)
		v := m.rule(k, p, params)
		switch {
		case kind == "NOT":
			if v.skipped != "" {
				return v
			}
			return verdict{matched: !v.matched}
		case v.skipped != "":
			if skipped == "" {
				skipped = v.skipped
			}
		case v.matched == (kind == "OR"):
			return verdict{matched: v.matched}
		}
	}
	if skipped != "" {
		return verdict{skipped: skipped}
	}
	return verdict{matched: kind == "AND"}
}

// suffixMatch reports whether the last p.Bits() bits of a equal those of p's address.
func suffixMatch(p netip.Prefix, a netip.Addr) bool {
	want, got := p.Addr().Unmap().AsSlice(), a.AsSlice()
	if len(want) != len(got) {
		return false
	}
	for b := len(want)*8 - p.Bits(); b < len(want)*8; b++ {
		mask := byte(0x80) >> (b % 8)
		if want[b/8]&mask != got[b/8]&mask {
			return false
		}
	}
	return true
}

// splitRule splits a rule line into its type, its payload and the fields after it. A logical
// rule's payload is its parenthesised conditions.
func splitRule(line string) (kind, payload string, rest []string) {
	kind, tail, _ := strings.Cut(line, ",")
	kind = strings.ToUpper(strings.TrimSpace(kind))
	switch kind {
	case "MATCH":
	case "AND", "OR", "NOT":
		end := closing(tail)
		if end < 0 {
			return kind, "", nil
		}
		payload, tail = tail[:end+1], strings.TrimPrefix(tail[end+1:], ",")
	default:
		payload, tail, _ = strings.Cut(tail, ",")
		payload = strings.TrimSpace(payload)
	}
	if tail != "" {
		rest = strings.Split(tail, ",")
	}
	return kind, payload, rest
}

// closing returns the index of the parenthesis that closes the one s starts with, or -1.
func closing(s string) int {
	if !strings.HasPrefix(s, "(") {
		return -1
	}
	depth := 0
	for i, c := range s {
		switch c {
		case '(':
			depth++
		case ')':
			if depth--; depth == 0 {
				return i
			}
		}
	}
	return -1
}

// logicTerms splits a logical rule's payload, ((a),(b)), into its conditions.
func logicTerms(payload string) ([]string, bool) {
	inner, open := strings.CutPrefix(payload, "(")
	inner, shut := strings.CutSuffix(inner, ")")
	if !open || !shut {
		return nil, false
	}
	var terms []string
	depth, start := 0, 0
	for i, c := range inner {
		switch c {
		case '(':
			depth++
		case ')':
			if depth--; depth < 0 {
				return nil, false
			}
		case ',':
			if depth == 0 {
				terms, start = append(terms, inner[start:i]), i+1
			}
		}
	}
	terms = append(terms, inner[start:])
	for k, t := range terms {
		t = strings.TrimSpace(t)
		if len(t) < 2 || t[0] != '(' || t[len(t)-1] != ')' {
			return nil, false
		}
		terms[k] = t[1 : len(t)-1]
	}
	return terms, depth == 0
}

// traceSets answers RULE-SET conditions from the providers the core loads: the profile's sets,
// the mainland lists and inline sets, each looked up once.
type traceSets struct {
	providers map[string]obj
	profile   map[string]subscription.BinarySet // by provider name
	query     string
	domain    string
	seen      map[string]verdict
}

// tag names a profile's set by its tag, as the rules page does, and the router's own by theirs.
func (s *traceSets) tag(name string) string {
	if set, ok := s.profile[name]; ok {
		return set.Tag
	}
	return name
}

func (s *traceSets) match(name string) verdict {
	if v, ok := s.seen[name]; ok {
		return v
	}
	v := s.lookup(name)
	s.seen[name] = v
	return v
}

func (s *traceSets) lookup(name string) verdict {
	provider, ok := s.providers[name]
	if !ok {
		return verdict{skipped: "unsupported"}
	}
	behavior := stringOption(provider, "behavior")
	switch {
	case strings.HasPrefix(stringOption(provider, "path"), "./devices/"):
		return verdict{skipped: "source"}
	case behavior == "ipcidr" && s.domain != "":
		return verdict{skipped: "resolve"}
	case behavior == "domain" && s.domain == "":
		return verdict{}
	}
	set, ok := s.profile[name]
	switch {
	case ok:
	case provider["type"] == "inline":
		payload, _ := provider["payload"].([]string)
		set = subscription.BinarySet{Format: "text", Behavior: behavior, Data: []byte(strings.Join(payload, "\n"))}
	case name == dnsDomesticSet || name == domesticIPSet:
		list := cnlist.Domains
		if name == domesticIPSet {
			list = cnlist.Addresses
		}
		data, err := os.ReadFile(cnlist.Path(list))
		if err != nil {
			return verdict{skipped: "unsupported"}
		}
		set = subscription.BinarySet{Format: "mrs", Behavior: behavior, Data: data}
	default:
		return verdict{skipped: "unsupported"}
	}
	matched, err := subscription.SetMatch(set, s.query)
	if err != nil {
		return verdict{skipped: "unsupported"}
	}
	return verdict{matched: matched}
}
