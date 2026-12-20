// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.

package account

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HyperPteLtd/openwrt-hyper/internal/coreproxy"
	"github.com/HyperPteLtd/openwrt-hyper/internal/lazyre"
)

// EmailCodeTypeAuth is the verification code type for login (as in the Hyper app).
const EmailCodeTypeAuth = 2

// SubscribePath is the default on deployments predating site-config discovery.
const SubscribePath = "/api/subscribe"

var (
	errUnavailable = errors.New("api_unavailable")
	errTimeout     = errors.New("timeout")
)

// Paths the browser may reach through the `api` method: what the account pages read (the plans
// on sale among them, which a guest reads from the portal), signing a device out, the daily check-in, marking messages read and the
// nickname. Everything else, purchases and payments included (the website's), is refused.
var allowlist = []func() *regexp.Regexp{
	lazyre.New(`^/v1/common/site/config$`),
	lazyre.New(`^/v1/public/announcement/(list|read)$`),
	lazyre.New(`^/v1/public/(subscribe/list|portal/subscribe)$`),
	lazyre.New(`^/v1/public/user/(info|profile|subscribe|devices|device/kick_offline|affiliate/count|check_in)$`),
}

// AllowedPath reports whether the browser may call path through the router.
func AllowedPath(path string) bool {
	if strings.Contains(path, "..") || strings.ContainsAny(path, "?#") ||
		strings.ContainsFunc(path, func(r rune) bool { return r <= ' ' || r == 0x7f }) {
		return false
	}
	for _, re := range allowlist {
		if re().MatchString(path) {
			return true
		}
	}
	return false
}

var idempotencyKey = lazyre.New(`^[A-Za-z0-9._:-]{8,128}$`)

// ValidIdempotencyKey is the Idempotency-Key shape payment-v2 accepts.
func ValidIdempotencyKey(k string) bool { return idempotencyKey().MatchString(k) }

// Client calls Hyper service.
type Client struct {
	Sessions *Sessions
	Resolver *Resolver
	DeviceID func() string
	// HTTP builds the client for a proxy URL ("" = direct).
	HTTP func(proxy string) *http.Client
}

// Options of one request.
type Options struct {
	Language       string
	Query          map[string]string
	Body           any
	NoAuth         bool
	Raw            bool // return the body unparsed in Result.Body
	Proxy          string
	IdempotencyKey string
	Timeout        time.Duration
	// Header adds request headers (the subscription token of the profile delivery).
	Header map[string]string
	// Delivery sends only the subscription credential, never a device session.
	Delivery    bool
	LegacyLinks bool
}

// Result is one API reply: wrapped replies ({code,msg,data}) are unwrapped.
type Result struct {
	OK     bool            `json:"ok"`
	Status int             `json:"status"`
	Code   *int            `json:"code"`
	Msg    *string         `json:"msg"`
	Data   json.RawMessage `json:"data,omitempty"`
	Error  string          `json:"error,omitempty"`
	Body   []byte          `json:"-"`
}

func (c *Client) client(proxy string) *http.Client {
	if c.HTTP != nil {
		return c.HTTP(proxy)
	}
	return DefaultHTTP(proxy)
}

// ErrPlainOverProxy: only TLS authenticates the far end through the core's proxy.
var ErrPlainOverProxy = errors.New("plain http is not sent through the proxy")

