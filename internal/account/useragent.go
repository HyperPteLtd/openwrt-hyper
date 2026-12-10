// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package account

import (
	"encoding/json"
	"net/url"
	"os"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"unicode/utf8"
)

// The headers the router sends HyperVPN's servers, in the style of the desktop clients
// (hyper-desktop user_agent.py, device_info.py and the API transport):
//
//	User-Agent: HyperVPN/<plugin> (OpenWrt; <OpenWrt release>; <architecture>) mihomo/<core>
//	Accept-Language: zh-CN or en-US
//	X-Device-Platform: Linux
//	X-Device-Name, X-Device-Model: the router's host name and board, percent-encoded
//
// The server reads the profile from the product and kernel tokens and the app version and
// platform from the first word of the parenthesis; every segment is visible ASCII without ; or
// parentheses, at most 32 characters, so the header stays under 200 bytes.
//
// The subscription delivery (SubscribePath) renders the profile the User-Agent selects: for this
// one (HyperVPN/ and mihomo/, no libbox/), the clients' mihomo profile, which the router reads as
// the desktop client does (Options.ClientAgent); for legacyAgent, the per-country share links it
// falls back to when a deployment has no such profile.

// appVersion is the plugin's, set when it is built (packaging/openwrt/build-runtime.sh).
var appVersion = "0.0.0"

const legacyAgent = "luci-app-hyper (OpenWrt)"

// What the router says itself in; tests stand in their own.
var (
	releaseFile   = "/etc/openwrt_release"
	modelFile     = "/tmp/sysinfo/model"
	hostnameFile  = "/proc/sys/kernel/hostname"
	coreStateFile = "/etc/hyper/mihomo-kernel/state.json"
)

const (
	maxSegment     = 32
	maxCoreVersion = 40
	maxDeviceChars = 64
)

var (
	unsafeSegment = regexp.MustCompile(`[^\x20-\x7e]|[;()]`)
	versionToken  = regexp.MustCompile(`^\d[0-9A-Za-z.+-]*`)
)

type identity struct {
	agent, name, model string
}

var (
	identityOnce sync.Once
	identityNow  identity
)

// self reads the router once a process: the helper that sends these runs for one request.
func self() identity {
	identityOnce.Do(func() {
		release := releaseFields()
		arch := release["DISTRIB_ARCH"]
		if arch == "" {
			arch = runtime.GOARCH
		}
		identityNow = identity{
			agent: buildUserAgent(appVersion, release["DISTRIB_RELEASE"], arch, coreVersion()),
			name:  deviceValue(readSmall(hostnameFile)),
			model: deviceValue(readSmall(modelFile)),
		}
	})
	return identityNow
}

// UserAgent is the User-Agent of the router's requests to HyperVPN's servers.
func UserAgent() string { return self().agent }

func buildUserAgent(app, release, arch, core string) string {
	return "HyperVPN/" + version(app, "0.0.0", maxSegment) +
		" (OpenWrt; " + segment(release) + "; " + segment(arch) + ") mihomo/" + version(core, "0", maxCoreVersion)
}

// segment is one field of the parenthesis: visible ASCII, no ; or parenthesis, runs of white
// space one space, at most 32 characters, unknown when nothing is left.
func segment(v string) string {
	v = strings.Join(strings.Fields(unsafeSegment.ReplaceAllString(v, " ")), " ")
	if len(v) > maxSegment {
		v = strings.TrimSpace(v[:maxSegment])
	}
	if v == "" {
		return "unknown"
	}
	return v
}

// version is a version that starts with a digit, without its v, cut to limit; def without one.
func version(v, def string, limit int) string {
	v = strings.TrimSpace(v)
	v = strings.TrimPrefix(strings.TrimPrefix(v, "v"), "V")
	m := versionToken.FindString(v)
	if m == "" {
		return def
	}
	if len(m) > limit {
		m = m[:limit]
	}
	return m
}

// coreVersion is the version of the core the router runs, or has chosen: its release tag
// without the release line (openweir-v1.0.1 is 1.0.1), 0 while it has none.
func coreVersion() string {
	var st struct {
		Active, Selected *struct {
			Tag string `json:"tag"`
		}
	}
	if json.Unmarshal([]byte(readSmall(coreStateFile)), &st) != nil {
		return "0"
	}
	tag := ""
	for _, p := range []*struct {
		Tag string `json:"tag"`
	}{st.Active, st.Selected} {
		if p != nil && p.Tag != "" {
			tag = p.Tag
			break
		}
	}
	if i := strings.LastIndex(tag, "-v"); i >= 0 {
		tag = tag[i+2:]
	}
	return version(tag, "0", maxCoreVersion)
}

// releaseFields reads /etc/openwrt_release: KEY='value' lines.
func releaseFields() map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(readSmall(releaseFile), "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
			out[k] = strings.Trim(strings.TrimSpace(v), `'"`)
		}
	}
	return out
}

// deviceValue is a name for X-Device-Name or X-Device-Model: control characters dropped, runs
// of white space one space, at most 64 characters, then percent-encoded in UTF-8 (the server
// decodes it with url.PathUnescape); empty leaves the header out.
func deviceValue(v string) string {
	v = strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\t' && r != '\n' || r == 0x7f {
			return -1
		}
		return r
	}, v)
	v = strings.Join(strings.Fields(v), " ")
	if utf8.RuneCountInString(v) > maxDeviceChars {
		v = string([]rune(v)[:maxDeviceChars])
	}
	if v == "" {
		return ""
	}
	return url.PathEscape(v)
}

func readSmall(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	b := make([]byte, 64<<10)
	n, _ := f.Read(b)
	return string(b[:n])
}

// acceptLanguage is the page's language when it says one the clients use, else Chinese.
func acceptLanguage(v string) string {
	if v == "en-US" || v == "zh-CN" {
		return v
	}
	return "zh-CN"
}
