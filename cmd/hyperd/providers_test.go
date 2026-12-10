package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/mirror"
)

type providerTransport func(*http.Request) (*http.Response, error)

func (f providerTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func answer(status int, body string) (*http.Response, error) {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

const providerList = `{"providers":[{"name":"示例服务商","url":"https://provider.example","logo":"https://provider.example/api/v1/app/logos/site/logo"}]}`

func providerState(t *testing.T) {
	t.Helper()
	old := mirror.StateFile
	mirror.StateFile = filepath.Join(t.TempDir(), "download-mirror")
	t.Cleanup(func() { mirror.StateFile = old })
}

func TestProviderCandidatesSkipGitHubProxies(t *testing.T) {
	providerState(t)
	candidates := providerCandidates()
	if len(candidates) != 1+len(mirror.RawCDNs) || candidates[0].URL != providersURL {
		t.Fatal(candidates)
	}
	for _, c := range candidates {
		if c.Prefix != "" && !slices.Contains(mirror.RawCDNs, c.Prefix) || slices.Contains(mirror.Defaults, c.Prefix) {
			t.Fatal("candidate through a GitHub proxy:", c)
		}
	}
}

func TestProvidersSkipAnErrorPage(t *testing.T) {
	providerState(t)
	candidates := providerCandidates()
	var asked []string
	client := &http.Client{Transport: providerTransport(func(r *http.Request) (*http.Response, error) {
		asked = append(asked, r.URL.String())
		if len(asked) == 1 {
			return answer(200, "<html>blocked</html>")
		}
		return answer(200, providerList)
	})}
	list, err := fetchProviders(context.Background(), client, candidates)
	if err != nil || len(list) != 1 || list[0].Name != "示例服务商" || list[0].URL != "https://provider.example" || list[0].Logo == "" {
		t.Fatal(list, err)
	}
	if len(asked) != 2 || asked[1] != candidates[1].URL {
		t.Fatal(asked)
	}
	if b, _ := os.ReadFile(mirror.StateFile); strings.TrimSpace(string(b)) != candidates[1].Prefix {
		t.Fatalf("remembered %q, want %q", b, candidates[1].Prefix)
	}
}

func TestProvidersFailWhenEveryAddressDoes(t *testing.T) {
	providerState(t)
	candidates := providerCandidates()
	answers := 0
	client := &http.Client{Transport: providerTransport(func(r *http.Request) (*http.Response, error) {
		answers++
		switch answers % 3 {
		case 0:
			return nil, errors.New("connection refused")
		case 1:
			return answer(404, "")
		}
		return answer(200, `{"providers":[]}`)
	})}
	if _, err := fetchProviders(context.Background(), client, candidates); err == nil || err.Error() != "provider list unavailable" {
		t.Fatal(err)
	}
	if answers != len(candidates) {
		t.Fatal("tried", answers, "of", len(candidates))
	}
	if _, err := os.Stat(mirror.StateFile); !os.IsNotExist(err) {
		t.Fatal("a failed list was remembered", err)
	}
}

func TestParseProviders(t *testing.T) {
	for _, body := range []string{
		`{"providers":[{"name":"A","url":"http://a.example"}]}`,
		`{"providers":[{"name":"A","url":"https://a.example/path"}]}`,
		`{"providers":[{"name":"A","url":"https://user@a.example"}]}`,
		`{"providers":[{"name":"","url":"https://a.example"}]}`,
		`{"providers":[{"name":"A\u0007","url":"https://a.example"}]}`,
		`{"providers":[{"name":"` + strings.Repeat("长", 65) + `","url":"https://a.example"}]}`,
		`{"providers":[` + strings.TrimSuffix(strings.Repeat(`{"name":"A","url":"https://a.example"},`, maxProviders+1), ",") + `]}`,
		`[]`,
	} {
		if _, err := parseProviders([]byte(body)); err == nil {
			t.Error("accepted", body)
		}
	}
	list, err := parseProviders([]byte(`{"providers":[{"name":" A ","url":"https://a.example/","logo":"http://a.example/logo"}]}`))
	if err != nil || list[0] != (provider{Name: "A", URL: "https://a.example"}) {
		t.Fatal(list, err)
	}
}

func TestProviderListSizeIsCapped(t *testing.T) {
	providerState(t)
	client := &http.Client{Transport: providerTransport(func(*http.Request) (*http.Response, error) {
		return answer(200, `{"providers":[{"name":"A","url":"https://a.example"}],"pad":"`+strings.Repeat("x", maxProviderList)+`"}`)
	})}
	if _, err := readProviders(context.Background(), client, providersURL); err == nil {
		t.Fatal("an oversized list was read")
	}
}
