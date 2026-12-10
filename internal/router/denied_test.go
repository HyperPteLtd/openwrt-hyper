package router

import (
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/control"
)

func TestDeniedOperation(t *testing.T) {
	for in, want := range map[string]string{
		`time="x" level=error msg="[tcp] dial direct (match ruleset/cn) 10.0.0.2:5000 --> api.example.com:443 error: dial tcp 1.2.3.4:443: connect: permission denied"`: "tcp dial direct match ruleset/cn <addr> --> <host> error: dial tcp <addr>: connect",
		`level=error msg="start udp listener error: listen udp [::]:53: bind: permission denied"`:                                                                       "start udp listener error: listen udp <addr>: bind",
		`level=error msg="open /etc/hyper/secret/deep/file.yaml: operation not permitted"`:                                                                              "open /etc/hyper/...",
		`level=error msg="mystery"`: "",
	} {
		if got := deniedOperation(in); got != want {
			t.Errorf("%s\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestARestartEndsTheConnectionsTheCoreLeftOpen(t *testing.T) {
	r := NewRecords()
	r.Observe(control.Connection{ID: "a", Destination: "example.com:443", Outbound: "node:old", Chain: []string{"node:old", "group:old"}, Created: 1})
	r.ruleHits["Streaming"] = &RuleHit{Count: 1}
	r.CoreStarted("a")
	if c := r.Connections(0, 8); len(c) != 1 || c[0].Closed == 0 {
		t.Fatalf("a connection the old core carried stayed open: %+v", c)
	}
	// The new core's first snapshot opens again the connections it still carries.
	r.Observe(control.Connection{ID: "a", Destination: "example.com:443", Outbound: "node:old", Created: 1})
	if c := r.Connections(0, 8); c[0].Closed != 0 {
		t.Fatalf("a connection the new core carries stayed closed: %+v", c)
	}
	r.CoreStopped()
	if c := r.Connections(0, 8); c[0].Closed == 0 {
		t.Fatal("a stop left a connection open")
	}
	r.ruleHits["Streaming"] = &RuleHit{Count: 1}
	r.CoreStarted("a")
	if len(r.ruleHits) != 1 {
		t.Fatal("a restart of the same subscription keeps its rule set hits")
	}
	r.CoreStarted("b")
	if len(r.ruleHits) != 0 || len(r.connections) != 1 {
		t.Fatal("a switch drops rule set hits and keeps the connection history")
	}
}