// DefaultHTTP is a client without redirects, optionally through the core's loopback proxy.
// Through the proxy, each connection is trusted only once the core (root) accepted it
// (coreproxy), and only https is sent: plain http could be changed on the way.
func DefaultHTTP(proxy string) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	// Each caller makes its own client for one job (an API call, a sync, a health check):
	// reuse within it, but leave no idle connections behind for the default 90 s.
	tr.IdleConnTimeout = 5 * time.Second
	if proxy != "" {
		u, err := url.Parse(proxy)
		tr.Proxy = func(r *http.Request) (*url.URL, error) {
			if err != nil {
				return nil, err
			}
			if r.URL.Scheme != "https" {
				return nil, ErrPlainOverProxy
			}
			return u, nil
		}
		tr.DialContext = coreproxy.Dial
	}
	return &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func encodeQuery(q map[string]string) string {
	if len(q) == 0 {
		return ""
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	v := url.Values{}
	for _, k := range keys {
		v.Set(k, q[k])
	}
	return "?" + v.Encode()
}

// Request calls path on the current API origin.
func (c *Client) Request(ctx context.Context, method, path string, o Options) Result {
	timeout := o.Timeout
	if timeout <= 0 {
		timeout = 25 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, min(timeout, 60*time.Second))
	defer cancel()
	var body []byte
	if o.Body != nil {
		var err error
		if body, err = json.Marshal(o.Body); err != nil {
			return Result{Error: "invalid_body"}
		}
	}
	jwt := ""
	if !o.NoAuth && !o.Delivery {
		if s := c.Sessions.Load(); s != nil {
			jwt = bearerToken(s.JWT)
		}
	}
	key := ""
	if ValidIdempotencyKey(o.IdempotencyKey) {
		key = o.IdempotencyKey
	}
	replayable := method == http.MethodGet || method == http.MethodHead ||
		(method == http.MethodPost && strings.HasPrefix(path, "/v2/orders/") && key != "")
	full := path + encodeQuery(o.Query)
	res, err := c.Resolver.do(ctx, c.client(o.Proxy), func(base string) (*http.Request, error) {
		var rd io.Reader
		if body != nil {
			rd = bytes.NewReader(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, base+full, rd)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", "application/json")
		me := self()
		req.Header.Set("User-Agent", me.agent)
		if o.LegacyLinks {
			req.Header.Set("User-Agent", legacyAgent)
		}
		if !o.Delivery {
			if path == "/v1/auth/login" || path == "/v1/auth/register" {
				req.Header.Set("Login-Type", "device")
			}
			req.Header.Set("X-Device-Platform", "Linux")
			language := o.Language
			if language == "" {
				language = o.Query["language"]
			}
			req.Header.Set("Accept-Language", acceptLanguage(language))
			if me.name != "" {
				req.Header.Set("X-Device-Name", me.name)
			}
			if me.model != "" {
				req.Header.Set("X-Device-Model", me.model)
			}
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if jwt != "" {
			req.Header.Set("Authorization", "Bearer "+jwt)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		for k, v := range o.Header {
			req.Header.Set(k, v)
		}
		return req, nil
	}, replayable)
	if err != nil {
		e := errUnavailable.Error()
		if ctx.Err() != nil {
			e = errTimeout.Error()
		}
		return Result{Error: e}
	}
	raw, _ := io.ReadAll(res.Body)
	ok2xx := res.StatusCode >= 200 && res.StatusCode < 300
	if o.Raw {
		return Result{OK: ok2xx, Status: res.StatusCode, Body: raw}
	}
	r := Result{Status: res.StatusCode, OK: ok2xx, Data: bytes.TrimSpace(raw)}
	if len(r.Data) == 0 {
		r.Data = json.RawMessage("null")
		return r
	}
	if !json.Valid(raw) {
		return Result{Status: res.StatusCode, Error: "invalid_json"}
	}
	// Some errors and successes omit msg. Keep the exact data, including large IDs.
	var envelope struct {
		Code json.RawMessage `json:"code"`
		Msg  *string         `json:"msg"`
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(raw, &envelope) == nil && envelope.Code != nil {
		// Growth and verification can return an unwrapped string code.
		if envelope.Code[0] == '"' && envelope.Data == nil && envelope.Msg == nil {
			return r
		}
		if json.Unmarshal(envelope.Code, &r.Code) != nil || r.Code == nil {
			return Result{Status: res.StatusCode, Error: "invalid_json"}
		}
		r.OK = ok2xx && (*r.Code == 200 || *r.Code == 0)
		r.Msg, r.Data = envelope.Msg, envelope.Data
	}
	return r
}

func bearerToken(raw string) string {
	parts := strings.Fields(raw)
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		parts = parts[1:]
	}
	if len(parts) != 1 || strings.EqualFold(parts[0], "Bearer") || strings.ContainsFunc(parts[0], func(r rune) bool { return r < '!' || r > '~' }) {
		return ""
	}
	return parts[0]
}

func nonEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// Login keeps the router's existing device identifier across upgrades.
func (c *Client) Login(ctx context.Context, email, password, code, cfToken, invite string) Result {
	if c.DeviceID == nil {
		return Result{Error: "device_id_failed"}
	}
	id := strings.TrimSpace(c.DeviceID())
	if id == "" {
		return Result{Error: "device_id_failed"}
	}
	code = strings.TrimSpace(code)
	if (code == "") == (password == "") {
		return Result{Error: "missing credentials"}
	}
	body := map[string]any{"email": strings.TrimSpace(email), "identifier": id}
	if code != "" {
		body["code"] = code
		if invite = strings.TrimSpace(invite); invite != "" {
			body["invite"] = invite
		}
	} else {
		body["password"] = password
	}
	if cfToken != "" {
		body["cf_token"] = cfToken
	}
	res := c.authPost(ctx, "login", "/v1/auth/login", body)
	return c.store(res, email, "login_failed")
}

// Register creates an account and stores the session.
func (c *Client) Register(ctx context.Context, email, password, code, invite, cfToken string) Result {
	id := ""
	if c.DeviceID != nil {
		id = c.DeviceID()
	}
	res := c.Request(ctx, http.MethodPost, "/v1/auth/register", Options{NoAuth: true, Body: map[string]any{
		"email": email, "password": password, "code": nonEmpty(code), "invite": nonEmpty(invite),
		"cf_token": nonEmpty(cfToken), "identifier": id}})
	return c.store(res, email, "register_failed")
}

func (c *Client) store(res Result, email, fail string) Result {
	var data struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(res.Data, &data)
	data.Token = bearerToken(data.Token)
	if !res.OK || data.Token == "" {
		if res.Error == "" {
			res.Error = fail
		}
		res.OK = false
		return res
	}
	if err := c.Sessions.Save(&Session{JWT: data.Token, Email: email, LoginAt: time.Now().Unix()}); err != nil {
		return Result{Error: "session_write_failed"}
	}
	return Result{OK: true, Status: res.Status}
}

// RefreshSubscriptionToken picks the first usable subscription in server order and
// keeps its delivery token in the session. Only device sessions receive a token.
func (c *Client) RefreshSubscriptionToken(ctx context.Context, proxy string) (Result, string) {
	sess := c.Sessions.Load()
	if sess == nil {
		return Result{Error: "not_signed_in"}, ""
	}
	id := sess.Identity()
	res := c.Request(ctx, http.MethodGet, "/v1/public/user/subscribe", Options{Proxy: proxy})
	if !res.OK {
		if res.Error == "" {
			res.Error = "subscribe_list_failed"
		}
		return res, ""
	}
	var data struct {
		List []struct {
			ID         json.RawMessage `json:"id"`
			UserID     json.RawMessage `json:"user_id"`
			Token      string          `json:"token"`
			Status     *int            `json:"status"`
			ExpireTime json.RawMessage `json:"expire_time"`
		} `json:"list"`
	}
	if json.Unmarshal(res.Data, &data) != nil || data.List == nil {
		return Result{Status: res.Status, Error: "subscribe_list_failed"}, ""
	}
	now := time.Now().UnixMilli()
	missingToken, invalid := false, false
	pick := -1
	for i, item := range data.List {
		if item.Status != nil && *item.Status != 1 {
			continue
		}
		// Legacy deployments may omit user_id. Never use an invalid ID.
		if !positiveID(item.ID) || item.UserID != nil && !positiveID(item.UserID) {
			invalid = true
			continue
		}
		// Older servers only sent status. Current responses use 0 for lifetime.
		if len(item.ExpireTime) > 0 {
			expiry, err := strconv.ParseInt(strings.Trim(string(item.ExpireTime), `"`), 10, 64)
			if err != nil || expiry < 0 || expiry > 8640000000000000 {
				invalid = true
				continue
			}
			if expiry <= 10000000000 {
				expiry *= 1000
			}
			if expiry != 0 && expiry <= now {
				continue
			}
		} else if item.Status == nil {
			invalid = true
			continue
		}
		data.List[i].Token = strings.TrimSpace(item.Token)
		if data.List[i].Token == "" {
			missingToken = true
			continue
		}
		pick = i
		break
	}
	if pick < 0 {
		if missingToken {
			return Result{Status: res.Status, Error: "subscription_token_missing"}, ""
		}
		if invalid {
			return Result{Status: res.Status, Error: "subscribe_list_failed"}, ""
		}
		return Result{Status: res.Status, Error: "no_subscription"}, ""
	}
	p := data.List[pick]
	if err := c.Sessions.Update(id, func(s *Session) {
		s.SubToken, s.UserSubscribeID, s.ExpireTime = p.Token, p.ID, p.ExpireTime
	}); err != nil {
		return Result{Status: 409, Error: ErrSessionChanged.Error()}, ""
	}
	return Result{OK: true, Status: 200}, p.Token
}

func positiveID(raw json.RawMessage) bool {
	n, err := strconv.ParseInt(strings.Trim(string(raw), `"`), 10, 64)
	return err == nil && n > 0
}
