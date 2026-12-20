// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package account

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"math/bits"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// SendCode checks invitation requirements for a new account only. Neither
// the invitation service nor the challenge endpoint needs the device JWT.
func (c *Client) SendCode(ctx context.Context, email, invite, language string) Result {
	check := c.Request(ctx, http.MethodGet, "/v1/auth/check", Options{NoAuth: true, Query: map[string]string{"email": email}})
	if check.Status != http.StatusNotFound {
		exists, err := flagResult(check, "exist")
		if err != nil {
			return *err
		}
		if !exists {
			const growth = "/v1/growth/api/v1/"
			r := c.Request(ctx, http.MethodGet, growth+"invitation-config", Options{NoAuth: true})
			required, err := flagResult(r, "force_invite_required")
			if err != nil {
				return *err
			}
			invite = strings.TrimSpace(invite)
			if invite == "" && required {
				return Result{Error: "invite_required"}
			}
			if invite != "" {
				if utf8.RuneCountInString(invite) > 32 || strings.ContainsFunc(invite, unicode.IsControl) {
					return Result{Error: "invalid_invite"}
				}
				r = c.Request(ctx, http.MethodGet, growth+"auth/invite-code/validate", Options{NoAuth: true, Query: map[string]string{"code": invite}})
				valid, err := flagResult(r, "valid")
				if err != nil {
					return *err
				}
				if !valid {
					return Result{Error: "invalid_invite"}
				}
			}
		}
	}
	language = acceptLanguage(language)
	res := c.authPost(ctx, "send_code", "/v1/common/send_code", map[string]any{
		"email": email, "type": EmailCodeTypeAuth, "language": language,
	})
	sent, err := flagResult(res, "status")
	if err != nil {
		return *err
	}
	if !sent {
		return Result{Error: "send_code_failed"}
	}
	return Result{OK: true, Status: res.Status}
}

// Missing or malformed flags must not be treated as a successful negative answer.
func flagResult(r Result, field string) (bool, *Result) {
	if !r.OK {
		r.Data = nil
		return false, &r
	}
	// Other response keys may have arbitrary types.
	var raw map[string]json.RawMessage
	if json.Unmarshal(r.Data, &raw) == nil {
		var flag bool
		if v := raw[field]; string(v) != "null" && json.Unmarshal(v, &flag) == nil {
			return flag, nil
		}
	}
	return false, &Result{Status: r.Status, Error: "invalid_json"}
}

// A proof is specific to one action. Repeat a submission only if the service
// explicitly refused its proof and supplied a new challenge.
func (c *Client) authPost(ctx context.Context, purpose, path string, body map[string]any) Result {
	var last Result
	for attempt := 0; attempt < 2; attempt++ {
		r := c.Request(ctx, http.MethodPost, "/v1/auth/challenge", Options{NoAuth: true, Body: map[string]string{"purpose": purpose}})
		var ch challenge
		if r.Status != http.StatusNotFound {
			if !r.OK {
				return r
			}
			if json.Unmarshal(r.Data, &ch) != nil || ch.Required == nil {
				return Result{Error: "verification_failed"}
			}
		}
		if ch.Required != nil && *ch.Required {
			nonce, ok := ch.proof(ctx)
			if !ok {
				return Result{Error: "verification_failed"}
			}
			body["pow_challenge"], body["pow_nonce"] = ch.Value, nonce
		} else if attempt != 0 {
			return last
		}
		language, _ := body["language"].(string)
		last = c.Request(ctx, http.MethodPost, path, Options{NoAuth: true, Body: body, Language: language})
		if last.Code == nil || *last.Code < 40030 || *last.Code > 40032 {
			break
		}
	}
	return last
}

type challenge struct {
	Required   *bool  `json:"required"`
	Value      string `json:"challenge"`
	Algorithm  string `json:"algorithm"`
	Difficulty *int   `json:"difficulty"`
	ExpiresAt  int64  `json:"expires_at"`
}

// PPanel's sha256-lz proof. Bound the router's work within the RPC deadline.
func (ch challenge) proof(ctx context.Context) (string, bool) {
	if ch.Algorithm != "sha256-lz" || ch.Value == "" || utf8.RuneCountInString(ch.Value) > 512 || ch.Difficulty == nil || *ch.Difficulty < 0 || *ch.Difficulty > 256 {
		return "", false
	}
	budget := 15 * time.Second
	if ch.ExpiresAt > 0 {
		budget = min(budget, time.Until(time.Unix(ch.ExpiresAt, 0))-time.Second)
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	prefix := make([]byte, 0, len(ch.Value)+1+20)
	prefix = append(append(prefix, ch.Value...), ':')
	for n := uint64(0); ; n++ {
		if n%4096 == 0 && ctx.Err() != nil {
			return "", false
		}
		sum := sha256.Sum256(strconv.AppendUint(prefix, n, 10))
		zeros := 0
		for _, b := range sum {
			zeros += bits.LeadingZeros8(b)
			if b != 0 {
				break
			}
		}
		if zeros >= *ch.Difficulty {
			return strconv.FormatUint(n, 10), true
		}
	}
}
