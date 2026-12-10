package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/router"
)

func TestRuleTestAndRepairRefuseWhatCannotRun(t *testing.T) {
	s := &app{m: router.New(router.Disk{Path: filepath.Join(t.TempDir(), "intent.json")}, nil, router.DefaultTiming), sys: router.NewSystem()}
	ctx := context.Background()
	for _, tt := range []struct {
		method string
		r      request
		want   string
	}{
		{"rule_test", request{Query: "a b"}, "invalid_set_query"},
		{"rule_test", request{Query: "music.163.com"}, "no authorized primary source"},
		{"repair", request{Action: "rules"}, "core is not running"},
		{"repair", request{Action: "restart"}, "core is not running"},
		{"repair", request{Action: "firewall"}, "unknown operation"},
	} {
		if _, err := s.handle(ctx, tt.method, tt.r); err == nil || err.Error() != tt.want {
			t.Errorf("%s %+v: %v, want %s", tt.method, tt.r, err, tt.want)
		}
	}
	v, err := s.handle(ctx, "status", request{})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(v)
	var st map[string]any
	if json.Unmarshal(b, &st) != nil || st["repair"] != nil {
		t.Fatal("a stopped router offers no repair", string(b))
	}
	var r request
	if json.Unmarshal([]byte(`{"query":"music.163.com","action":"rules"}`), &r) != nil || r.Query != "music.163.com" || r.Action != "rules" {
		t.Fatal(r)
	}
}
