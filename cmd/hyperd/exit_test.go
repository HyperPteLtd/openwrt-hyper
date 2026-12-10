package main

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HyperPteLtd/openwrt-hyper/internal/router"
)

func TestReadTrace(t *testing.T) {
	for _, tt := range []struct {
		name, body string
		ok         bool
		want       router.Exit
	}{
		{"good", "fl=12f1\nh=www.cloudflare.com\nip=203.0.113.8\nts=1765250000.1\nloc=hk\ntls=TLSv1.3\n", true, router.Exit{IP: "203.0.113.8", Country: "HK"}},
		{"crlf ipv6", "ip=2001:db8::8\r\nloc=US\r\n", true, router.Exit{IP: "2001:db8::8", Country: "US"}},
		{"missing ip", "fl=12f1\nloc=HK\n", false, router.Exit{}},
		{"bad ip", "ip=203.0.113\nloc=HK\n", false, router.Exit{}},
		{"unknown country", "ip=203.0.113.8\nloc=XX\n", true, router.Exit{IP: "203.0.113.8"}},
		{"tor", "ip=203.0.113.8\nloc=T1\n", true, router.Exit{IP: "203.0.113.8"}},
		{"not a code", "ip=203.0.113.8\nloc=HKG\n", true, router.Exit{IP: "203.0.113.8"}},
		{"oversized", "ip=203.0.113.8\nloc=HK\n" + strings.Repeat("x", maxTrace), false, router.Exit{}},
	} {
		got, ok := readTrace(strings.NewReader(tt.body))
		if ok != tt.ok || ok && got != tt.want {
			t.Errorf("%s: %+v %v", tt.name, got, ok)
		}
	}
}

func exitIdle(t *testing.T, c *exitCache) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
		c.mu.Lock()
		busy := c.busy
		c.mu.Unlock()
		if !busy {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("lookup still running")
		}
	}
}

func TestExitCacheFollowsConnectionState(t *testing.T) {
	type call struct {
		proxy bool
		reply chan bool
	}
	calls := make(chan call)
	var active atomic.Int32
	c := &exitCache{lookup: func(ctx context.Context, proxy bool) (router.Exit, bool) {
		if active.Add(1) > 1 {
			t.Error("two lookups at once")
		}
		defer active.Add(-1)
		e := router.Exit{IP: "203.0.113.8", Country: "HK", Via: map[bool]string{true: "proxy", false: "direct"}[proxy]}
		reply := make(chan bool)
		select {
		case calls <- call{proxy, reply}:
		case <-ctx.Done():
			return router.Exit{}, false
		}
		select {
		case ok := <-reply:
			return e, ok
		case <-ctx.Done():
			// An answer that raced the change.
			return e, true
		}
	}}
	ctx := t.Context()
	respond := func(proxy, ok bool) {
		t.Helper()
		select {
		case got := <-calls:
			if got.proxy != proxy {
				t.Fatalf("looked up with proxy %v, want %v", got.proxy, proxy)
			}
			got.reply <- ok
		case <-time.After(5 * time.Second):
			t.Fatal("no lookup started")
		}
		exitIdle(t, c)
	}
	none := func(k exitKey, at time.Time) {
		t.Helper()
		if e := c.read(ctx, k, at); e != nil {
			t.Fatalf("%+v reported %+v", k, *e)
		}
	}
	reported := func(k exitKey, at time.Time, via string) {
		t.Helper()
		if e := c.read(ctx, k, at); e == nil || *e != (router.Exit{IP: "203.0.113.8", Country: "HK", Via: via}) {
			t.Fatalf("%+v reported %+v", k, e)
		}
	}
	quiet := func() {
		t.Helper()
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.busy {
			t.Fatal("lookup started")
		}
	}
	now := time.Unix(1_000_000, 0)
	stopped := exitKey{phase: "direct"}
	running := exitKey{phase: "running", since: 42, revision: 3, applied: 3}
	switched := running
	switched.members = "group:a\x00node:b\x00"

	none(stopped, now)
	none(stopped, now)
	respond(false, true)
	reported(stopped, now.Add(time.Second), "direct")
	quiet()

	// Another phase drops the value at once; the lookup goes through the core.
	none(running, now)
	respond(true, false)
	none(running, now.Add(exitRetry-time.Second))
	quiet()
	none(running, now.Add(exitRetry))
	respond(true, true)
	reported(running, now.Add(exitRetry), "proxy")
	quiet()
	// A stale value stays while its refresh runs.
	reported(running, now.Add(exitRetry+exitTTL), "proxy")
	respond(true, true)

	// Another node drops it too. A change while that lookup runs cancels it, and its answer is
	// not reported for the new state.
	none(switched, now.Add(exitRetry+exitTTL))
	select {
	case <-calls:
	case <-time.After(5 * time.Second):
		t.Fatal("no lookup started")
	}
	none(stopped, now.Add(exitRetry+exitTTL))
	exitIdle(t, c)
	none(stopped, now.Add(exitRetry+exitTTL))
	respond(false, true)
	reported(stopped, now.Add(exitRetry+exitTTL), "direct")
}

