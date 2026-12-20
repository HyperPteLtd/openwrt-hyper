// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// The Hyper account as the macOS client shows it: the sidebar's foot (membership, 偏好设置 and the
// account with its menu), signing in by email code, the invite, the settings dialog with its five
// tabs, and the notice that the membership ended. The session stays on the router; the page never
// sees it.
import { h, fill, icon, glyph, logo, segment, diagnosticMessage } from '../dom.js';
import { t, lang, locale } from '../i18n.js';
import { avatar as face } from '../avatar.js';
import {
	write, get, api, apiError, activeMembership, localizedText, daysLeft, formatTime, maskEmail, siteURL, siteCurrency, input, field,
} from './common.js';

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const image = (name) => new URL('../img/' + name, import.meta.url).href;

// --- The account's state, kept by the shell across pages ----------------------------------------

// The sign-in state comes with every page (subscription_read account); the profile, membership,
// site and unread messages are read from the service once signed in, again after five minutes or
// when reload() asks, and changed() redraws the sidebar.
export function accountState({ rpc, run, changed }) {
	const u = { rpc, run };
	const state = {
		signedIn: false,
		email: '',
		profile: null,
		loading: null,
		at: 0,
		signIn(v) {
			const before = state.signedIn + '|' + state.email;
			state.signedIn = !!v?.signed_in;
			state.email = v?.email || '';
			if (!state.signedIn) {
				state.profile = null;
				state.at = 0;
			} else if (before !== state.signedIn + '|' + state.email || Date.now() - state.at > 300000) state.load();
		},
		// The profile as read last, or a promise of it while the first read runs.
		ready: () => Promise.resolve(state.profile || state.loading || state.load()),
		reload: () => state.load(true),
		load(force = false) {
			if (!state.signedIn) return Promise.resolve(null);
			if (state.loading && !force) return state.loading;
			state.at = Date.now();
			const job = Promise.all([
				get(u, '/v1/public/user/info'),
				get(u, '/v1/public/user/subscribe'),
				get(u, '/v1/common/site/config'),
				get(u, '/v1/public/announcement/list', { page: 1, size: 50 }),
			]).then(([info, subs, site, notices]) => {
				if (job !== state.loading) return state.profile;
				const list = subs?.ok ? subs.data?.list || [] : [];
				const announcements = notices?.ok ? notices.data?.announcements || notices.data?.list || [] : [];
				state.profile = {
					user: info?.ok ? info.data || {} : {},
					userError: info?.ok ? '' : apiError(info),
					membership: activeMembership(list),
					memberships: list,
					membershipRead: !!subs?.ok,
					site: site?.ok ? site.data || {} : {},
					website: siteURL(site),
					currency: siteCurrency(site?.ok ? site.data : null),
					notices: announcements,
					unread: announcements.filter((n) => n.read === false || n.is_read === false).length,
				};
				changed?.();
				return state.profile;
			});
			state.loading = job;
			job.finally(() => {
				if (state.loading === job) state.loading = null;
			});
			return job;
		},
	};
	return state;
}

// The account's name as the sidebar shows it: the nickname, else the email's name.
export function displayName(state) {
	const user = state.profile?.user || {};
	return user.nickname || (state.email || '').split('@')[0] || t('Hyper 用户');
}
// The account's picture, else its own face, as every Hyper app draws it (avatar.js).
export const avatar = (state, size = 32) => face({ user: state.profile?.user, email: state.email }, size);

// What a membership reads as in the sidebar's card and the plans page: its plan and days left.
export function membershipLine(m) {
	if (!m) return '';
	const name = localizedText(m.subscribe?.name, t('会员'));
	const left = daysLeft(m.expire_time);
	if (membershipEnded(m)) return t('{plan} · 已到期', { plan: name });
	return left == null ? t('{plan} · 长期有效', { plan: name }) : t('{plan} · 剩余 {n} 天', { plan: name, n: left });
}
// Whether the account's membership ended: its status, or its end has passed.
export function membershipEnded(m) {
	if (!m) return false;
	const left = daysLeft(m.expire_time);
	return (m.status != null && m.status !== 1) || left === 0;
}

// --- The sidebar's foot ------------------------------------------------------------------------

