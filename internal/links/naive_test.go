package links

import "testing"

func TestNaiveLinkOptions(t *testing.T) {
	const link = "naive+https://user:p%40ss@host.example?"
	p, reason := parse("naive+https", link+"extra-headers=X-Test%3A%20abc%0D%0AX-ID%3A42&insecure-concurrency=3&udp=0")
	if reason != "" || p.Value("password") != "p@ss" || p.Value("port") != 443 || p.Value("udp") != nil || p.Value("insecure-concurrency") != 3 {
		t.Fatal("link options lost", reason)
	}
	if headers, ok := p.Value("headers").(map[string]string); !ok || headers["X-Test"] != "abc" || headers["X-Id"] != "42" {
		t.Fatal("invalid headers")
	}
	for _, q := range []string{"extra-headers=Host:bad", "extra-headers=-connect-authority:bad", "extra-headers=X:one%0D%0Ax:two", "extra-headers=Name%20space:value", "insecure-concurrency=-1"} {
		if p, _ := parse("naive+https", link+q); p != nil {
			t.Error("accepted", q)
		}
	}
}
