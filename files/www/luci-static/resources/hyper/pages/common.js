// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// What the Hyper pages share: small controls and forms, the router's subscription helper, the
// Hyper account API through the router, the account's node sync, and how plans, amounts and dates
// read.
import { datetime, diagnosticMessage, tlsMessage } from '../dom.js';
import { t, locale } from '../i18n.js';
import { alpha3 } from '../places.js';

// The account's subscription on the router: the one source the plugin routes by.
export const HYPER = 'hyper';

// The first sync runs in the background after login. Follow it even if
// the source already existed when this page opened.
export function watchFirstSync(ui) {
	const state = (sources) => {
		const s = sources.find((s) => s.source === HYPER);
		return JSON.stringify([s?.ready, s?.revoked, s?.login_required, s?.last_failure]);
	};
	const before = state(ui.sources);
	ui.poll(async () => {
		const list = await read(ui, 'list');
		if (Array.isArray(list) && state(list) !== before && !ui.signal.aborted) await ui.refresh();
	}, 3000);
}

export const ids = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
export const actions = (u, ...children) => u.h('div', { class: 'ow-actions' }, ...children);
export const muted = (u, text) => u.h('span', { class: 'ow-muted' }, text);
export const field = (u, title, control, hint) =>
	u.h('label', { class: 'ow-field' }, u.h('span', {}, title), control, hint && u.h('small', {}, hint));
export const input = (u, attrs = {}) => u.h('input', attrs);
export const choice = (u, pairs, value, label) => {
	const select = u.h('select', { 'aria-label': label }, ...pairs.map(([v, name]) => u.h('option', { value: v }, name)));
	select.value = value;
	return select;
};
export const date = (s) => (s && Number.isFinite(Date.parse(s)) ? datetime(s).slice(0, 16) : '—');
// A form's controls, then its buttons at the foot: the submit, and before it another one when given.
export function form(u, controls, submitLabel, handler, { secondary = null, cancel = null } = {}) {
	const body = u.h('form', { class: 'ow-stack' }, ...controls);
	const submit = u.button(
		submitLabel,
		(event) => {
			event.preventDefault();
			return body.reportValidity() && handler();
		},
		'ow-primary',
	);
	submit.type = 'submit';
	body.append(u.foot(secondary, cancel, submit));
	body.addEventListener('submit', (event) => {
		event.preventDefault();
		if (!submit.disabled) submit.click();
	});
	return body;
}

// read and write run the router's subscription helper: a read answers at once, a write is a task.
export async function read(u, action, args = {}) {
	const result = await u.rpc('subscription_read', { action, args });
	if (result?.ok === false) throw new Error(result.error);
	return result?.data ?? result;
}
export const write = (u, action, args = {}) => u.run('subscription_write', { action, args });

// --- The Hyper account ------------------------------------------------------------------------

// The account's sign-in state: { signed_in, email }.
export const account = (u) => read(u, 'account');

// api calls the Hyper service through the router (allowlisted paths; the router adds the
// session, which the page never sees). It returns { ok, status, code, msg, data, error }.
export function api(u, method, path, { query = {}, body, idempotencyKey } = {}) {
	return write(u, 'api', {
		api_method: method,
		path,
		api_query: { language: locale, ...query },
		...(body !== undefined ? { body } : {}),
		...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
	});
}
// A read of the service that reports its failure in the reply instead of throwing.
export const get = (u, path, query) => api(u, 'GET', path, query ? { query } : {}).catch((e) => ({ ok: false, error: e.message }));
// The account API's own codes (internal/account), which reach the page in a reply's error.
const accountErrors = {
	not_signed_in: t('尚未登录 Hyper 账户'),
	api_unavailable: t('暂时无法连接 Hyper 服务，请检查网络后重试'),
	timeout: t('请求超时，请稍后重试'),
	invalid_json: t('Hyper 服务返回的内容无法读取，请稍后重试'),
	invite_required: t('注册新账户需要邀请码'),
	invalid_invite: t('邀请码无效'),
	verification_failed: t('设备验证未完成，请重试'),
	send_code_failed: t('验证码发送失败'),
	login_failed: t('登录失败，请检查验证码'),
	register_failed: t('注册失败'),
	session_write_failed: t('无法保存登录状态，请检查路由器存储空间'),
	no_subscription: t('账户还没有可用的套餐'),
	subscribe_list_failed: t('无法读取账户套餐'),
	session_changed: t('登录账户已变更，请刷新页面'),
};
export const apiError = (r, fallback = t('请求失败')) =>
	r?.msg || accountErrors[r?.error] || (r?.error ? diagnosticMessage(r.error) : '') || fallback;

