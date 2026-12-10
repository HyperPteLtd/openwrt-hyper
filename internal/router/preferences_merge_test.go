package router

import (
	"encoding/json"
	"slices"
	"testing"
)

// A page sends only what it changes; decoding it over a copy of the stored settings keeps the
// rest, and leaves the stored value as it was for the comparison that follows.
func TestChangesLieOverACopyOfTheStoredSettings(t *testing.T) {
	on, region, mainland := true, BypassMainland, true
	stored := Preferences{UpdateHours: 6, Enabled: true, DNS: true, FailOpen: &on, RegionBypass: &region, BypassCN: &mainland, DNSDomestic: []string{"223.5.5.5"}, DNSForeign: []string{"1.1.1.1"}, Networks: []string{"lan"}}
	next := stored.Clone()
	if e := json.Unmarshal([]byte(`{"enabled":false,"fail_open":false,"region_bypass":"off","bypass_cn":false,"dns_domestic":["119.29.29.29"],"dns_foreign":["8.8.8.8"],"networks":["lan","guest"]}`), &next); e != nil {
		t.Fatal(e)
	}
	if next.UpdateHours != 6 || !next.DNS || next.Enabled || *next.FailOpen || *next.RegionBypass != BypassOff || next.Networks[1] != "guest" {
		t.Fatalf("the change did not lie over the stored settings: %+v", next)
	}
	if !*stored.FailOpen || *stored.RegionBypass != BypassMainland || !*stored.BypassCN || !slices.Equal(stored.DNSDomestic, []string{"223.5.5.5"}) ||
		!slices.Equal(stored.DNSForeign, []string{"1.1.1.1"}) || len(stored.Networks) != 1 {
		t.Fatalf("decoding changed the stored settings: %+v", stored)
	}
}