// upBackend starts, stays healthy and confirms every selection.
type upBackend struct{}

func (upBackend) Direct(context.Context) error                 { return nil }
func (upBackend) Fault(context.Context) (bool, error)          { return false, nil }
func (upBackend) Start(context.Context, router.Intent) error   { return nil }
func (upBackend) Healthy(context.Context) error                { return nil }
func (upBackend) Select(context.Context, string, string) error { return nil }

func TestStatusReportsTheExitOfTheWayOut(t *testing.T) {
	var mu sync.Mutex
	var paths []string
	proxyExit := "ip=203.0.113.8\nloc=HK\n"
	trace := func(path string, body func() string) http.RoundTripper {
		return providerTransport(func(r *http.Request) (*http.Response, error) {
			mu.Lock()
			defer mu.Unlock()
			paths = append(paths, path)
			if r.URL.String() != exitTrace {
				t.Error(r.URL)
			}
			return answer(200, body())
		})
	}
	previous, core := exitClient, throughCore
	t.Cleanup(func() { exitClient, throughCore = previous, core })
	exitClient = &http.Client{Transport: trace("direct", func() string { return "ip=198.51.100.2\nloc=CN\n" })}
	throughCore = func(c http.Client) *http.Client {
		c.Transport = trace("proxy", func() string { return proxyExit })
		return &c
	}

	m := router.New(router.Disk{Path: filepath.Join(t.TempDir(), "intent.json")}, upBackend{}, router.DefaultTiming)
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { m.Run(ctx); close(done) }()
	s := &app{m: m, sys: router.NewSystem(), ctx: ctx, exits: exitCache{lookup: lookupExit}}
	t.Cleanup(func() { stop(); <-done; exitIdle(t, &s.exits) })
	status := func() router.Status {
		t.Helper()
		v, err := s.handle(context.Background(), "status", request{})
		if err != nil {
			t.Fatal(err)
		}
		return v.(router.Status)
	}
	until := func(what string, ok func(router.Status) bool) router.Status {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
			if st := status(); ok(st) {
				return st
			} else if time.Now().After(deadline) {
				t.Fatalf("%s: %+v", what, st)
			}
		}
	}
	used := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), paths...)
	}

	st := until("direct exit", func(st router.Status) bool { return st.Phase == "direct" && st.Exit != nil })
	if *st.Exit != (router.Exit{IP: "198.51.100.2", Country: "CN", Via: "direct"}) || strings.Contains(strings.Join(used(), " "), "proxy") {
		t.Fatal(*st.Exit, used())
	}

	if _, err := m.Change(nil, func(i *router.Intent) error { i.Enabled, i.Source = true, "sub"; return nil }); err != nil {
		t.Fatal(err)
	}
	if st := until("running", func(st router.Status) bool { return st.Phase == "running" }); st.Exit != nil {
		t.Fatal("the direct exit outlived the start", *st.Exit)
	}
	st = until("proxy exit", func(st router.Status) bool { return st.Exit != nil })
	if *st.Exit != (router.Exit{IP: "203.0.113.8", Country: "HK", Via: "proxy"}) {
		t.Fatal(*st.Exit)
	}
	if got := used(); got[len(got)-1] != "proxy" || strings.Count(strings.Join(got, " "), "proxy") != 1 {
		t.Fatal(got)
	}

	// Another node: the old exit goes, and the new one is looked up through the core.
	mu.Lock()
	proxyExit = "ip=203.0.113.9\nloc=JP\n"
	mu.Unlock()
	if _, err := m.Choose("sub", "group:a", "node:b"); err != nil {
		t.Fatal(err)
	}
	if st := status(); st.Exit != nil {
		t.Fatal("the exit outlived the node", *st.Exit)
	}
	st = until("new node's exit", func(st router.Status) bool {
		return st.Exit != nil && st.Exit.IP == "203.0.113.9" && m.GroupState("sub")["group:a"].Applied == "node:b"
	})
	if *st.Exit != (router.Exit{IP: "203.0.113.9", Country: "JP", Via: "proxy"}) || used()[len(used())-1] != "proxy" {
		t.Fatal(*st.Exit, used())
	}
}
