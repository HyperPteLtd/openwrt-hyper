package kernelcli

import (
	"strings"
	"testing"
)

// A check that logs a lot still ends with the line saying it failed, and the error before it.
func TestCappedKeepsTheEndOfLongOutput(t *testing.T) {
	var out capped
	out.Write([]byte("Mihomo Meta v1.19.0 linux arm64 with go1.25\nlevel=warning msg=\"proxy 1: deprecated option\"\n"))
	for range 400 {
		out.Write([]byte("level=warning msg=\"a long line the core logs while it loads\"\n"))
	}
	out.Write([]byte("level=error msg=\"proxy 3: missing server\"\nconfiguration file test failed\n"))
	s := out.String()
	if !out.overflow || !strings.HasPrefix(s, "Mihomo Meta") || !strings.Contains(s, "proxy 3: missing server") || !strings.HasSuffix(s, "test failed\n") || len(s) > 2*4096 {
		t.Fatal(out.overflow, len(s))
	}
	// The failing entry is read where the check ended, not from a warning at the start.
	if end := out.end(); !strings.Contains(end, "proxy 3") || strings.Contains(end, "proxy 1") {
		t.Fatal(end)
	}
}
