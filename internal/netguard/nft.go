package netguard

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"strings"
)

// One object of the nft ruleset, as its JSON or its text gives it: what ownership turns on.
type nftObject struct {
	kind, family, name, table, comment string
	// The chains its jumps and gotos lead to.
	targets []string
}

// inspectNft reads the ruleset as JSON, or as text from an nft built without JSON: OpenWrt's
// nftables-nojson, the default before fw4 (Lean's LEDE among others). firewall4 needs nft;
// fw3 does not, and on fw3 a kernel without nf_tables holds no nft rules to conflict with.
func (c *collector) inspectNft(ctx context.Context, fw4 bool) {
	p := binary("nft")
	if p == "" {
		if fw4 {
			c.add("unverified", "nft", "")
		}
		return
	}
	c.nftRuleset(func(args ...string) ([]byte, error) { return command(ctx, p, args...) }, fw4, nfTablesLoaded)
}

func (c *collector) nftRuleset(nft func(...string) ([]byte, error), fw4 bool, loaded func() bool) {
	if data, e := nft("-j", "list", "ruleset"); e == nil {
		if objects, e := nftJSON(data); e == nil {
			c.nftObjects(objects)
			return
		}
	}
	if data, e := nft("list", "ruleset"); e == nil {
		if objects, e := nftText(data); e == nil {
			c.nftObjects(objects)
			return
		}
	}
	if !fw4 && !loaded() {
		return
	}
	c.add("unverified", "nft list ruleset", "")
}

// OpenWrt builds nf_tables as a module (kmod-nft-core), which shows here once loaded.
func nfTablesLoaded() bool {
	_, e := os.Stat("/sys/module/nf_tables")
	return e == nil
}

// nft reads `nft -j list ruleset`.
func (c *collector) nft(data []byte) error {
	objects, e := nftJSON(data)
	if e == nil {
		c.nftObjects(objects)
	}
	return e
}

func (c *collector) nftObjects(objects []nftObject) {
	for _, o := range objects {
		if o.kind == "table" && o.name == "hyper" && o.family == "inet" && (o.comment != "hyper-owned-v1" || !c.own.activeNft) {
			c.add("nft", "inet hyper (unknown owner)", "")
		}
		if o.kind == "table" && o.name == "hyper_hold" && o.family == "inet" && (o.comment != "hyper-fault-v1" || !c.own.holdNft) {
			c.add("nft", "inet hyper_hold (unknown owner)", "")
		}
		for _, label := range []string{o.name, o.table, o.comment} {
			if who := owner(label); who != "" {
				c.add("nft", o.family+" "+o.kind+" "+who, who)
			}
		}
		for _, target := range o.targets {
			if who := owner(target); who != "" {
				c.add("nft", o.family+" jump "+who, who)
			}
		}
	}
}

func nftJSON(data []byte) ([]nftObject, error) {
	var list struct {
		Entries []map[string]json.RawMessage `json:"nftables"`
	}
	if e := json.Unmarshal(data, &list); e != nil {
		return nil, e
	}
	if list.Entries == nil {
		return nil, errors.New("invalid ruleset")
	}
	var objects []nftObject
	for _, row := range list.Entries {
		for kind, raw := range row {
			var obj struct{ Name, Table, Family, Comment string }
			var tree any
			if e := json.Unmarshal(raw, &obj); e != nil {
				return nil, e
			}
			if e := json.Unmarshal(raw, &tree); e != nil {
				return nil, e
			}
			o := nftObject{kind: kind, family: obj.Family, name: obj.Name, table: obj.Table, comment: obj.Comment}
			nftEdges(tree, &o.targets)
			objects = append(objects, o)
		}
	}
	return objects, nil
}

