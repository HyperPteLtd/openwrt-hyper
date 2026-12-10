package subscription

import "testing"

// A profile saved before mtproxy was refused can still hold its nodes; the core cannot run
// them, so reading the profile leaves them out and keeps the saved record as it was.
func TestSavedTelegramOnlyNodesAreLeftOut(t *testing.T) {
	saved := &Profile{Nodes: []Node{{ID: "node:a", Protocol: "trojan"}, {ID: "node:mt", Protocol: "mtproxy"}}}
	p, err := currentProfile(&record{Current: saved}, nil)
	if err != nil || len(p.Nodes) != 1 || p.Nodes[0].ID != "node:a" || len(saved.Nodes) != 2 {
		t.Fatal(p.Nodes, err)
	}
}
