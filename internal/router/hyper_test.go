// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package router

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"

	"github.com/HyperPteLtd/openwrt-hyper/internal/hypersync"
	"github.com/HyperPteLtd/openwrt-hyper/internal/kernel"
	"github.com/HyperPteLtd/openwrt-hyper/internal/subscription"
)

// A sign-out removes the profile, but the router can still have a saved selection.
// A transport change can also replace every ID while the old profile is still in use.
func TestHyperReplacesMissingSelection(t *testing.T) {
	src := subscription.NewHyperSource(nil)
	profile := func(links string) subscription.Profile {
		t.Helper()
		p, err := subscription.HyperProfile(src, &hypersync.Feed{Countries: []hypersync.Country{{Code: "JP", Body: []byte(links)}}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	old := profile("anytls://pw@jp1.example.org:443#JP%2001\n")
	var links strings.Builder
	for n := 1; n <= 8; n++ {
		fmt.Fprintf(&links, "naive+https://u:pw@jp%d.example.org:443#JP%%20%02d\n", n, n)
	}
	p := profile(links.String())
	stale, valid := old.Nodes[0].ID, p.Nodes[1].ID
	smart := subscription.HyperGroupID()
	for _, mode := range []string{"smart", "global"} {
		t.Run(mode, func(t *testing.T) {
			group, other := smart, Global
			if mode == "global" {
				group, other = other, group
			}
			i := initial()
			i.Source, i.Mode = p.Source, mode
			choices := map[string]string{group: stale, other: valid}
			i.Choices = map[string]map[string]string{p.Source: choices}
			for _, prev := range []*subscription.Profile{nil, &old} {
				c := subscription.Assess(p, prev, subscription.Policy{Choices: choices, Scheduled: prev != nil})
				if c.Decision != "ready" || len(c.Changes.Added) != 8 || len(c.Changes.InvalidTargets) != 0 {
					t.Errorf("refresh %s: %v, missing %v", c.Decision, c.Notices, c.Changes.InvalidTargets)
				}
			}
			// Preflight sees the old intent. Only a committed update can change it.
			caps := kernel.TargetCapabilities{Control: kernel.Controller, TProxy: true, Naive: true}
			net := Network{Method: "tproxy", Resolver: "1.1.1.1"}
			built, err := compile(i, p, caps, net, strings.Repeat("x", 32))
			if err != nil || strings.Contains(string(built.data), stale) || choices[group] != stale {
				t.Errorf("preflight with stale selection: %v", err)
			}
			store := &fakeStore{i: i}
			m := New(store, nil, DefaultTiming)
			m.PruneChoices(p.Source, p)
			got := store.i.Choices[p.Source]
			if len(got) != 1 || got[other] != valid || m.GroupState(p.Source)[group].Saved != "" {
				t.Errorf("persisted selections: %v", got)
			}
			rev := store.i.Revision
			m.PruneChoices(p.Source, p)
			if store.i.Revision != rev {
				t.Error("unchanged choices rewrote intent")
			}
		})
	}
	// A custom group naming that same node must still block the update.
	c := subscription.Assess(p, &old, subscription.Policy{Choices: map[string]string{smart: stale}, ActiveIDs: []string{stale}})
	if c.Decision != "blocked" || !slices.Equal(c.Changes.InvalidTargets, []string{stale}) {
		t.Fatalf("explicit node reference: %s %v", c.Decision, c.Changes.InvalidTargets)
	}
}

// The Hyper profile compiles in every mode: its lists become file rule sets in catalog order,
// mainland names and addresses use the built-in sets, and the rest go to its selector.
func TestCompileHyperProfile(t *testing.T) {
	feed := &hypersync.Feed{
		Countries: []hypersync.Country{
			{Code: "JP", Sort: 9, Body: []byte("anytls://pw@jp.example.com:443?sni=jp.example.com#日本 01\n")},
			{Code: "US", Sort: 1, Body: []byte("vless://11111111-2222-3333-4444-555555555555@us.example.com:443?security=tls&sni=us.example.com&type=ws&path=%2Fws#美国 01\n")},
		},
		Catalog: &hypersync.Catalog{Lists: []hypersync.List{
			{CatalogEntry: hypersync.CatalogEntry{Key: "中国常用域名", Policy: "DIRECT", Enabled: true}, Parsed: &hypersync.RuleList{Suffix: []string{"baidu.com"}}},
			{CatalogEntry: hypersync.CatalogEntry{Key: "streaming", Policy: "PROXY", Enabled: true, Sort: 1}, Parsed: &hypersync.RuleList{Suffix: []string{"netflix.com"}, CIDR: []string{"1.2.3.0/24"}}},
		}},
	}
	p, err := subscription.HyperProfile(subscription.NewHyperSource(nil), feed, nil)
	if err != nil {
		t.Fatal(err)
	}
	group := p.Groups[0].ID
	for _, mode := range []string{"smart", "global", "direct"} {
		i := initial()
		i.Source, i.Mode = p.Source, mode
		data, err := Compile(i, p, kernel.TargetCapabilities{Control: kernel.Controller, TProxy: true, TUN: true}, Network{Method: "tproxy", Resolver: "1.1.1.1"}, strings.Repeat("x", 32))
		if err != nil {
			t.Fatalf("%s: %v", mode, err)
		}
		var cfg struct {
			Proxies []struct {
				Name, Type string
			}
			Providers map[string]struct{ Behavior, Format, Path string } `yaml:"rule-providers"`
			Rules     []string
		}
		if err := yaml.Unmarshal(data, &cfg); err != nil {
			t.Fatal(err)
		}
		if len(cfg.Proxies) != 2 || cfg.Proxies[0].Type != "anytls" || cfg.Proxies[1].Type != "vless" {
			t.Fatalf("%s: proxies %+v", mode, cfg.Proxies)
		}
		if mode != "smart" {
			continue
		}
		var lists []string
		for _, r := range cfg.Rules {
			if strings.HasPrefix(r, "RULE-SET,list-") {
				lists = append(lists, r)
			}
		}
		if len(lists) != 3 || !strings.HasSuffix(lists[0], ",DIRECT") || !strings.HasSuffix(lists[1], ","+group) || !strings.HasSuffix(lists[2], ","+group+",no-resolve") {
			t.Fatalf("catalog rules %v (all %v)", lists, cfg.Rules)
		}
		for _, r := range lists {
			name := strings.Split(r, ",")[1]
			if pv, ok := cfg.Providers[name]; !ok || pv.Format != "text" || !strings.HasPrefix(pv.Path, "./rulesets/") {
				t.Fatalf("%s: provider %+v", name, pv)
			}
		}
		if !slices.Contains(cfg.Rules, "RULE-SET,"+dnsDomesticSet+",DIRECT") || cfg.Rules[len(cfg.Rules)-1] != "MATCH,"+group {
			t.Fatalf("mainland or default route missing: %v", cfg.Rules)
		}
	}
}

// A subscription containing only Naive must keep both transports all the
// way to the installed core, including when we start from share links.
func TestCompileNaiveHyperProfile(t *testing.T) {
	feed := &hypersync.Feed{Countries: []hypersync.Country{{Code: "JP", Body: []byte(
		"naive+https://u:pw@a.example.org?sni=a.example.org#JP%2001\n" +
			"naive+quic://u:pw@b.example.org:8443?quic-congestion-control=bbr#JP%2002\n")}}}
	p, err := subscription.HyperProfile(subscription.NewHyperSource(nil), feed, nil)
	if err != nil {
		t.Fatal(err)
	}
	i := initial()
	i.Source, i.Mode = p.Source, "smart"
	caps := kernel.TargetCapabilities{Control: kernel.Controller, TProxy: true, TUN: true, Naive: true}
	data, err := Compile(i, p, caps, Network{Method: "tproxy", Resolver: "1.1.1.1"}, strings.Repeat("x", 32))
	if err != nil {
		t.Fatal(err)
	}
	var cfg struct{ Proxies []map[string]any }
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Proxies) != 2 || cfg.Proxies[0]["quic"] == true || cfg.Proxies[1]["quic"] != true || cfg.Proxies[1]["quic-congestion-control"] != "bbr" {
		t.Fatal("Naive HTTPS or QUIC transport lost while compiling")
	}
	for _, p := range cfg.Proxies {
		if p["type"] != "naive" || p["udp-over-tcp"] != true {
			t.Fatal("invalid Naive outbound")
		}
	}
	if bin := os.Getenv("HYPER_DIAGNOSTIC_CORE"); bin != "" {
		dir := t.TempDir()
		builtin, err := filepath.Abs("../../files/usr/share/hyper/rules")
		if err != nil {
			t.Fatal(err)
		}
		if err = os.Symlink(builtin, filepath.Join(dir, "builtin")); err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(dir, "config.yaml")
		if err = os.WriteFile(file, data, 0600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.CommandContext(t.Context(), bin, "-t", "-d", dir, "-f", file).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
	}
}