// Jumps and gotos anywhere in an object: a rule's statements, and the verdicts of its maps
// (vmap) and of named maps.
func nftEdges(v any, targets *[]string) {
	switch x := v.(type) {
	case map[string]any:
		for key, child := range x {
			if edge, ok := child.(map[string]any); ok && (key == "jump" || key == "goto") {
				if target, ok := edge["target"].(string); ok {
					*targets = append(*targets, target)
					continue
				}
			}
			nftEdges(child, targets)
		}
	case []any:
		for _, child := range x {
			nftEdges(child, targets)
		}
	}
}

var (
	nftQuoted  = regexp.MustCompile(`"[^"]*"`)
	nftComment = regexp.MustCompile(`(?:^|\s)comment "([^"]*)"`)
	nftEdge    = regexp.MustCompile(`(?:^|[\s{,:])(?:jump|goto)\s+("[^"]*"|[^\s",;{}]+)`)
)

// nftText reads `nft list ruleset`: tables, the objects declared in them (chains, sets, maps,
// flowtables and the rest) and each chain's rules, with their comments and jump and goto targets.
// Anything else at the top level, or braces that do not balance, fails the read.
func nftText(data []byte) ([]nftObject, error) {
	var objects []nftObject
	depth, table, block := 0, -1, -1
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		// Structure from the line without its strings, nor the remarks nft adds after #.
		bare := nftQuoted.ReplaceAllString(line, `""`)
		if i := strings.IndexByte(bare, '#'); i >= 0 {
			bare = strings.TrimSpace(bare[:i])
		}
		if bare == "" {
			continue
		}
		comment := ""
		if m := nftComment.FindStringSubmatch(line); m != nil {
			comment = m[1]
		}
		opens, closes := strings.Count(bare, "{"), strings.Count(bare, "}")
		header := func() []string {
			head, _, _ := strings.Cut(line, "{")
			return strings.Fields(head)
		}
		switch {
		case depth == 0:
			f := header()
			if opens == 0 || len(f) != 3 || f[0] != "table" {
				return nil, errors.New("invalid ruleset")
			}
			objects = append(objects, nftObject{kind: "table", family: f[1], name: nftName(f[2])})
			table = len(objects) - 1
		case depth == 1 && strings.HasPrefix(bare, `comment ""`):
			objects[table].comment = comment
		case depth == 1 && opens > 0:
			f := header()
			if len(f) < 2 {
				return nil, errors.New("invalid ruleset")
			}
			t := objects[table]
			objects = append(objects, nftObject{kind: strings.Join(f[:len(f)-1], " "), family: t.family, name: nftName(f[len(f)-1]), table: t.name})
			block = len(objects) - 1
		case depth == 2 && block >= 0 && strings.HasPrefix(bare, `comment ""`):
			objects[block].comment = comment
		case depth == 2 && block >= 0 && objects[block].kind == "chain":
			if strings.Trim(bare, "} ") != "" && !nftChainSetting(bare) {
				t := objects[table]
				objects = append(objects, nftObject{kind: "rule", family: t.family, table: t.name, comment: comment, targets: nftTargets(line)})
			}
		case depth >= 2 && block >= 0:
			// What sets, maps and the rest hold: elements, verdicts among them, over one line or several.
			objects[block].targets = append(objects[block].targets, nftTargets(line)...)
		}
		depth += opens - closes
		if depth < 0 {
			return nil, errors.New("invalid ruleset")
		}
		if depth <= 1 {
			block = -1
		}
		if depth == 0 {
			table = -1
		}
	}
	if depth != 0 {
		return nil, errors.New("invalid ruleset")
	}
	return objects, nil
}

// A base chain's type, hook, priority, policy and devices: no rule.
func nftChainSetting(bare string) bool {
	for _, p := range []string{"type ", "policy ", "devices ", "flags "} {
		if strings.HasPrefix(bare, p) {
			return true
		}
	}
	return false
}

func nftTargets(line string) []string {
	var targets []string
	for _, m := range nftEdge.FindAllStringSubmatch(nftComment.ReplaceAllString(line, ""), -1) {
		targets = append(targets, nftName(m[1]))
	}
	return targets
}

func nftName(s string) string { return strings.Trim(s, `"`) }
