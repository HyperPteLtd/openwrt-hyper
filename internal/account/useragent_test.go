// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package account

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
)

// The deployed server's readers, as hyper-desktop's tests/test_user_agent.py writes them: the
// profile from the product and kernel tokens (profile.Match), the app version and platform from
// the first word of the parenthesis (clientlog.hyperVPNAgent).
var (
	serverProduct  = regexp.MustCompile(`(?i)(?:^|[\s;(])hypervpn/\d`)
	serverLibbox   = regexp.MustCompile(`(?i)(?:^|[\s;(])libbox/(\d+)\.(\d+)\.(\d+)`)
	serverMihomo   = regexp.MustCompile(`(?i)(?:^|[\s;(])mihomo/\d`)
	serverActivity = regexp.MustCompile(`(?i)\bHyperVPN/([0-9][0-9A-Za-z.+-]*)(?:\s*\(([^;)]+))?`)
)

func TestUserAgentReadsAsTheServerReadsIt(t *testing.T) {
	ua := buildUserAgent("v1.0.0", "24.10.4", "aarch64_cortex-a53", "1.0.1")
	if ua != "HyperVPN/1.0.0 (OpenWrt; 24.10.4; aarch64_cortex-a53) mihomo/1.0.1" {
		t.Fatal(ua)
	}
	if !serverProduct.MatchString(ua) || serverLibbox.MatchString(ua) || !serverMihomo.MatchString(ua) {
		t.Fatal("the server would not pick the mihomo profile:", ua)
	}
	m := serverActivity.FindStringSubmatch(ua)
	if m == nil || m[1] != "1.0.0" || strings.ToLower(strings.TrimSpace(m[2])) != "openwrt" {
		t.Fatal("the server reads another version or platform:", m)
	}
	// Whatever the router says, each segment stays readable and the header short.
	odd := buildUserAgent("dev", "SNAPSHOT (r1234;x)é", strings.Repeat("a", 80), "openweir-v1.0.1")
	if !strings.HasPrefix(odd, "HyperVPN/0.0.0 (OpenWrt; SNAPSHOT r1234 x") || strings.Count(odd, "(") != 1 || strings.Count(odd, ";") != 2 || len(odd) >= 200 {
		t.Fatal(odd)
	}
	if !strings.HasSuffix(odd, "mihomo/0") {
		t.Fatal("a release-line tag is not a version:", odd)
	}
}

func TestRouterSaysItselfFromItsFiles(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	old := []string{releaseFile, modelFile, hostnameFile, coreStateFile, appVersion}
	t.Cleanup(func() {
		releaseFile, modelFile, hostnameFile, coreStateFile, appVersion = old[0], old[1], old[2], old[3], old[4]
		identityOnce = sync.Once{}
	})
	releaseFile = write("release", "DISTRIB_ID='OpenWrt'\nDISTRIB_RELEASE='24.10.4'\nDISTRIB_ARCH='mipsel_24kc'\n")
	modelFile = write("model", "Xiaomi Mi Router 4A Gigabit Edition\n")
	hostnameFile = write("hostname", "客厅 路由器\n")
	coreStateFile = write("state.json", `{"Active":{"tag":"openweir-v1.0.1"},"Selected":{"tag":"openweir-v1.0.2"}}`)
	appVersion = "1.0.0"
	identityOnce = sync.Once{}
	var got http.Header
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		w.Write([]byte(`{"code":200,"data":{}}`))
	}))
	defer server.Close()
	c := newClient(t, server.URL)
	c.Request(t.Context(), http.MethodGet, "/v1/public/user/info", Options{NoAuth: true, Query: map[string]string{"language": "en-US"}})
	if got.Get("User-Agent") != "HyperVPN/1.0.0 (OpenWrt; 24.10.4; mipsel_24kc) mihomo/1.0.1" || got.Get("Accept-Language") != "en-US" ||
		got.Get("X-Device-Platform") != "Linux" || got.Get("X-Device-Model") != "Xiaomi%20Mi%20Router%204A%20Gigabit%20Edition" ||
		got.Get("X-Device-Name") != "%E5%AE%A2%E5%8E%85%20%E8%B7%AF%E7%94%B1%E5%99%A8" {
		t.Fatal(got)
	}
	// The subscription delivery renders by the agent: share links for the legacy one...
	c.Request(t.Context(), http.MethodGet, SubscribePath+"/location", Options{Delivery: true, LegacyLinks: true})
	if got.Get("User-Agent") != legacyAgent || got.Get("X-Device-Name") != "" {
		t.Fatal(got)
	}
	// ...and the clients' mihomo profile for the router's own, with the token in a header.
	c.Request(t.Context(), http.MethodGet, SubscribePath, Options{Delivery: true, Header: map[string]string{"token": "tok"}})
	if ua := got.Get("User-Agent"); !serverProduct.MatchString(ua) || !serverMihomo.MatchString(ua) || serverLibbox.MatchString(ua) || got.Get("token") != "tok" {
		t.Fatal(got)
	}
}
