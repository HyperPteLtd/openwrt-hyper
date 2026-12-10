// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package subscription

import (
	"cmp"
	"slices"
	"strconv"
	"strings"

	"github.com/HyperPteLtd/openwrt-hyper/internal/lazyre"
	"go.yaml.in/yaml/v3"
)

// noCountry is the client profile's line of the nodes without a country.
const noCountry = "ZZ"

// lineCode is a line's country code: two letters (JP), or three as the share links write them.
var lineCode = lazyre.New(`^[A-Z]{2,3}$`)

// clientLine is one line of the clients' mihomo profile: its tag (a country's code, ZZ for
// none), its city as the service names it, and its own proxies.
type clientLine struct {
	Code  string
	City  string
	Sort  int
	Nodes []map[string]any
}

// clientLines reads the clients' mihomo profile (hypersync.CheckProfile) as the desktop client
// lists its lines (hyper-desktop models/connection/profile.py): the selector's members but auto
// and REJECT, ordered by the metadata's sort, then tag. A line's nodes are its group's proxies;
// a line with a fallback is a fallback group whose own nodes are in its load-balance group,
// <tag>.lb. A proxy goes to the core as the service wrote it: every option of its protocol stays.
func clientLines(body []byte) ([]clientLine, error) {
	var doc map[string]any
	if yaml.Unmarshal(body, &doc) != nil {
		return nil, errNoUsableNodes
	}
	meta := object(doc["hypervpn"])
	selector := cmp.Or(field(meta, "selector"), "proxy")
	auto := cmp.Or(field(meta, "auto"), "auto")
	proxies := map[string]map[string]any{}
	for _, item := range list(doc["proxies"]) {
		if m := object(item); m != nil && field(m, "name") != "" {
			proxies[field(m, "name")] = m
		}
	}
	groups := map[string][]string{}
	for _, item := range list(doc["proxy-groups"]) {
		g := object(item)
		var members []string
		for _, m := range list(g["proxies"]) {
			if name, ok := m.(string); ok {
				members = append(members, name)
			}
		}
		groups[field(g, "name")] = members
	}
	described := map[string]map[string]any{}
	for _, item := range list(meta["lines"]) {
		if l := object(item); l != nil && field(l, "tag") != "" {
			described[field(l, "tag")] = l
		}
	}
	own := func(tag string) []map[string]any {
		var nodes []map[string]any
		for _, group := range []string{tag, tag + ".lb"} {
			for _, name := range groups[group] {
				if proxy := proxies[name]; proxy != nil {
					nodes = append(nodes, proxy)
				}
			}
			if len(nodes) > 0 {
				break
			}
		}
		return nodes
	}
	var lines []clientLine
	seen := map[string]bool{}
	for _, tag := range groups[selector] {
		if tag == auto || tag == "REJECT" || tag == "DIRECT" || seen[tag] {
			continue
		}
		seen[tag] = true
		l := described[tag]
		code := strings.ToUpper(cmp.Or(field(l, "country"), tag))
		if !lineCode().MatchString(code) {
			code = noCountry
		}
		line := clientLine{Code: code, City: strings.TrimSpace(field(l, "city")), Sort: number(l["sort"]), Nodes: own(tag)}
		if len(line.Nodes) > 0 {
			lines = append(lines, line)
		}
	}
	slices.SortStableFunc(lines, func(a, b clientLine) int { return cmp.Or(cmp.Compare(a.Sort, b.Sort), strings.Compare(a.Code, b.Code)) })
	if len(lines) == 0 {
		return nil, errNoUsableNodes
	}
	return lines, nil
}

// number reads an integer the metadata may write as a number or a string; 0 otherwise.
func number(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case float64:
		return int(n)
	case string:
		i, _ := strconv.Atoi(strings.TrimSpace(n))
		return i
	}
	return 0
}