export function sidebarFoot(ui) {
	const state = ui.account;
	const parts = [];
	if (state.signedIn) {
		const m = state.profile?.membership;
		const ended = membershipEnded(m);
		const card = h('button', { type: 'button', class: 'hv-vip' + (ended ? ' hv-vip-ended' : ''), 'data-focus-key': 'vip' },
			h('strong', {}, m && !ended ? 'HYPER VIP' : t('开通会员')),
			h('small', {}, m ? membershipLine(m) : state.profile ? t('购买套餐后即可连接') : t('正在读取会员…')));
		card.addEventListener('click', () => ui.go('plans'));
		parts.push(card);
	}
	const prefs = h('button', { type: 'button', class: 'hv-nav-item' }, glyph('preferences', 20), h('span', {}, t('偏好设置')));
	prefs.addEventListener('click', () => ui.openSettings('prefs'));
	parts.push(prefs, h('hr', { class: 'hv-side-rule' }));
	if (!state.signedIn) {
		const login = h('button', { type: 'button', class: 'hv-account' },
			h('span', { class: 'hv-avatar hv-avatar-empty', 'aria-hidden': 'true' }, icon('user', 18, 1.8)),
			h('span', { class: 'hv-account-text' }, h('strong', {}, t('登录或注册')), h('small', {}, t('未登录'))));
		login.addEventListener('click', () => ui.signIn());
		parts.push(login);
		return parts;
	}
	const name = displayName(state);
	const trigger = h('button', { type: 'button', class: 'hv-account', 'aria-label': t('账户菜单') },
		avatar(state), h('span', { class: 'hv-account-text' }, h('strong', {}, name), h('small', {}, maskEmail(state.email))));
	parts.push(ui.menu(t('账户'), () => [
		[menuLabel('preferences', t('偏好设置')), () => ui.openSettings('prefs')],
		[menuLabel('devices', t('设备管理')), () => ui.openSettings('devices')],
		'-',
		[menuLabel('help', t('帮助与支持')), () => ui.openSettings('help')],
		[menuLabel('info', t('关于 Hyper')), () => ui.openSettings('about')],
		'-',
		[menuLabel('logout', t('退出登录')), () => signOut(ui), { danger: true }],
	], { trigger }));
	return parts;
}
const menuLabel = (name, text) => h('span', { class: 'hv-menu-item' }, glyph(name, 18), text);

// Signing out on the router stops the proxy: the LAN goes direct.
export function signOut(ui) {
	return ui.confirm(t('退出登录'), t('在这台路由器上退出 Hyper 账户？代理会停止，局域网恢复直连。'), t('退出登录'), async () => {
		await write(ui, 'logout');
		if (ui.status.intent?.enabled) await ui.write((saved) => ui.run('stop', { revision: saved.revision })).catch(() => null);
		ui.memory.signIn = null;
		ui.account.signIn({ signed_in: false });
		await ui.refresh();
	});
}

// --- Signing in ---------------------------------------------------------------------------------

