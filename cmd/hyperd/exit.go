package main

import (
	"context"
	"io"
	"maps"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/HyperPteLtd/openwrt-hyper/internal/router"
	"github.com/HyperPteLtd/openwrt-hyper/internal/subscription"
)

const (
	exitTrace   = "https://www.cloudflare.com/cdn-cgi/trace"
	maxTrace    = 4 << 10
	exitTimeout = 8 * time.Second
	exitTTL     = 2 * time.Minute
	exitRetry   = 30 * time.Second
)

// The router's own traffic is not always captured, so a lookup while the core runs goes through
// it explicitly.
var (
	exitClient = func() *http.Client {
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.Proxy = nil
		tr.DisableKeepAlives = true
		return &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}}
	}()
	throughCore = subscription.ThroughCore
)

func lookupExit(ctx context.Context, proxy bool) (router.Exit, bool) {
	client, via := exitClient, "direct"
	if proxy {
		client, via = throughCore(*exitClient), "proxy"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, exitTrace, nil)
	if err != nil {
		return router.Exit{}, false
	}
	res, err := client.Do(req)
	if err != nil {
		return router.Exit{}, false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return router.Exit{}, false
	}
	e, ok := readTrace(res.Body)
	e.Via = via
	return e, ok
}

// readTrace takes the ip and loc lines of a Cloudflare trace.
func readTrace(r io.Reader) (router.Exit, bool) {
	body, err := io.ReadAll(io.LimitReader(r, maxTrace+1))
	if err != nil || len(body) > maxTrace {
		return router.Exit{}, false
	}
	var e router.Exit
	for _, line := range strings.Split(string(body), "\n") {
		key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		switch key {
		case "ip":
			if a, err := netip.ParseAddr(value); err == nil {
				e.IP = a.String()
			}
		case "loc":
			e.Country = traceCountry(value)
		}
	}
	return e, e.IP != ""
}

// traceCountry is a two-letter country code; Cloudflare's XX (unknown) and T1 (Tor) are none.
func traceCountry(loc string) string {
	if len(loc) != 2 || strings.Trim(loc, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") != "" {
		return ""
	}
	if loc = strings.ToUpper(loc); loc == "XX" {
		return ""
	}
	return loc
}

// exitKey is the connection state an exit was looked up in. While the core runs it includes the
// saved and applied revisions and the members the core confirmed; automatic groups switch inside
// the core unseen, which the TTL covers.
type exitKey struct {
	phase             string
	since             int64
	revision, applied uint64
	members           string
}

func exitState(st router.Status, m *router.Manager) exitKey {
	k := exitKey{phase: st.Phase, since: st.RunningSince}
	if st.Phase != "running" {
		return k
	}
	k.revision, k.applied = st.Intent.Revision, st.Applied
	groups := m.GroupState(st.Intent.Source)
	for _, id := range slices.Sorted(maps.Keys(groups)) {
		k.members += id + "\x00" + groups[id].Applied + "\x00"
	}
	return k
}

// exitCache keeps the last exit lookup of one connection state. Reading never waits: a missing
// or stale value starts a lookup in the background, one at a time. Without lookup it stays empty.
type exitCache struct {
	lookup func(context.Context, bool) (router.Exit, bool)

	mu      sync.Mutex
	key     exitKey
	exit    *router.Exit
	started time.Time // of the last lookup for key
	busy    bool
	gen     uint64
	cancel  context.CancelFunc
}

func (c *exitCache) read(ctx context.Context, k exitKey, now time.Time) *router.Exit {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.lookup == nil {
		return nil
	}
	if k != c.key {
		if c.cancel != nil {
			c.cancel()
		}
		c.key, c.exit, c.started = k, nil, time.Time{}
		c.gen++
	}
	wait := exitTTL
	if c.exit == nil {
		wait = exitRetry
	}
	if !c.busy && (c.started.IsZero() || now.Sub(c.started) >= wait) {
		lookup, cancel := context.WithTimeout(ctx, exitTimeout)
		c.busy, c.started, c.cancel = true, now, cancel
		go c.run(lookup, cancel, k.phase == "running", c.gen)
	}
	if c.exit == nil {
		return nil
	}
	e := *c.exit
	return &e
}

func (c *exitCache) run(ctx context.Context, cancel context.CancelFunc, proxy bool, gen uint64) {
	defer cancel()
	e, ok := c.lookup(ctx, proxy)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.busy = false
	if gen != c.gen {
		return
	}
	c.exit = nil
	if ok {
		c.exit = &e
	}
}
