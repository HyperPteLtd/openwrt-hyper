package router

import (
	"context"
	"fmt"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/control"
)

func TestCoreLogLeavesOrdinaryConnectionFailuresToTheRecords(t *testing.T) {
	r := NewRecords()
	r.Record(true)
	sink := logSink{r: r}
	const dial = `time="2026-11-21T06:00:00Z" level=warning msg="[TCP] dial @global (match RuleSet/geosite-cn) 192.168.1.23:%d --> www.example.com:443 error: dial tcp 203.0.113.9:443: i/o timeout"` + "\n"
	for port := range 2 {
		_, _ = fmt.Fprintf(&sink, dial, 51234+port)
	}
	_, _ = sink.Write([]byte(`level=warning msg="because group:auto failed multiple times, activate health check"` + "\n" +
		`level=warning msg="[UDP] Resolve Ip error: couldn't find ip"` + "\n" +
		`level=warning msg="handshake failed: unexpected response status: 407"` + "\n" +
		`time="2026-11-21T06:36:01Z" level=warning msg="Mihomo shutting down"` + "\n"))
	if logs := r.Logs(0, 10); len(logs) != 0 {
		t.Fatal("ordinary traffic reached the log", logs)
	}
	conns := r.Connections(0, 10)
	if len(conns) != 1 || conns[0].Result != "failed" || conns[0].Source != "192.168.1.23" || conns[0].Outbound != "@global" || conns[0].Rule != "RuleSet,geosite-cn" {
		t.Fatal("a retried failure should leave one record", conns)
	}
	if hits := r.RuleHits(); hits["geosite-cn"].Count != 1 {
		t.Fatal(hits)
	}
	// The core's own outbound being refused is a setup problem, not traffic.
	_, _ = sink.Write([]byte(`level=warning msg="[TCP] dial DIRECT 192.168.1.23:5000 --> 198.51.100.1:443 error: dial tcp 198.51.100.1:443: connect: permission denied"` + "\n"))
	if logs := r.Logs(0, 10); len(logs) != 1 || logs[0].Message != "core_outbound_blocked" {
		t.Fatal(logs)
	}
}

func TestFailedDialsStayOutWhenRecordingIsOff(t *testing.T) {
	r := NewRecords()
	r.Failed(control.Connection{Source: "192.168.1.23", Destination: "x:443", Outbound: "@global", Created: 1, Closed: 1, Result: "failed"})
	if conns := r.Connections(0, 10); len(conns) != 0 {
		t.Fatal(conns)
	}
}

// Traffic on or the close of a connection whose record has been dropped neither brings it back
// nor counts its rule again; on a kept record traffic updates the counters in place.
func TestTrafficUpdatesOnlyKeptRecords(t *testing.T) {
	r := NewRecords()
	r.Observe(control.Connection{ID: "long", Destination: "video.example:443", Rule: "RuleSet,Streaming", Created: 1})
	for i := range recordLimit {
		r.Observe(control.Connection{ID: fmt.Sprint(i), Destination: "example.com:443", Created: int64(i + 2)})
	}
	r.Observe(control.Connection{ID: "long", Result: "traffic_observed", Download: 1 << 20})
	r.Observe(control.Connection{ID: "long", Result: "traffic_observed", Download: 2 << 20, Closed: 9})
	for _, c := range r.Connections(0, 100) {
		if c.ID == "long" {
			t.Fatal("a dropped record came back with its traffic")
		}
	}
	if hits := r.RuleHits(); hits["Streaming"].Count != 1 {
		t.Fatalf("the rule was counted again: %+v", hits["Streaming"])
	}
	r.Observe(control.Connection{ID: "0", Result: "traffic_observed", Upload: 5, Download: 7})
	for _, c := range r.Connections(0, 100) {
		if c.ID == "0" && (c.Upload != 5 || c.Download != 7 || c.Destination != "example.com:443") {
			t.Fatalf("a kept record lost its traffic or its details: %+v", c)
		}
	}
}

// A new poller's first snapshot reopens the connections still kept and adds those opened after
// the last read of the poller before it, but not the ones the history dropped; a poller of an
// earlier core records nothing once the core has started again.
func TestAPollerAddsOnlyConnectionsNewToTheHistory(t *testing.T) {
	r := NewRecords()
	observe, wait := r.Poller(r.Generation())
	observe(control.Connection{ID: "dropped", Destination: "old.example:443", Rule: "RuleSet,Streaming", Created: 10})
	for i := range recordLimit {
		observe(control.Connection{ID: fmt.Sprint(i), Destination: "example.com:443", Created: int64(i + 11)})
	}
	ctx, end := context.WithCancel(context.Background())
	r.view <- struct{}{}
	if wait(ctx) != nil {
		t.Fatal("wait")
	}
	end()
	read := r.fetched
	r.CoreStarted("") // a reload of the same subscription keeps the rule set hits
	stale, _ := r.Poller(r.Generation() - 1)
	stale(control.Connection{ID: "late", Destination: "late.example:443", Created: read + 5})
	observe, _ = r.Poller(r.Generation())
	observe(control.Connection{ID: "dropped", Destination: "old.example:443", Rule: "RuleSet,Streaming", Created: 10})
	observe(control.Connection{ID: "0", Destination: "example.com:443", Created: 11})
	observe(control.Connection{ID: "gap", Destination: "gap.example:443", Created: read + 1})
	ids := map[string]control.Connection{}
	for _, c := range r.Connections(0, recordLimit) {
		ids[c.ID] = c
	}
	if _, ok := ids["dropped"]; ok || r.RuleHits()["Streaming"].Count != 1 {
		t.Fatal("a reload brought back a dropped record")
	}
	if _, ok := ids["late"]; ok {
		t.Fatal("the poller of the earlier core still recorded")
	}
	if c, ok := ids["gap"]; !ok || c.Closed != 0 {
		t.Fatal("a connection opened between the pollers was lost")
	}
	if c := ids["0"]; c.Closed != 0 {
		t.Fatal("a connection the new core carries stayed closed")
	}
}
