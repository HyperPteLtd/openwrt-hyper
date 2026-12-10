package router

import "testing"

// The stage comes from the run's own stderr, around whatever else the commands it ran wrote, so
// a run that gave up waiting for the lock, or ran beside another, reports none of theirs.
func TestFailedStageReadsTheRunsOwnStderr(t *testing.T) {
	for stderr, want := range map[string]string{
		"Error: Could not process rule: No such file or directory\nhyper-stage firewall_apply\n": "firewall_apply",
		"hyper-stage fault_flow_offload\nhyper-stage fault_protection":                           "fault_protection",
		"":                                      "",
		"some hyper-stage x\n":                  "",
		"hyper-stage dns_shared_instance lan\n": "dns_shared_instance lan",
	} {
		if got := failedStage(stderr); got != want {
			t.Errorf("%q: %q", stderr, got)
		}
	}
}
