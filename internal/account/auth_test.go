// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package account

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestDeviceAuth(t *testing.T) {
	var logins, challenges atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if r.Method == "POST" {
			json.NewDecoder(r.Body).Decode(&body)
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("unexpected session")
		}
		switch r.URL.Path {
		case "/v1/common/site/config":
			fmt.Fprint(w, `{"code":200,"msg":"","data":{}}`)
		case "/v1/auth/check":
			fmt.Fprintf(w, `{"code":200,"data":{"exist":%t}}`, r.URL.Query().Get("email") == "old@example.org")
		case "/v1/growth/api/v1/invitation-config":
			fmt.Fprint(w, `{"force_invite_required":true}`)
		case "/v1/growth/api/v1/auth/invite-code/validate":
			fmt.Fprintf(w, `{"valid":%t}`, r.URL.Query().Get("code") == "Invite")
		case "/v1/auth/challenge":
			challenges.Add(1)
			if body["purpose"] == "send_code" {
				fmt.Fprint(w, `{"code":200,"data":{"required":false}}`)
				return
			}
			if body["purpose"] != "login" {
				t.Error("unexpected challenge purpose")
			}
			fmt.Fprint(w, `{"code":200,"data":{"required":true,"algorithm":"sha256-lz","challenge":"ppanel-test-vector-1","difficulty":8}}`)
		case "/v1/common/send_code":
			if body["language"] != "en-US" || r.Header.Get("Accept-Language") != "en-US" || body["type"] != float64(2) || body["invite"] != nil || body["pow_nonce"] != nil {
				t.Error("incorrect email request")
			}
			fmt.Fprintf(w, `{"code":200,"data":{"status":%t,"code":"debug"}}`, body["email"] != "old@example.org")
		case "/v1/auth/login":
			if body["pow_nonce"] != "533" || body["pow_challenge"] != "ppanel-test-vector-1" || body["password"] != nil || body["code"] != "123456" || body["invite"] != "Invite" {
				t.Error("incorrect code login")
			}
			if logins.Add(1) == 1 {
				fmt.Fprint(w, `{"code":40030}`)
				return
			}
			fmt.Fprint(w, `{"code":200,"data":{"token":"Bearer device"}}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c := newClient(t, server.URL)
	for _, tc := range []struct{ email, invite, want string }{
		{"new@example.org", "", "invite_required"},
		{"new@example.org", "invalid", "invalid_invite"},
		{"new@example.org", " Invite ", ""},
		{"old@example.org", "", "send_code_failed"},
	} {
		r := c.SendCode(t.Context(), tc.email, tc.invite, "en-US")
		if r.Error != tc.want || r.OK != (tc.want == "") || r.Data != nil {
			t.Errorf("send code: %q, ok=%t", r.Error, r.OK)
		}
	}
	if r := c.Login(t.Context(), "new@example.org", "", "123456", "", " Invite "); !r.OK || c.Sessions.Load().JWT != "device" || logins.Load() != 2 || challenges.Load() != 4 {
		t.Error("device login or challenge retry failed", r.Error)
	}
}

func TestInvalidChallenge(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	d := 8
	ch := challenge{Algorithm: "sha256-lz", Value: "test", Difficulty: &d}
	if _, ok := ch.proof(ctx); ok {
		t.Fatal("cancelled")
	}
	ch.ExpiresAt = time.Now().Unix() - 1
	if _, ok := ch.proof(t.Context()); ok {
		t.Fatal("expired")
	}
	ch.ExpiresAt = 0
	ch.Algorithm = "unknown"
	if _, ok := ch.proof(t.Context()); ok {
		t.Fatal("unknown algorithm")
	}
}

func TestDeviceSubscriptions(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct{ list, token, reason string }{
		{`[]`, "", "no_subscription"},
		{`null`, "", "subscribe_list_failed"},
		{`[{"id":1,"status":1,"expire_time":0,"token":" "}]`, "", "subscription_token_missing"},
		{`[{"id":1,"status":1,"expire_time":123,"token":"expired"}]`, "", "no_subscription"},
		{`[{"id":1,"user_id":0,"expire_time":0,"token":"bad"}]`, "", "subscribe_list_failed"},
		{fmt.Sprintf(`[{"id":1,"expire_time":%d,"token":"bad"},{"id":2,"user_id":9,"expire_time":%d,"token":" seconds "}]`, now.Add(-time.Hour).UnixMilli(), now.Add(time.Hour).Unix()), "seconds", ""},
		{fmt.Sprintf(`[{"id":1,"user_id":9,"expire_time":"%d","token":"ms"}]`, now.Add(time.Hour).UnixMilli()), "ms", ""},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprintf(w, `{"code":200,"data":{"list":%s}}`, tc.list)
		}))
		c := newClient(t, server.URL)
		if err := c.Sessions.Save(&Session{JWT: "jwt"}); err != nil {
			t.Fatal(err)
		}
		r, token := c.RefreshSubscriptionToken(t.Context(), "")
		server.Close()
		if r.Error != tc.reason || token != tc.token || r.OK != (token != "") {
			t.Errorf("unexpected subscription result for %s: %s", tc.list, r.Error)
		}
	}
}