// --- Syncing the account's nodes and rules -----------------------------------------------------

const notices = {
	mihomo_protocol_unsupported: t('当前内核无法使用该协议，请切换到支持它的版本'),
	mihomo_capability_unknown: t('选择内核后可确认此节点是否可用'),
	mihomo_unsupported_rule: t('这条规则无法转换为内核规则'),
	mihomo_unsupported_rule_set: t('该规则集无法被内核直接使用'),
	mihomo_router_field_ignored: t('路由器使用自身的监听、安全及网络设置，已忽略对应选项'),
	node_missing_credential: t('节点缺少认证信息，已跳过'),
	unsupported_node: t('节点或协议选项无法使用，已跳过'),
	invalid_credential: t('节点的认证信息无效，已跳过'),
	nonstandard_snell_credential: t('Snell 节点缺少标准 psk 认证字段，已跳过'),
	provider_required: t('引用了尚未载入的节点提供方'),
	dialer_proxy_unavailable: t('该节点经由的前置代理不存在或已跳过，此节点也已跳过'),
	dialer_proxy_cycle: t('该节点的前置代理链会绕回自身，已跳过'),
	rule_provider_custom_geo: t('使用了自定义地理数据库，这条地理规则无法还原'),
	rule_provider_reference_unavailable: t('规则引用的规则集未载入，相关规则无法使用'),
	unsupported_group: t('策略组无法使用，已跳过'),
	source_mismatch: t('来源与当前订阅不一致'),
	rejection_removed: t('会移除原有的拦截规则'),
	routing_disappeared: t('新版本没有分流规则和策略组'),
	active_target_missing: t('正在使用的节点或策略组在新版本中不存在'),
	local_fallback_removes_rejection: t('切换到本地分流会移除原拦截规则'),
	superseded: t('已有更新的请求接手了这次同步，请查看最新任务的结果'),
	// Share links the router reads (internal/links): each only leaves its node out.
	link_unsupported_proxy: t('该节点的协议暂不支持，已跳过'),
	link_unsupported_option: t('该节点有无法使用的选项，已跳过'),
	link_invalid_proxy: t('该节点的链接不完整，已跳过'),
	link_ignored_option: t('该节点的部分选项由路由器决定，已忽略'),
	link_unsupported_rule: t('这条规则无法使用，已跳过'),
	link_unsupported_rule_set: t('这个规则集无法使用，已跳过'),
	link_unsupported_provider: t('这个节点来源无法使用，已跳过'),
	link_local_provider: t('这个节点来源指向本地文件，已跳过'),
	link_unsupported_group: t('这个策略组无法使用，已跳过'),
	link_unknown_reference: t('引用了不存在的节点或策略组，已跳过'),
	link_cyclic_reference: t('策略组之间互相引用，已跳过'),
	link_empty_group: t('策略组没有可用节点，已跳过'),
	link_renamed: t('有重名的节点，已自动改名'),
	link_template_unavailable: t('默认分流规则暂时不可用'),
	link_confirmation_required: t('这部分内容需要确认后才能使用'),
};
// An update a scheduled sync read but did not apply (the source's pending_update), and what reads
// it again to review it.
export const pendingUpdates = {
	confirmation_required: { text: t('自动同步发现变更待确认，确认前节点和规则保持不变'), action: t('查看并确认') },
	update_blocked: { text: t('自动同步取到的新版本无法使用，已保留上次的节点'), action: t('查看原因') },
};
const noticeText = (n) => [n.at, n.resource, notices[n.code] || diagnosticMessage(n.code)].filter(Boolean).join(' · ');

