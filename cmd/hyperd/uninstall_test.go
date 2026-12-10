package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/router"
)

// A state file the manager cannot read keeps the network direct, so the package must still come
// off: removal asks for uninstall and waits for the network to be released.
func TestUninstallWithUnreadableState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "intent.json")
	if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &app{m: router.New(router.Disk{Path: path}, nil, router.DefaultTiming), sys: router.NewSystem(), stopJobs: func() {}}
	if _, err := s.handle(context.Background(), "uninstall", request{}); err != nil {
		t.Fatal(err)
	}
	if !s.closing {
		t.Fatal("the manager keeps taking work after uninstall")
	}
	if b, _ := os.ReadFile(path); string(b) != "{" {
		t.Fatalf("uninstall rewrote the unreadable state: %q", b)
	}
	for _, c := range []struct {
		st   router.Status
		want bool
	}{
		{router.Status{Phase: "state_unavailable"}, true},
		{router.Status{Phase: "direct"}, true},
		{router.Status{Phase: "direct", Intent: router.Intent{Enabled: true}}, false},
		{router.Status{Phase: "releasing"}, false},
		{router.Status{Phase: "initializing"}, false},
	} {
		if released(c.st) != c.want {
			t.Errorf("released(%q, enabled %v) = %v", c.st.Phase, c.st.Intent.Enabled, !c.want)
		}
	}
}
