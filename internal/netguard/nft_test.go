package netguard

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
)

// A router's ruleset as nftables-nojson prints it (nft list ruleset): fw4's table, with
// OpenClash's chain reached from a verdict map, a PassWall 2 table, and this router's own.
const nftTextRuleset = `table inet fw4 {
	comment "fw4"
	flowtable ft {
		hook ingress priority filter
		devices = { eth0, eth1 }
	}

	set lan_hosts {
		type ipv4_addr
		flags interval
		elements = { 10.0.0.0/8,
			     192.168.1.0/24 }
	}

	chain input {
		type filter hook input priority filter; policy accept;
		iifname "lo" accept comment "!fw4: Accept traffic from loopback"
		ct state vmap { established : accept, related : accept, invalid : drop } comment "!fw4: Handle inbound flows"
		meta l4proto vmap { tcp : jump openclash_input, udp : goto input_lan }
	}

	chain input_lan {
		jump accept_from_lan
	}
}
table ip passwall2 {
	chain dns {
		comment "PSW2 DNS"
	}
}
table inet hyper {
	comment "hyper-owned-v1"
	chain prerouting {
		type filter hook prerouting priority mangle; policy accept;
	}
}
`

var nftTextFound = map[Resource]bool{
	{"nft", "inet jump openclash", "openclash"}: true,
	{"nft", "ip table passwall2", "passwall2"}:  true,
	{"nft", "ip chain passwall2", "passwall2"}:  true,
}

func TestNftTextReadsAsJSONDoes(t *testing.T) {
	objects, err := nftText([]byte(nftTextRuleset))
	if err != nil {
		t.Fatal(err)
	}
	c := collector{seen: map[Resource]bool{}, own: ownership{activeNft: true}}
	c.nftObjects(objects)
	if !reflect.DeepEqual(c.seen, nftTextFound) {
		t.Fatal(c.sorted())
	}
	// The same ruleset's JSON: the jump inside the verdict map counts there too.
	j := `{"nftables":[{"metainfo":{"version":"1.0.6","json_schema_version":1}},
		{"table":{"family":"inet","name":"fw4","comment":"fw4"}},
		{"rule":{"family":"inet","table":"fw4","chain":"input","expr":[{"vmap":{"key":{"meta":{"key":"l4proto"}},
			"data":{"set":[["tcp",{"jump":{"target":"openclash_input"}}],["udp",{"goto":{"target":"input_lan"}}]]}}}]}},
		{"table":{"family":"ip","name":"passwall2"}},{"chain":{"family":"ip","table":"passwall2","name":"dns","comment":"PSW2 DNS"}},
		{"table":{"family":"inet","name":"hyper","comment":"hyper-owned-v1"}}]}`
	c.seen = map[Resource]bool{}
	if err := c.nft([]byte(j)); err != nil || !reflect.DeepEqual(c.seen, nftTextFound) {
		t.Fatal(err, c.sorted())
	}
	// A table of the same name this router does not own.
	c.seen = map[Resource]bool{}
	c.own.activeNft = false
	c.nftObjects(objects)
	if !c.seen[Resource{"nft", "inet hyper (unknown owner)", ""}] {
		t.Fatal(c.sorted())
	}
}

func TestNftRulesetWithoutJSON(t *testing.T) {
	nojson := func(args ...string) ([]byte, error) {
		if args[0] == "-j" {
			return nil, errors.New("JSON support not compiled-in")
		}
		return []byte(nftTextRuleset), nil
	}
	loaded := func() bool { return true }
	c := collector{seen: map[Resource]bool{}, own: ownership{activeNft: true}}
	c.nftRuleset(nojson, false, loaded)
	if !reflect.DeepEqual(c.seen, nftTextFound) {
		t.Fatal(c.sorted())
	}
	// JSON that does not read as a ruleset falls back to the text as well.
	c.seen = map[Resource]bool{}
	c.nftRuleset(func(args ...string) ([]byte, error) {
		if args[0] == "-j" {
			return []byte(`{"nftables":null}`), nil
		}
		return []byte(nftTextRuleset), nil
	}, true, loaded)
	if !reflect.DeepEqual(c.seen, nftTextFound) {
		t.Fatal(c.sorted())
	}
	// nft that cannot list at all: only fw3 with no nf_tables in the kernel has nothing to check.
	broken := func(...string) ([]byte, error) { return nil, errors.New("Protocol not supported") }
	unverified := map[Resource]bool{{"unverified", "nft list ruleset", ""}: true}
	for _, tc := range []struct {
		fw4, loaded bool
		want        map[Resource]bool
	}{{false, false, map[Resource]bool{}}, {false, true, unverified}, {true, false, unverified}, {true, true, unverified}} {
		c.seen = map[Resource]bool{}
		c.nftRuleset(broken, tc.fw4, func() bool { return tc.loaded })
		if !reflect.DeepEqual(c.seen, tc.want) {
			t.Fatal(tc.fw4, tc.loaded, c.sorted())
		}
	}
	// Text that does not read as a ruleset is unverified too.
	c.seen = map[Resource]bool{}
	c.nftRuleset(func(args ...string) ([]byte, error) {
		if args[0] == "-j" {
			return nil, errors.New("JSON support not compiled-in")
		}
		return []byte("table inet fw4 {\n\tchain input {\n"), nil
	}, false, loaded)
	if !reflect.DeepEqual(c.seen, unverified) {
		t.Fatal(c.sorted())
	}
}

func TestNftTextRefusesWhatIsNoRuleset(t *testing.T) {
	for _, text := range []string{
		"table inet fw4 {\n",
		"}\n",
		"chain input {\n}\n",
		"table inet fw4 {\n}\n}\n",
		"Error: Could not process rule: Operation not supported\n",
	} {
		if _, err := nftText([]byte(text)); err == nil {
			t.Fatalf("read %q", text)
		}
	}
	if objects, err := nftText(nil); err != nil || len(objects) != 0 {
		t.Fatal("an empty ruleset", objects, err)
	}
}

// nftables' own test dumps hold each ruleset as nft prints it in text and in JSON; both reads
// must find the same objects, comments and jumps. With nftables' sources:
// HYPER_NFT_DUMPS=<nftables>/tests/shell/testcases go test -run NftDumps ./internal/netguard
func TestNftDumpsReadAlike(t *testing.T) {
	dir := os.Getenv("HYPER_NFT_DUMPS")
	if dir == "" {
		t.Skip("HYPER_NFT_DUMPS unset")
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*/dumps/*.json-nft"))
	if len(files) == 0 {
		t.Fatal("no dumps in", dir)
	}
	view := func(objects []nftObject) []string {
		var out []string
		for _, o := range objects {
			if o.kind != "metainfo" {
				targets := append([]string(nil), o.targets...)
				sort.Strings(targets)
				out = append(out, fmt.Sprintf("%s %s %s %s %q %q", o.kind, o.family, o.table, o.name, o.comment, targets))
			}
		}
		sort.Strings(out)
		return out
	}
	for _, f := range files {
		js, _ := os.ReadFile(f)
		text, err := os.ReadFile(f[:len(f)-len(".json-nft")] + ".nft")
		if err != nil {
			continue
		}
		a, err := nftJSON(js)
		if err != nil {
			t.Fatal(f, err)
		}
		b, err := nftText(text)
		if err != nil {
			t.Fatal(f, err)
		}
		if !reflect.DeepEqual(view(a), view(b)) {
			t.Errorf("%s:\njson %q\ntext %q", f, view(a), view(b))
		}
	}
	t.Logf("%d dumps read alike", len(files))
}