// review lists what a sync would change: nodes added and removed, groups affected, notices.
export function review(u, result) {
	const changes = result?.changes || {};
	const lines = [
		[t('新增节点'), changes.added?.map((x) => x.name)],
		[t('移除节点'), changes.removed?.map((x) => x.name)],
		[t('受影响的策略组'), changes.affected_groups?.map((id) => u.name(id) || id)],
		[t('引用已失效'), changes.missing_active_targets?.map((id) => u.name(id) || id)],
	];
	return u.h(
		'div',
		{ class: 'ow-stack' },
		...lines
			.filter((x) => x[1]?.length)
			.map(([key, values]) => u.h('details', {}, u.h('summary', {}, key + ' · ' + values.length), u.h('p', {}, values.join(t('、'))))),
		...(result?.notices || []).slice(0, 50).map((n) => u.h('p', { class: 'ow-muted' }, noticeText(n))),
	);
}

// syncHyper reads the account's nodes and rules now. The outcome goes to feedback when given;
// an update that needs confirmation is shown for review first. True once it applied.
export async function syncHyper(u, feedback, confirmation) {
	const previous = (u.sources || []).some((s) => s.source === HYPER && s.ready);
	const tell = (text, tone) => {
		if (!feedback) return;
		feedback.hidden = false;
		feedback.replaceChildren(text);
		if (tone) feedback.dataset.tone = tone;
		else delete feedback.dataset.tone;
	};
	tell(t('正在同步线路…'));
	try {
		const r = await write(u, 'refresh', { source: HYPER, ...(confirmation ? { confirm: confirmation } : {}) });
		if (u.signal.aborted) return false;
		if (r?.decision === 'confirmation_required') {
			tell(t('等待确认更改'));
			const ok = await u.confirm(t('确认线路变更'), t('这次同步有些内容无法按原样使用。应用前请核对以下变化。'), t('应用此版本'),
				() => syncHyper(u, feedback, r.confirmation_id), { tone: 'primary', detail: review(u, r), size: '' });
			if (!ok) tell(previous ? t('已保留现有线路') : t('已取消本次同步'));
			return ok;
		}
		if (r?.decision !== 'ready') {
			const message = previous ? t('新版本无法使用，已保留上次的线路') : t('同步到的线路无法使用');
			if (feedback) tell(u.h('details', {}, u.h('summary', {}, message), review(u, r)), 'error');
			else u.dialog(message, review(u, r));
			return false;
		}
		const extra = r.notices?.length ? t(' · {n} 条提醒', { n: r.notices.length }) : '';
		if (feedback) tell(u.h('details', {}, u.h('summary', {}, t('同步完成 · {n} 条线路', { n: r.node_count }) + extra), review(u, r)));
		return true;
	} catch (err) {
		const description = tlsMessage(err?.tls) || diagnosticMessage(err?.message ?? String(err));
		tell(t('同步失败 · {reason}', { reason: description }) + (previous ? t(' · 已保留上次的线路') : ''), 'error');
		const failure = description !== err.message ? new Error(description) : err;
		if (feedback) failure.shown = feedback;
		throw failure;
	}
}

// --- Plans, amounts and dates as the Hyper apps show them ---------------------------------------

// The service's names can be a string, JSON text, or an object by language.
export function localizedText(value, fallback = '') {
	if (typeof value === 'string') {
		const text = value.trim();
		if (!text.startsWith('{')) return text || fallback;
		try {
			value = JSON.parse(text);
		} catch (_) {
			return fallback;
		}
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
	const entries = Object.entries(value);
	const chinese = ['zh-CN', 'zh_Hans', 'zh-Hans', 'zh', 'cn'], english = ['en-US', 'en'];
	for (const key of locale === 'en-US' ? [...english, ...chinese] : [...chinese, ...english]) {
		const text = entries.find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1];
		if (typeof text === 'string' && text.trim()) return text.trim();
	}
	const any = entries.find(([, v]) => typeof v === 'string' && v.trim());
	return any ? any[1].trim() : fallback;
}

