package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/HyperPteLtd/openwrt-hyper/internal/kernel"
)

// A busy kernel state is retried with the manager's lock let go between attempts; any other
// outcome ends the wait.
func TestWhenKernelFreeRetriesOnlyABusyState(t *testing.T) {
	calls := 0
	if e := whenKernelFree(context.Background(), func() error {
		if calls++; calls < 3 {
			return kernel.ErrBusy
		}
		return nil
	}); e != nil || calls != 3 {
		t.Fatalf("calls %d, %v", calls, e)
	}
	other := errors.New("kernel selection revision changed")
	calls = 0
	if e := whenKernelFree(context.Background(), func() error { calls++; return other }); e != other || calls != 1 {
		t.Fatalf("calls %d, %v", calls, e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if e := whenKernelFree(ctx, func() error { return kernel.ErrBusy }); !errors.Is(e, context.DeadlineExceeded) {
		t.Fatal(e)
	}
	if publicKernelError(kernel.ErrBusy.Error()+"\n") != kernel.ErrBusy {
		t.Fatal("the helper's busy state does not reach the retry")
	}
}
