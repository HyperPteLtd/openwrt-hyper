// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package subscription

import (
	"os"
	"reflect"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/hypersync"
)

// The client profile is the desktop client's golden pair (hyper-desktop
// tests/fixtures/profiles/hypervpn-mihomo{,-fallback}.golden.yaml), placeholder credentials only.
func clientFeed(t *testing.T, name string) *hypersync.Feed {
	body, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	if why := hypersync.CheckProfile(body); why != "" {
		t.Fatal(why)
	}
	feed := hyperFeed("pw")
	feed.Profile, feed.Countries, feed.Remarks, feed.Status = body, nil, "", ""
	return feed
}

func TestHyperProfileFromClientProfile(t *testing.T) {
	for _, name := range []string{"client-profile.yaml", "client-profile-fallback.yaml"} {
		t.Run(name, func(t *testing.T) {
			p, err := HyperProfile(NewHyperSource(nil), clientFeed(t, name), nil)
			if err != nil {
				t.Fatal(err)
			}
			// The lines in the metadata's order, a line's own nodes only (a fallback line's
			// are in its .lb group), each named by its line.
			var names []string
			byName := map[string]Node{}
			for _, n := range p.Nodes {
				names = append(names, n.Name)
				byName[n.Name] = n
			}
			want := []string{"JP 01", "JP 02", "JP 03", "US 01", "US 02", "US 03", "US 04", "SG 01", "SG 02", "SG 03", "SG 04", "SG 05", "ZZ 01"}
			if !reflect.DeepEqual(names, want) {
				t.Fatal(names)
			}
			if len(p.Countries["JP"]) != 3 || len(p.Countries["US"]) != 4 || len(p.Countries["SG"]) != 5 || len(p.Countries["ZZ"]) != 1 {
				t.Fatal(p.Countries)
			}
			if p.Cities["JP"] != "Tokyo" || p.Cities["US"] != "Los Angeles" || p.Cities["ZZ"] != "" {
				t.Fatal(p.Cities)
			}
			// VLESS with REALITY goes to the core as the service wrote it.
			vless := byName["US 03"].Outbound
			reality, _ := vless["reality-opts"].(map[string]any)
			if vless["type"] != "vless" || vless["flow"] != "xtls-rprx-vision" || vless["client-fingerprint"] != "firefox" ||
				vless["servername"] != "www.example.org" || vless["tls"] != true || vless["encryption"] != "none" ||
				reality["public-key"] != "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" || reality["short-id"] != "89ef" {
				t.Fatalf("%#v", vless)
			}
			// AnyTLS with REALITY, Naive over TCP and Hysteria 2's hops too.
			anytls := byName["JP 02"].Outbound
			if r, _ := anytls["reality-opts"].(map[string]any); anytls["type"] != "anytls" || r["short-id"] != "0123abcd" || anytls["client-fingerprint"] != "chrome" {
				t.Fatalf("%#v", anytls)
			}
			if naive := byName["JP 03"].Outbound; naive["type"] != "naive" || naive["udp-over-tcp"] != true || naive["username"] != "4242" {
				t.Fatalf("%#v", naive)
			}
			if hy2 := byName["US 01"].Outbound; hy2["hop-interval"] != 30 || hy2["ports"] != "20000-20100,20200" || hy2["obfs"] != "salamander" {
				t.Fatalf("%#v", hy2)
			}
			// The node list says each node's country and city.
			summary := p.Summary().Nodes
			if summary[0].Country != "JP" || summary[0].City != "Tokyo" || summary[12].Country != "ZZ" || summary[12].City != "" {
				t.Fatalf("%+v", summary)
			}
		})
	}
}

func TestClientProfileWithoutLines(t *testing.T) {
	body := []byte(`hypervpn: {"contract":1,"lines":[]}
proxies: []
proxy-groups:
  - {"name":"proxy","type":"select","proxies":["REJECT"]}
`)
	if why := hypersync.CheckProfile(body); why != "" {
		t.Fatal(why)
	}
	feed := clientFeed(t, "client-profile.yaml")
	feed.Profile = body
	if _, err := HyperProfile(NewHyperSource(nil), feed, nil); err != errNoUsableNodes {
		t.Fatal(err)
	}
}
