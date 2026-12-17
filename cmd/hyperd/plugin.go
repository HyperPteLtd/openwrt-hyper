// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/HyperPteLtd/openwrt-hyper/internal/release"
	"github.com/HyperPteLtd/openwrt-hyper/internal/router"
)

// The plugin's own updates: /usr/libexec/hyper/package-update checks the official release
// and installs the package for this router. hyperd checks once a day (hyper.main.auto_check)
// and, with hyper.main.auto_update, installs what it finds, as 0.x did.

// updaterPath, updaterRun (where an installation's output goes) and updaterLock (held while
// it installs) are the router's; tests replace them.
var updaterPath, updaterRun, updaterLock = "/usr/libexec/hyper/package-update", router.RunDir, "/var/lock/hyper-package-update"

// pluginState is what the router last learned of a newer plugin version, for the overview.
type pluginState struct {
	Installed string `json:"installed,omitempty"`
	Candidate string `json:"candidate,omitempty"`
	Available bool   `json:"available"`
	CheckedAt int64  `json:"checked_at,omitempty"` // ms
	Error     string `json:"error,omitempty"`
}

// releasePackage picks this router's installer from the latest Release for package-update:
// its version, package revision, file name, size and SHA-256, a line each.
func releasePackage(in io.Reader, out io.Writer, manager, arch string) error {
	format := map[string]string{"opkg": "ipk", "apk": "apk"}[manager]
	data, e := io.ReadAll(io.LimitReader(in, 4<<20))
	if e != nil || format == "" {
		return errors.New("invalid official package release")
	}
	p, e := release.SelectPackage(data, format, arch)
	if e != nil {
		return e
	}
	_, e = fmt.Fprintf(out, "%s\n1\n%s\n%d\n%s\n", p.Version, p.Name, p.Size, p.Digest)
	return e
}

// updaterFailure is the updater's last line when it is one of its fixed reasons.
func updaterFailure(stderr []byte) error {
	lines := strings.Split(strings.TrimSpace(string(stderr)), "\n")
	if last := strings.TrimSpace(lines[len(lines)-1]); updaterReasons[last] {
		return errors.New(last)
	}
	return errors.New("verified plugin update failed")
}

// runUpdater checks, or installs ("apply"). The installation replaces this daemon, whose
// service the package restarts: it runs in its own session with its output in files, so
// neither the restart nor this process ending can cut the package manager short.
func runUpdater(ctx context.Context, action string) (json.RawMessage, error) {
	if action == "check" {
		out, e := exec.CommandContext(ctx, updaterPath, "check").Output()
		if e != nil {
			var exit *exec.ExitError
			if errors.As(e, &exit) {
				return nil, updaterFailure(exit.Stderr)
			}
			return nil, errors.New("verified plugin update failed")
		}
		if !json.Valid(out) {
			return nil, errors.New("verified plugin update failed")
		}
		return out, nil
	}
	files := map[string]*os.File{}
	for _, name := range []string{"plugin-update.out", "plugin-update.log"} {
		f, e := os.OpenFile(filepath.Join(updaterRun, name), os.O_CREATE|os.O_TRUNC|os.O_RDWR, 0600)
		if e != nil {
			return nil, e
		}
		defer f.Close()
		files[name] = f
	}
	cmd := exec.Command(updaterPath, "apply")
	cmd.Stdout, cmd.Stderr = files["plugin-update.out"], files["plugin-update.log"]
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if e := cmd.Start(); e != nil {
		return nil, e
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case e := <-done:
		out, _ := os.ReadFile(files["plugin-update.out"].Name())
		if e != nil {
			stderr, _ := os.ReadFile(files["plugin-update.log"].Name())
			return nil, updaterFailure(stderr)
		}
		if !json.Valid(out) {
			return nil, errors.New("verified plugin update failed")
		}
		return out, nil
	}
}

// finishedUpdate reads an installation this service's restart interrupted: installing the
// package restarts it, while package-update, in its own session, goes on. The updater holds
// its lock until it ends, and its output then says how it went. With neither, as after a
// reboot, the task stays interrupted.
func (s *app) finishedUpdate(j job) job {
	if updaterBusy() {
		j.Stage, j.Error = "running", ""
		return j
	}
	out, _ := os.ReadFile(filepath.Join(updaterRun, "plugin-update.out"))
	stderr, _ := os.ReadFile(filepath.Join(updaterRun, "plugin-update.log"))
	var e error
	switch {
	case json.Valid(out):
		j.Stage, j.Error, j.Result = "done", "", out
	case len(bytes.TrimSpace(stderr)) > 0:
		e = updaterFailure(stderr)
		j.Stage, j.Error, out = "failed", e.Error(), nil
	default:
		return j
	}
	s.notePlugin(out, e)
	// The journal keeps it interrupted: after another restart these files tell again.
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.jobs[j.ID].Stage == "interrupted" {
		s.jobs[j.ID] = j
	}
	return j
}

func updaterBusy() bool {
	f, e := os.Open(updaterLock)
	if e != nil {
		return false
	}
	defer f.Close()
	if e := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return errors.Is(e, syscall.EWOULDBLOCK)
	}
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	return false
}

// pluginJob runs the page's check or installation, or the daily one (plugin_auto: check, and
// install with auto, as the switches were when it started).
func (s *app) pluginJob(method string, install bool) (any, error) {
	return s.runJob("plugin", method, func(ctx context.Context) (json.RawMessage, error) {
		action := "check"
		if method == "plugin_update" {
			action = "apply"
		}
		out, e := runUpdater(ctx, action)
		s.notePlugin(out, e)
		if e == nil && method == "plugin_auto" && install && s.pluginAvailable() {
			out, e = runUpdater(ctx, "apply")
			s.notePlugin(out, e)
		}
		return out, e
	})
}

func (s *app) notePlugin(out json.RawMessage, e error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.plugin.CheckedAt, s.plugin.Error = time.Now().UnixMilli(), ""
	if e != nil {
		s.plugin.Error = e.Error()
		return
	}
	var r struct {
		Installed string `json:"installed"`
		Candidate string `json:"candidate"`
		Available bool   `json:"available"`
	}
	if json.Unmarshal(out, &r) == nil && r.Installed != "" {
		s.plugin.Installed, s.plugin.Candidate, s.plugin.Available = r.Installed, r.Candidate, r.Available
	}
}

func (s *app) pluginAvailable() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.plugin.Available
}

// pluginStatus is the last check, for status; nothing before the first.
func (s *app) pluginStatus() *pluginState {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.plugin.CheckedAt == 0 {
		return nil
	}
	p := s.plugin
	return &p
}

// keepPluginCurrent checks daily, the first time a while after start so routers that boot
// together do not ask GitHub at once.
func (s *app) keepPluginCurrent(ctx context.Context) {
	wait := 10*time.Minute + rand.N(50*time.Minute)
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = 24 * time.Hour
		p, err := router.ReadPreferences(ctx)
		if err != nil || !*p.AutoCheck && !*p.AutoUpdate {
			continue
		}
		if _, err := s.pluginJob("plugin_auto", *p.AutoUpdate); err != nil {
			// Busy with the page's own check or installation: try again in an hour.
			wait = time.Hour
		}
	}
}