// Hyper timestamps are milliseconds in newer builds and seconds in older ones.
export function toDate(ts) {
	const n = Number(ts);
	if (!n || n <= 0 || !Number.isFinite(n)) return null;
	return new Date(n > 1e10 ? n : n * 1000);
}
const p2 = (x) => String(x).padStart(2, '0');
export function formatDate(ts) {
	const d = toDate(ts);
	return d ? d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) : '--';
}
export function formatTime(ts) {
	const d = toDate(ts);
	return d ? formatDate(d.getTime()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) : '--';
}
// The membership's end: null or the zero time is unlimited.
export function expiry(value) {
	const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
	if (value === null || n === 0 || n === -62135596800000 || n === -62135596800) return { unlimited: true };
	if (!Number.isFinite(n) || n < 0) return { unknown: true };
	return { at: n > 1e10 ? n : n * 1000 };
}
// Whole days left of a membership, 0 once it ended; null when it does not end or is unknown.
export function daysLeft(value, now = Date.now()) {
	const e = expiry(value);
	return e.at ? Math.max(0, Math.ceil((e.at - now) / 86400000)) : null;
}
export function expiryText(value, status = 1, now = Date.now()) {
	const e = expiry(value);
	if (e.unlimited) return t('长期有效');
	if (e.unknown) return t('到期时间未知');
	if (e.at <= now) return t('{date} 已到期', { date: formatDate(e.at) });
	return status === 1 ? t('剩余 {n} 天', { n: Math.ceil((e.at - now) / 86400000) }) : t('{date} 到期', { date: formatDate(e.at) });
}
const nonnegative = (v) => {
	const n = Number(v);
	return v != null && Number.isFinite(n) && n >= 0 ? n : null;
};
// A subscription's counters: bytes used and allowed, devices allowed.
export function membershipCounters(s) {
	const upload = nonnegative(s?.upload),
		download = nonnegative(s?.download);
	const devices = nonnegative(s?.subscribe?.device_limit);
	return {
		used: upload !== null && download !== null ? upload + download : null,
		total: nonnegative(s?.traffic),
		devices: devices !== null && Number.isInteger(devices) ? devices : null,
	};
}
// The account's membership: the active subscription first, then the newest.
export function activeMembership(list) {
	const items = Array.isArray(list) ? list : [];
	return items.find((s) => (s.status == null || s.status === 1) && daysLeft(s.expire_time) !== 0) || items[0] || null;
}

export const DEFAULT_CURRENCY = { unit: 'CNY', symbol: '¥' };
const record = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// Backend currency codes are uppercase letters and digits, at most 16 characters.
export function resolveCurrency(value, fallback = DEFAULT_CURRENCY) {
	const source = record(value);
	const rawUnit = typeof source.currency_unit === 'string' ? source.currency_unit.trim().toUpperCase() : '';
	const unit = /^[A-Z0-9]{1,16}$/.test(rawUnit) ? rawUnit : fallback.unit;
	const rawSymbol = typeof source.currency_symbol === 'string' ? source.currency_symbol.trim() : '';
	const symbol = rawSymbol && rawSymbol.length <= 16 ? rawSymbol : unit === fallback.unit ? fallback.symbol : unit;
	return { unit, symbol };
}
export const siteCurrency = (config) => resolveCurrency(record(config).currency);
// Account amounts are in hundredths, shown with the service's symbol as the apps do: ¥24.80.
export function money(amount, currency = DEFAULT_CURRENCY, scale = 100) {
	if (amount == null || !Number.isFinite(Number(amount))) return '--';
	const value = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(amount) / (scale || 100));
	return currency.symbol + value;
}
// Plans are bought and renewed on the website, which the service's site config names: a bare
// host or an https address.
const HYPER_SITE = 'https://www.hypervpn.app';
export function siteURL(site) {
	const host = site?.ok ? String(site.data?.site?.host || '').trim() : '';
	const m = /^(?:https:\/\/)?([a-z0-9.-]+\.[a-z]{2,})\/?$/i.exec(host);
	return m ? 'https://' + m[1].toLowerCase() : HYPER_SITE;
}
// The site's photo of a line's country (its config's custom_data.imgs, by alpha-3 code), as the
// clients show a line; empty without one.
export function linePhoto(siteConfig, code) {
	let custom = siteConfig?.site?.custom_data;
	try {
		if (typeof custom === 'string') custom = JSON.parse(custom);
	} catch (_) {
		return '';
	}
	const url = custom?.imgs?.[alpha3(code) || ''];
	return typeof url === 'string' && /^https:\/\/[^\s"'()]+$/.test(url) ? url : '';
}
// An email shown on screen: its first two letters, then the domain, as the apps show it.
export function maskEmail(email) {
	const [name, domain] = String(email || '').split('@');
	if (!domain) return email || '';
	return name.slice(0, 2) + '***@' + domain;
}