// 登录 Hyper VPN: the email and an optional invite code, then the code the email brings. Without
// an account the service registers one.
export function signInDialog(ui) {
	const current = ui.account.signedIn && ui.account.email;
	const memory = (ui.memory.signIn ||= { email: current || '', invite: '', step: 'email', cooldownUntil: 0 });
	const body = h('div', { class: 'hv-signin' });
	const d = ui.dialog(t('登录 Hyper VPN'), body, { description: t('使用邮箱登录或注册'), size: 'hero' });
	d.prepend(h('div', { class: 'hv-hero-photo', 'aria-hidden': 'true' }, h('img', { src: image('welcome.jpg'), alt: '' })));
	const line = ui.feedback(body, 'login');
	const email = input(ui, { type: 'email', required: true, autocomplete: 'email', placeholder: t('输入邮箱地址'), value: memory.email });
	if (current) {
		email.value = current;
		email.readOnly = true;
	}
	const invite = input(ui, { type: 'text', autocomplete: 'off', placeholder: t('输入邀请码'), value: memory.invite, maxlength: 32 });
	const code = input(ui, { type: 'text', required: true, inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: t('邮件里的验证码'), pattern: '[0-9]{4,8}', maxlength: 8 });
	const fail = (text) => {
		const e = new Error(text);
		throw e;
	};
	const sendCode = async () => {
		const address = email.value.trim();
		if (!emailPattern.test(address)) fail(t('请输入正确的邮箱地址'));
		memory.email = address;
		memory.invite = invite.value.trim();
		const r = await write(ui, 'send_code', { email: address, invite: memory.invite, api_query: { language: locale } });
		if (!r?.result) fail(apiError(r, t('验证码发送失败')));
		memory.step = 'code';
		memory.cooldownUntil = Date.now() + 60000;
		draw();
	};
	const signInNow = async () => {
		const value = code.value.trim();
		if (!/^\d{4,8}$/.test(value)) fail(t('请输入邮件里的验证码'));
		const r = await write(ui, 'login', { email: memory.email, code: value, ...(memory.invite ? { invite: memory.invite } : {}) });
		if (!r?.result) fail(apiError(r, t('登录失败')));
		ui.memory.signIn = null;
		ui.memory.justSignedIn = true;
		d.close();
		ui.toast(t('登录成功'), t('正在同步线路和规则'));
		await ui.refresh();
		ui.account.reload();
	};
	const submit = (label, handler) => {
		const b = ui.button(label, (event) => {
			event.preventDefault();
			return form.reportValidity() && handler();
		}, 'ow-primary hv-pill');
		b.type = 'submit';
		return b;
	};
	const form = h('form', { class: 'hv-signin-form', novalidate: true });
	form.addEventListener('submit', (event) => {
		event.preventDefault();
		form.querySelector('button[type="submit"]:not([aria-disabled="true"])')?.click();
	});
	function draw() {
		if (memory.step === 'email') {
			fill(form, field(ui, t('邮箱'), email), !current && field(ui, t('邀请码（按注册要求填写）'), invite), submit(t('下一步'), sendCode));
			return;
		}
		const resend = ui.button(t('重新发送验证码'), sendCode, 'ow-link');
		const tick = () => {
			if (!resend.isConnected && memory.step !== 'code') return;
			const left = Math.ceil((memory.cooldownUntil - Date.now()) / 1000);
			resend.disabled = left > 0;
			resend.textContent = left > 0 ? t('{n} 秒后可重新发送', { n: left }) : t('重新发送验证码');
			if (left > 0 && d.open) setTimeout(tick, 1000);
		};
		const change = ui.button(t('更换邮箱'), () => {
			memory.step = 'email';
			draw();
		}, 'ow-link');
		fill(form,
			h('p', { class: 'hv-signin-sent' }, t('验证码已发送到 {email}', { email: memory.email })),
			field(ui, t('验证码'), code),
			submit(t('登录'), signInNow),
			h('div', { class: 'hv-signin-links' }, !current && change, resend),
		);
		tick();
		code.focus();
	}
	draw();
	body.append(form, line, h('p', { class: 'hv-signin-note' }, t('登录凭证只保存在这台路由器上，不会留在浏览器里。')));
	return d;
}

// --- Inviting friends ---------------------------------------------------------------------------

