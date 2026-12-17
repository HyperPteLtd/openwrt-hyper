// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/release"
)

// fakeUpdater stands in for package-update: body is its shell script.
func fakeUpdater(t *testing.T, body string) string {
	t.Helper()
	dir := t.TempDir()
	path, run := updaterPath, updaterRun
	t.Cleanup(func() { updaterPath, updaterRun = path, run })
	updaterPath, updaterRun = filepath.Join(dir, "package-update"), dir
	if err := os.WriteFile(updaterPath, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestUpdater(t *testing.T) {
	ctx := context.Background()
	fakeUpdater(t, `echo 'opkg noise' >&2; printf '{"installed":"1.0.0-1","candidate":"1.0.1-1","available":%s}\n' "$([ "$1" = check ] && echo true || echo false)"`)
	s := &app{}
	out, err := runUpdater(ctx, "check")
	s.notePlugin(out, err)
	if p := s.pluginStatus(); err != nil || p == nil || !p.Available || p.Candidate != "1.0.1-1" || p.Installed != "1.0.0-1" {
		t.Fatal(err, p)
	}
	// The installation runs in its own session, its output kept in files.
	dir := fakeUpdater(t, `[ "$(ps -o sid= -p $$ 2>/dev/null | tr -d ' ')" = "$$" ] || [ -z "$(command -v ps)" ] || exit 9; echo installing >&2; echo '{"installed":"1.0.1-1","candidate":"1.0.1-1","available":false}'`)
	if out, err = runUpdater(ctx, "apply"); err != nil {
		t.Fatal(err)
	}
	s.notePlugin(out, err)
	if p := s.pluginStatus(); p.Available || p.Installed != "1.0.1-1" {
		t.Fatal(p)
	}
	if log, _ := os.ReadFile(filepath.Join(dir, "plugin-update.log")); string(log) != "installing\n" {
		t.Fatalf("%q", log)
	}
	// A failure reads as the updater's own reason, and the package manager's words stay private.
	fakeUpdater(t, `echo 'opkg: secret detail' >&2; echo 'Refusing package downgrade' >&2; exit 1`)
	if _, err = runUpdater(ctx, "apply"); err == nil || err.Error() != "Refusing package downgrade" {
		t.Fatal(err)
	}
	fakeUpdater(t, `echo 'opkg: secret detail' >&2; exit 1`)
	if _, err = runUpdater(ctx, "check"); err == nil || err.Error() != "verified plugin update failed" {
		t.Fatal(err)
	}
	s.notePlugin(nil, err)
	if p := s.pluginStatus(); p.Error != "verified plugin update failed" || p.Installed != "1.0.1-1" {
		t.Fatal(p)
	}
}

// Installing the package restarts this service; the updater goes on. The new service reads the
// interrupted task from the updater's lock and output.
func TestInterruptedUpdate(t *testing.T) {
	dir := fakeUpdater(t, "exit 0")
	lock := updaterLock
	t.Cleanup(func() { updaterLock = lock })
	updaterLock = filepath.Join(dir, "lock")
	s := &app{jobs: map[string]job{}}
	interrupted := job{ID: "a", Stage: "interrupted", Action: "plugin_update", Error: "manager restarted before completion"}
	s.jobs["a"] = interrupted
	write := func(name, text string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// Still installing: the lock is held.
	write("lock", "")
	f, err := os.Open(updaterLock)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	write("plugin-update.out", "")
	write("plugin-update.log", "Installing luci-app-hyper\n")
	if x, _ := s.task("a"); x.(job).Stage != "running" {
		t.Fatal(x)
	}
	f.Close()
	// Done: the updater's answer is the task's.
	write("plugin-update.out", `{"installed":"1.2.1-1","candidate":"1.2.1-1","available":false}`+"\n")
	x, _ := s.task("a")
	if j := x.(job); j.Stage != "done" || j.Error != "" || !strings.Contains(string(j.Result), "1.2.1-1") {
		t.Fatal(j)
	}
	if p := s.pluginStatus(); p == nil || p.Installed != "1.2.1-1" || p.Available {
		t.Fatal(p)
	}
	// Failed: its reason, as the updater gives it.
	s.jobs["a"] = interrupted
	write("plugin-update.out", "")
	write("plugin-update.log", "opkg: detail\nPackage manager did not apply the requested version\n")
	if x, _ := s.task("a"); x.(job).Stage != "failed" || x.(job).Error != "Package manager did not apply the requested version" {
		t.Fatal(x)
	}
	// Nothing left to read, as after a reboot: still interrupted.
	s.jobs["a"] = interrupted
	os.Remove(filepath.Join(dir, "plugin-update.out"))
	os.Remove(filepath.Join(dir, "plugin-update.log"))
	if x, _ := s.task("a"); x.(job).Stage != "interrupted" || x.(job).Error != interrupted.Error {
		t.Fatal(x)
	}
}

// package-update reads this router's installer from the Release as five lines.
func TestReleasePackage(t *testing.T) {
	dir := t.TempDir()
	name := release.PackageName("1.2.1", "ipk", "aarch64_generic")
	if err := os.WriteFile(filepath.Join(dir, name), []byte("installer"), 0o644); err != nil {
		t.Fatal(err)
	}
	response := filepath.Join(dir, "latest.json")
	if _, err := release.FakeLatest(dir, response, "", ""); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(response)
	digest, _ := release.Digest(filepath.Join(dir, name))
	var out strings.Builder
	if err := releasePackage(strings.NewReader(string(data)), &out, "opkg", "aarch64_generic"); err != nil ||
		out.String() != "1.2.1\n1\n"+name+"\n9\n"+digest+"\n" {
		t.Fatalf("%v %q", err, out.String())
	}
	for _, args := range [][2]string{{"apk", "aarch64_generic"}, {"ipkg", "aarch64_generic"}, {"opkg", "riscv64_generic"}} {
		out.Reset()
		err := releasePackage(strings.NewReader(string(data)), &out, args[0], args[1])
		// apk's installer is in the Release too; the others are not.
		if (args[0] == "apk") != (err == nil) {
			t.Fatal(args, err)
		}
	}
}
