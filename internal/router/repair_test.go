package router

import (
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func TestManualRepairSpendsItsOwnAllowance(t *testing.T) {
	var calls []string
	verifyErr := errors.New("network verify failed at managed_lan_probe")
	verified, repairOut, repairErr := error(nil), "repaired\n", error(nil)
	var ready error
	var logged []string
	a := &routingAudit{
		helper: func(_ context.Context, verb string) ([]byte, error) {
			calls = append(calls, verb)
			if verb == "verify" {
				return nil, verified
			}
			return []byte(repairOut), repairErr
		},
		ready: func(context.Context) error { return ready },
		limit: &repairLimit{},
		log:   func(m string) { logged = append(logged, m) },
	}
	broken := error(errors.New("network verify failed at firewall_apply"))
	presses := &repairLimit{}
	ctx := context.Background()

	// Rules in place: nothing to put back, and the stored fault clears.
	a.err.Store(&broken)
	if repaired, e := a.repair(ctx, presses); repaired || e != nil || a.err.Load() != nil || !slices.Equal(calls, []string{"verify"}) {
		t.Fatal(repaired, e, calls)
	}
	// No repair without a core that answers.
	verified, ready, calls = verifyErr, errors.New("local core control unavailable"), nil
	if _, e := a.repair(ctx, presses); e != ready || !slices.Equal(calls, []string{"verify"}) {
		t.Fatal(e, calls)
	}
	// The audit's own allowance has run out: a press still repairs, and leaves it as it is.
	ready, calls = nil, nil
	for range 10 {
		a.limit.note(time.Now())
	}
	a.err.Store(&broken)
	if repaired, e := a.repair(ctx, presses); !repaired || e != nil || a.err.Load() != nil || !slices.Equal(calls, []string{"verify", "repair"}) || !slices.Equal(logged, []string{"firewall_rules_restored"}) {
		t.Fatal(repaired, e, calls, logged)
	}
	if len(a.limit.done) != 10 {
		t.Fatal("a press spent the audit's allowance")
	}
	// A failed repair keeps the fault; one that changed nothing reports so.
	repairErr = errors.New("network repair failed at managed_lan_probe")
	a.err.Store(&broken)
	if _, e := a.repair(ctx, presses); e != repairErr || a.err.Load() == nil {
		t.Fatal(e)
	}
	repairOut, repairErr = "", nil
	if repaired, e := a.repair(ctx, presses); repaired || e != nil || len(logged) != 1 {
		t.Fatal(repaired, e, logged)
	}
	// Three presses a minute.
	calls = nil
	if _, e := a.repair(ctx, presses); e == nil || e.Error() != "too many repairs in a minute" || slices.Contains(calls, "repair") {
		t.Fatal(e, calls)
	}
	if !presses.under(time.Now().Add(time.Minute), 3, time.Minute) {
		t.Fatal("the press limit never expires")
	}
}

func TestRepairRulesNeedsARunningCore(t *testing.T) {
	s := NewSystem()
	if _, e := s.RepairRules(context.Background()); e == nil || e.Error() != "core is not running" {
		t.Fatal(e)
	}
	if s.AuditError() != nil {
		t.Fatal("no audit, no fault")
	}
	broken := error(errors.New("network verify failed at firewall_apply"))
	s.audit = &routingAudit{}
	s.audit.err.Store(&broken)
	if s.AuditError() != broken {
		t.Fatal(s.AuditError())
	}
}

func TestRepairsOffered(t *testing.T) {
	fault := errors.New("network verify failed at firewall_apply")
	on := initial()
	on.Enabled = true
	off, direct := on, on
	off.Enabled = false
	direct.Mode = "direct"
	for _, tt := range []struct {
		intent  Intent
		phase   string
		problem string
		audit   error
		want    []string
	}{
		{on, "running", "", nil, nil},
		{on, "running", "", fault, []string{"rules", "restart"}},
		{on, "fail_open", "local health: network verify failed at firewall_apply", nil, []string{"restart"}},
		{on, "protected", "network apply failed at firewall_apply", nil, []string{"restart"}},
		{on, "release_failed", "network release failed", nil, []string{"restart"}},
		{on, "fail_open", "", nil, nil},
		{on, "releasing", "local health: x", nil, nil},
		{on, "starting", "", nil, nil},
		{on, "starting", "", fault, []string{"restart"}},
		{off, "fail_open", "core exited during startup", nil, nil},
		{off, "running", "", fault, nil},
		{direct, "direct", "", nil, nil},
		{on, "state_unavailable", "unsupported state schema", nil, nil},
	} {
		got := Repairs(Status{Intent: tt.intent, Phase: tt.phase, Problem: tt.problem}, tt.audit)
		if !slices.Equal(got, tt.want) {
			t.Errorf("%s %q enabled=%v mode=%s audit=%v: %v, want %v", tt.phase, tt.problem, tt.intent.Enabled, tt.intent.Mode, tt.audit, got, tt.want)
		}
	}
}

func TestRestartKeepsTheIntentAndWaitsForTheStart(t *testing.T) {
	var starts atomic.Int32
	var failure atomic.Pointer[error]
	f := fakeService{start: func(context.Context, Intent) error {
		starts.Add(1)
		if e := failure.Load(); e != nil {
			return *e
		}
		return nil
	}}
	m, end := runningTest(t, f, time.Second)
	defer end()
	eventually(t, func() bool { return m.Status().Phase == "running" })
	rev := m.Status().Intent.Revision
	ctx := context.Background()
	if e := m.Restart(ctx); e != nil || starts.Load() != 2 {
		t.Fatal(e, starts.Load())
	}
	if st := m.Status(); st.Phase != "running" || st.Intent.Revision != rev || st.Applied != rev {
		t.Fatal(st.Phase, st.Intent.Revision, st.Applied, rev)
	}
	// A start that fails reports why, as the status does.
	apply := error(errors.New("network apply failed at firewall_apply"))
	failure.Store(&apply)
	if e := m.Restart(ctx); e == nil || e.Error() != apply.Error() || m.Status().Phase != "fail_open" {
		t.Fatal(e, m.Status().Phase)
	}
	// From a failure it starts at once instead of after the retry delay.
	failure.Store(nil)
	began := time.Now()
	if e := m.Restart(ctx); e != nil || time.Since(began) > 800*time.Millisecond || m.Status().Intent.Revision != rev {
		t.Fatal(e, time.Since(began))
	}
	// Nothing to restart once the proxy is off.
	if _, e := m.Change(nil, func(i *Intent) error { i.Enabled = false; return nil }); e != nil {
		t.Fatal(e)
	}
	eventually(t, func() bool { return m.Status().Phase == "direct" })
	if e := m.Restart(ctx); e == nil || e.Error() != "core is not running" {
		t.Fatal(e)
	}
}