// The invite link, as the apps make it: the site's address with invite=.
export function inviteLink(website, code) {
	if (!code) return '';
	try {
		const url = new URL(website || 'https://Hypervpn.com');
		url.searchParams.set('invite', code);
		return url.href;
	} catch (_) {
		return '';
	}
}
export function inviteDialog(ui) {
	const body = h('div', { class: 'hv-invite' });
	const d = ui.dialog(t('邀请好友，一起享受更多会员时长'), body, { size: 'hero' });
	d.prepend(h('div', { class: 'hv-hero-photo', 'aria-hidden': 'true' }, h('img', { src: image('invite.jpg'), alt: '' })));
	const line = ui.feedback(body);
	const box = h('div', { class: 'hv-invite-code', 'aria-busy': 'true' }, h('small', {}, t('你的邀请码')), h('strong', {}, '…'));
	const copyLink = ui.button(t('复制链接'), () => copy(link, t('邀请链接已复制')), 'ow-primary hv-pill');
	copyLink.disabled = true;
	let link = '';
	body.append(box, line, copyLink);
	const copy = async (text, done) => {
		try {
			await navigator.clipboard.writeText(text);
			ui.toast(done);
		} catch (_) {
			throw new Error(t('无法访问剪贴板，请手动复制'));
		}
	};
	Promise.all([ui.account.ready(), get(ui, '/v1/public/user/affiliate/count')]).then(([profile, counts]) => {
		if (!d.open) return;
		const code = profile?.user?.refer_code || '';
		link = inviteLink(profile?.website, code);
		box.removeAttribute('aria-busy');
		if (!code) {
			fill(box, h('small', {}, t('你的邀请码')), h('p', { class: 'ow-muted' }, profile?.userError || t('账户还没有邀请码')));
			return;
		}
		const copyCode = ui.button('', () => copy(code, t('邀请码已复制')), 'hv-icon-button');
		copyCode.append(glyph('copy', 18));
		copyCode.setAttribute('aria-label', t('复制邀请码'));
		const c = counts?.ok ? counts.data || {} : {};
		fill(box,
			h('small', {}, t('你的邀请码')),
			h('div', { class: 'hv-invite-row' }, h('strong', { class: 'hv-invite-value' }, code), copyCode),
			h('hr'),
			h('span', { class: 'hv-invite-link' }, link.replace(/^https?:\/\//, '')),
			c.registers != null ? h('small', { class: 'hv-invite-count' }, t('已邀请 {n} 位好友', { n: c.registers })) : null,
		);
		copyLink.disabled = !link;
	}).catch((e) => d.open && line.append(diagnosticMessage(e.message)));
	return d;
}

// --- The membership ended ---------------------------------------------------------------------

// Shown once a session in this browser when the account's membership ended.
export function expiredNotice(ui) {
	const m = ui.account.profile?.membership;
	if (!ui.account.signedIn || !m || !membershipEnded(m)) return;
	const key = 'hyper.expired.' + (ui.account.email || '');
	try {
		if (sessionStorage.getItem(key)) return;
		sessionStorage.setItem(key, '1');
	} catch (_) {}
	if (document.querySelector('.ow dialog[open]')) return;
	const body = h('div', { class: 'hv-notice' },
		h('span', { class: 'hv-notice-art', 'aria-hidden': 'true' }, glyph('plans', 56)),
		h('p', {}, t('会员已到期，VPN 服务已暂停。'), h('br'), t('续费后即可恢复全部会员权益。')));
	const d = ui.dialog(t('会员已到期'), body, { size: 'notice' });
	body.append(ui.foot(ui.button(t('稍后再说'), () => d.close()), ui.button(t('立即续费'), () => {
		d.close();
		ui.go('plans');
	}, 'ow-primary')));
}

// --- Settings: 个人资料, 偏好设置, 设备管理, 帮助与支持, 关于 Hyper ----------------------------------

const tabs = [
	['profile', t('个人资料')],
	['prefs', t('偏好设置')],
	['devices', t('设备管理')],
	['help', t('帮助与支持')],
	['about', t('关于 Hyper')],
];
export function settingsDialog(ui, initial = 'profile') {
	const body = h('div', { class: 'hv-settings' });
	const d = ui.dialog(t('设置'), body, { size: 'account-settings' });
	const bar = h('div', { class: 'hv-tabs', role: 'tablist', 'aria-label': t('设置') });
	const panel = h('div', { class: 'hv-tab-panel', role: 'tabpanel' });
	let shown = '';
	const show = (id) => {
		shown = id;
		for (const b of bar.children) {
			const on = b.dataset.tab === id;
			b.setAttribute('aria-selected', String(on));
			b.tabIndex = on ? 0 : -1;
			if (on) requestAnimationFrame(() => b.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
		}
		panel.scrollTop = 0;
		fill(panel, h('div', { class: 'ow-page-loading' }, h('span', { class: 'ow-spinner', 'aria-hidden': 'true' })));
		const draw = { profile: profileTab, prefs: prefsTab, devices: devicesTab, help: helpTab, about: aboutTab }[id];
		Promise.resolve(draw(ui, d)).then((content) => {
			if (shown === id && d.open) fill(panel, content);
		}).catch((e) => {
			if (shown === id && d.open) fill(panel, h('p', { class: 'ow-muted', 'data-tone': 'error' }, diagnosticMessage(e.message)));
		});
	};
	for (const [id, name] of tabs) {
		const b = h('button', { type: 'button', role: 'tab', 'data-tab': id }, name);
		b.addEventListener('click', () => show(id));
		b.addEventListener('keydown', (e) => {
			const i = tabs.findIndex(([x]) => x === id);
			const to = { ArrowRight: i + 1, ArrowLeft: i - 1 }[e.key];
			if (to == null) return;
			e.preventDefault();
			const next = bar.children[(to + tabs.length) % tabs.length];
			next.focus();
			next.click();
		});
		bar.append(b);
	}
	body.append(bar, panel);
	show(tabs.some(([x]) => x === initial) ? initial : 'profile');
	return d;
}
const tabHead = (title, note) => h('div', { class: 'hv-tab-head' }, h('h3', {}, title), note && h('p', {}, note));
const needsAccount = (ui, d, title, note) =>
	h('div', { class: 'hv-tab-empty' }, tabHead(title, note), ui.button(t('登录或注册'), () => {
		d.close();
		ui.signIn();
	}, 'ow-primary hv-pill'));

// A picture the profile takes, as the clients send one: the middle square as a JPEG data URL, at
// most 256 pixels a side and small enough for one router RPC (uhttpd takes 64 KiB a request);
// '' when the browser cannot read it.
async function avatarData(file) {
	const bitmap = await createImageBitmap(file).catch(() => null);
	if (!bitmap) return '';
	const side = Math.min(bitmap.width, bitmap.height);
	for (const [most, quality] of [[256, 0.85], [256, 0.7], [192, 0.7], [160, 0.6]]) {
		const n = Math.min(most, side);
		const canvas = h('canvas', { width: n, height: n });
		const g = canvas.getContext('2d');
		g.fillStyle = '#ffffff'; // JPEG has no transparency
		g.fillRect(0, 0, n, n);
		g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, n, n);
		const url = canvas.toDataURL('image/jpeg', quality);
		if (url.startsWith('data:image/jpeg') && url.length <= 48 * 1024) return url;
	}
	return '';
}

// 个人资料, as the clients lay it out: the picture and 更换头像, the nickname, the email.
async function profileTab(ui, d) {
	if (!ui.account.signedIn) return needsAccount(ui, d, t('个人资料'), t('登录后可以查看和修改个人资料。'));
	const profile = await ui.account.ready();
	const user = profile?.user || {};
	const name = displayName(ui.account);
	const picture = h('div', { class: 'hv-profile-picture' }, avatar(ui.account, 100));
	const chooser = h('input', { type: 'file', accept: 'image/jpeg,image/png', hidden: true, 'aria-hidden': 'true', tabindex: -1 });
	const change = ui.button(t('更换头像'), () => chooser.click(), 'ow-link hv-profile-change');
	const pictureLine = ui.feedback(change);
	chooser.addEventListener('change', async () => {
		const file = chooser.files?.[0];
		chooser.value = '';
		if (!file) return;
		change.disabled = true;
		try {
			const data = await avatarData(file);
			if (!data) throw new Error(t('无法读取这张图片，请换一张 JPEG 或 PNG 图片'));
			const r = await api(ui, 'PUT', '/v1/public/user/profile', { body: { avatar: data } });
			if (!r?.ok) throw new Error(apiError(r, t('保存失败')));
			await ui.account.reload();
			fill(picture, avatar(ui.account, 100));
			ui.toast(t('头像已更新'));
		} catch (e) {
			ui.report(change, e);
		} finally {
			change.disabled = false;
		}
	});
	const nickname = input(ui, { type: 'text', value: user.nickname || '', maxlength: 32, placeholder: name, 'aria-label': t('昵称') });
	const line = ui.feedback(nickname);
	const save = ui.button(t('保存'), async () => {
		const value = nickname.value.trim();
		if (!value) throw new Error(t('昵称不能为空'));
		const r = await api(ui, 'PUT', '/v1/public/user/profile', { body: { nickname: value } });
		if (!r?.ok) throw new Error(apiError(r, t('保存失败')));
		await ui.account.reload();
		ui.toast(t('昵称已保存'));
		save.disabled = true;
	}, 'ow-primary hv-field-button');
	// 保存 waits for a change, as tall as the field beside it.
	save.disabled = true;
	nickname.addEventListener('input', () => {
		save.disabled = !nickname.value.trim() || nickname.value.trim() === (user.nickname || '');
	});
	return h('div', { class: 'hv-profile' },
		h('div', { class: 'hv-profile-head' }, picture, change, chooser, pictureLine),
		h('label', { class: 'ow-field' }, h('span', {}, t('昵称')), h('div', { class: 'hv-inline' }, nickname, save)),
		line,
		h('label', { class: 'ow-field' }, h('span', {}, t('邮箱')), h('input', { type: 'text', value: maskEmail(ui.account.email), readonly: true, 'aria-readonly': 'true' })),
		h('small', { class: 'ow-muted hv-profile-note' }, t('更换邮箱请使用 Hyper 客户端或网站。')),
	);
}

// The router's preferences: the default mode and the ways the router keeps the house connected on
// the left; language, appearance, updates and the diagnostic log on the right.
async function prefsTab(ui) {
	const prefs = await ui.rpc('network_preferences');
	const intent = ui.status.intent;
	// Only what changed is sent: the router keeps the rest as it has them.
	const save = async (change) => {
		await ui.run('save_network', { args: change });
		Object.assign(prefs, change);
	};
	// A row is one switch: its title and note, the knob on the right.
	const toggle = (label, note, on, change) => {
		const b = ui.button('', async () => {
			const next = b.getAttribute('aria-checked') !== 'true';
			b.setAttribute('aria-checked', String(next));
			try {
				await change(next);
			} catch (e) {
				b.setAttribute('aria-checked', String(!next));
				throw e;
			}
		}, 'hv-row-button');
		b.setAttribute('role', 'switch');
		b.setAttribute('aria-checked', String(!!on));
		b.append(h('span', { class: 'hv-row-text' }, h('strong', {}, label), note && h('small', {}, note)), h('span', { class: 'ow-switch', 'aria-hidden': 'true' }));
		const row = h('div', { class: 'hv-pref-row' }, b);
		row.append(ui.feedback(row));
		return row;
	};
	const value = (label, note, text, action) => {
		const b = h('button', { type: 'button', class: 'hv-row-button' }, h('span', { class: 'hv-row-text' }, h('strong', {}, label), note && h('small', {}, note)), h('span', { class: 'hv-row-value' }, text, action && icon('right', 14, 2)));
		if (action) b.addEventListener('click', action);
		else b.disabled = true;
		return h('div', { class: 'hv-pref-row' }, b);
	};
	const modeRow = h('div', { class: 'hv-pref-row hv-pref-mode' },
		h('span', { class: 'hv-row-text' }, h('strong', {}, t('默认连接模式')), h('small', {}, t('智能按规则分流，全局全部走代理'))),
		segment(ui, t('默认连接模式'), [['smart', t('智能')], ['global', t('全局')]], intent.mode === 'global' ? 'global' : 'smart', async (mode) => {
			await ui.write((saved) => ui.run('mode', { mode, revision: saved.revision }));
		}, { size: 'sm' }));
	modeRow.append(ui.feedback(modeRow));
	const plugin = ui.status.plugin || {};
	return h('div', { class: 'hv-prefs' },
		tabHead(t('偏好设置'), t('这些设置作用于整台路由器，对局域网里的所有设备生效。')),
		h('div', { class: 'hv-pref-columns' },
			h('div', { class: 'hv-pref-col' },
				modeRow,
				toggle(t('断线自动回退直连'), t('代理异常时局域网恢复直连，减少断网'), prefs.fail_open !== false, (on) => save({ fail_open: on })),
				toggle(t('代理路由器自身流量'), t('路由器上的程序也经过代理'), prefs.router_self !== false, (on) => save({ router_self: on })),
				toggle(t('开机自动连接'), t('路由器重启后自动连接代理'), prefs.enabled !== false, (on) => save({ enabled: on })),
			),
			h('div', { class: 'hv-pref-col' },
				value(t('语言'), t('跟随 LuCI 的语言设置'), lang === 'zh' ? t('简体中文') : 'English', () => {
					location.href = location.pathname.replace(/\/admin\/.*$/, '/admin/system/system');
				}),
				value(t('外观'), t('跟随 LuCI 的主题'), ui.scheme() === 'light' ? t('浅色') : t('深色')),
				toggle(t('自动更新'), t('有新版本时自动安装插件更新'), prefs.auto_update === true, (on) => save({ auto_update: on, ...(on ? { auto_check: true } : {}) })),
				toggle(t('诊断日志'), t('记录更详细的日志，帮助定位连接问题'), prefs.log_level === 'debug' || prefs.log_level === 'info', (on) => save({ log_level: on ? 'info' : 'warning' })),
				plugin.version ? h('small', { class: 'ow-muted hv-pref-foot' }, t('插件 v{version}', { version: plugin.version })) : null,
			),
		),
	);
}

// The account's devices: this router among them, any other signed out from here.
async function devicesTab(ui, d) {
	if (!ui.account.signedIn) return needsAccount(ui, d, t('管理你的设备'), t('登录后可以查看账户下的设备。'));
	const box = h('div', { class: 'hv-devices' }, tabHead(t('管理你的设备'), t('不再使用的设备，可以在这里退出登录。')));
	const table = h('div', { class: 'hv-device-table', role: 'table', 'aria-label': t('设备') });
	const line = ui.feedback(box);
	box.append(table, line);
	async function load() {
		const r = await get(ui, '/v1/public/user/devices');
		if (!r?.ok) {
			fill(table, h('p', { class: 'ow-muted' }, apiError(r, t('设备列表暂时无法读取'))));
			return;
		}
		const items = r.data?.list || [];
		const head = h('div', { class: 'hv-device-row hv-device-head', role: 'row' }, ...[t('设备'), t('最后在线'), t('上次登录'), t('操作')].map((x) => h('span', { role: 'columnheader' }, x)));
		if (!items.length) {
			fill(table, head, h('p', { class: 'ow-muted' }, t('没有设备记录')));
			return;
		}
		fill(table, head, ...items.map((x) => {
			const here = !!x.current;
			const remove = here ? h('span') : ui.button('', () => ui.confirm(t('退出设备'), t('让这台设备退出登录？它需要重新登录才能使用。'), t('退出设备'), async () => {
				const res = await api(ui, 'PUT', '/v1/public/user/device/kick_offline', { body: { id: x.id } });
				if (!res?.ok) throw new Error(apiError(res, t('退出失败')));
				await load();
			}), 'hv-danger-chip');
			if (!here) {
				remove.append(glyph('trash', 18));
				remove.setAttribute('aria-label', t('让 {name} 退出登录', { name: deviceName(x) }));
			}
			return h('div', { class: 'hv-device-row', role: 'row' },
				h('span', { role: 'cell' }, here ? t('本路由器') : deviceName(x)),
				h('span', { role: 'cell', class: here || x.online ? 'hv-online' : null }, here ? t('当前在线') : x.online ? t('在线') : formatTime(x.updated_at || x.last_login_at)),
				h('span', { role: 'cell' }, formatTime(x.last_login_at)),
				h('span', { role: 'cell' }, remove));
		}));
	}
	await load();
	return box;
}
function deviceName(x) {
	const name = x.device_name || x.name || x.device_model || x.model;
	return x.platform && name && x.platform !== name ? t('{name}（{platform}）', { name, platform: x.platform }) : name || x.platform || t('设备');
}

// 帮助与支持: the questions people ask most, and the way to support and to a diagnosis.
const faq = [
	[t('无法连接时怎么办？'), t('检查网络与连接设置。'), t('先在「工具箱 · 网络诊断」检测一次：路由器自身能上网、内核在运行、DNS 正常后，再换一条线路试试。仍无法连接，请导出诊断日志联系客服。')],
	[t('如何切换到更快的线路？'), t('切换线路，改善连接速度。'), t('在「全球线路」刷新延迟，选择延迟更低的线路，或点「自动选择」由路由器挑选。')],
	[t('支付成功后会员未到账'), t('查看支付结果与会员状态。'), t('会员通常在几分钟内到账。到账后路由器会自动同步线路；也可以在「会员套餐」刷新会员状态。超过半小时仍未到账，请联系客服并提供订单号。')],
	[t('如何在多台设备上使用？'), t('了解设备登录与使用方式。'), t('路由器登录后，连在它上面的所有设备都受保护，只占用一个设备名额。手机、电脑离开家时，可以安装 Hyper 客户端登录同一账户。')],
];
function helpTab(ui, d) {
	const list = h('div', { class: 'hv-faq' }, ...faq.map(([q, note, a]) =>
		h('details', {}, h('summary', {}, h('span', { class: 'hv-row-text' }, h('strong', {}, q), h('small', {}, note)), icon('right', 14, 2)), h('p', {}, a))));
	const support = ui.button(t('联系在线客服'), async () => {
		const profile = ui.account.signedIn ? await ui.account.ready() : null;
		window.open(supportURL(profile), '_blank', 'noopener');
	}, 'ow-primary hv-pill');
	const diagnose = ui.button(t('运行网络诊断'), () => {
		d.close();
		ui.go('diagnostics');
	}, 'hv-text-button');
	return h('div', { class: 'hv-help' },
		tabHead(t('需要帮助？'), t('查看常见问题，或联系在线客服。')),
		h('div', { class: 'hv-help-columns' }, list,
			h('div', { class: 'hv-help-card' }, glyph('support', 32), h('strong', {}, t('我们来帮你')), h('p', {}, t('准备好问题描述和诊断日志，可以更快定位连接问题。')), support, diagnose)));
}
const supportURL = (profile) => {
	const custom = profile?.site?.site?.customer_service || profile?.site?.customer_service;
	return typeof custom === 'string' && /^https:\/\//.test(custom) ? custom : (profile?.website || 'https://www.hypervpn.app');
};

// 关于 Hyper: the plugin's version and its update, the agreements.
async function aboutTab(ui) {
	const version = ui.status.version && ui.status.version !== 'dev' ? ui.status.version : '—';
	// What the daily check found, until a press asks again.
	const plugin = ui.status.plugin || {};
	const release = (v) => String(v || '').replace(/-r?\d+$/, '');
	const status = h('span', { class: 'hv-row-value' }, plugin.available ? t('新版本 {version}', { version: release(plugin.candidate) }) : plugin.checked_at ? t('已是最新版本') : t('立即检查'));
	const check = ui.button('', async () => {
		status.textContent = t('正在检查…');
		try {
			// The check is a task: its result is the updater's.
			const r = await ui.run('plugin_check', {});
			if (r.available) {
				fill(status, t('新版本 {version}', { version: release(r.candidate) }), icon('right', 14, 2));
				check.onclick = () => ui.go('router');
			} else status.textContent = t('已是最新版本');
		} catch (e) {
			status.textContent = diagnosticMessage(e.message);
		}
	}, 'hv-row-button');
	check.append(h('span', { class: 'hv-row-text' }, h('strong', {}, t('检查更新'))), status);
	const profile = ui.account.signedIn ? await ui.account.ready().catch(() => null) : null;
	const site = profile?.website || 'https://www.hypervpn.app';
	const link = (label, path) => {
		const a = h('a', { class: 'hv-row-button', href: site.replace(/\/$/, '') + path, target: '_blank', rel: 'noopener' },
			h('span', { class: 'hv-row-text' }, h('strong', {}, label)), icon('right', 14, 2));
		return a;
	};
	return h('div', { class: 'hv-about' },
		h('div', { class: 'hv-about-brand' }, h('span', { class: 'hv-app-icon' }, logo(40)),
			h('div', {}, h('strong', {}, 'Hyper VPN'), h('p', {}, t('连接世界，保护每一次访问')))),
		h('div', { class: 'hv-about-list' },
			h('div', { class: 'hv-row-button', role: 'group' }, h('span', { class: 'hv-row-text' }, h('strong', {}, t('版本'))), h('span', { class: 'hv-row-value' }, version)),
			check,
			h('hr'),
			link(t('服务协议'), '/tos'),
			link(t('隐私政策'), '/privacy')),
		h('small', { class: 'ow-muted' }, '© ' + new Date().getFullYear() + ' Hyper'));
}
