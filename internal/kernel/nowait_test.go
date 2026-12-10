package kernel

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// The manager's select runs under its own lock, so it must not queue behind a core check that
// holds the kernel lock for up to 45 seconds.
func TestNoWaitFindsTheLockBusy(t *testing.T) {
	root := t.TempDir()
	m, e := New(Options{Root: filepath.Join(root, "state"), Temp: filepath.Join(root, "tmp"), Target: "amd64", NoWait: true, Inspect: func(context.Context, Launch, string) error { return nil }})
	if e != nil {
		t.Fatal(e)
	}
	if e := m.setup(); e != nil {
		t.Fatal(e)
	}
	f, e := os.OpenFile(filepath.Join(m.Root, ".lock"), os.O_RDWR|os.O_CREATE, 0600)
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if e := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); e != nil {
		t.Fatal(e)
	}
	if e := m.Select("v1.0.0", false); !errors.Is(e, ErrBusy) {
		t.Fatalf("select with the lock held: %v", e)
	}
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	if e := m.Select("v1.0.0", false); e == nil || errors.Is(e, ErrBusy) {
		t.Fatalf("select with the lock free: %v", e)
	}
}
