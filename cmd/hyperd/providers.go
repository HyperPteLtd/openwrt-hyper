package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/HyperPteLtd/openwrt-hyper/internal/mirror"
)

const providersURL = "https://raw.githubusercontent.com/hyper/assets/main/providers.json"

// The list says where a person's password goes: never through a GitHub proxy, which could rewrite it.
func providerCandidates() []mirror.Candidate {
	return mirror.Candidates(providersURL, nil)
}

const (
	maxProviderList = 64 << 10
	maxProviders    = 64
)

type provider struct {
	Name string `json:"name"`
	URL  string `json:"url"`
	Logo string `json:"logo,omitempty"`
}

var providerClient = func() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	return &http.Client{Transport: tr, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}()

func fetchProviders(ctx context.Context, client *http.Client, candidates []mirror.Candidate) ([]provider, error) {
	for _, c := range candidates {
		list, err := readProviders(ctx, client, c.URL)
		if err == nil {
			mirror.Remember(c.Prefix)
			return list, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	return nil, errors.New("provider list unavailable")
}

func readProviders(ctx context.Context, client *http.Client, address string) ([]provider, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, errors.New("provider list unavailable")
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxProviderList+1))
	if err != nil || len(body) > maxProviderList {
		return nil, errors.New("provider list unavailable")
	}
	return parseProviders(body)
}

func parseProviders(body []byte) ([]provider, error) {
	var doc struct {
		Providers []provider `json:"providers"`
	}
	if json.Unmarshal(body, &doc) != nil || len(doc.Providers) == 0 || len(doc.Providers) > maxProviders {
		return nil, errors.New("invalid provider list")
	}
	out := make([]provider, 0, len(doc.Providers))
	for _, p := range doc.Providers {
		name := strings.TrimSpace(p.Name)
		site, ok := httpsURL(p.URL, 256)
		if !ok || site.Path != "" && site.Path != "/" || site.RawQuery != "" || site.Fragment != "" || !printable(name, 64) {
			return nil, errors.New("invalid provider list")
		}
		entry := provider{Name: name, URL: "https://" + site.Host}
		if p.Logo != "" {
			if logo, ok := httpsURL(p.Logo, 512); ok {
				entry.Logo = logo.String()
			}
		}
		out = append(out, entry)
	}
	return out, nil
}

func httpsURL(raw string, limit int) (*url.URL, bool) {
	if len(raw) > limit {
		return nil, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Opaque != "" {
		return nil, false
	}
	return u, true
}

func printable(s string, limit int) bool {
	if s == "" || utf8.RuneCountInString(s) > limit {
		return false
	}
	for _, r := range s {
		if !unicode.IsPrint(r) {
			return false
		}
	}
	return true
}
