// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// 每日签到 (M21): the month's days, each a tile, the days checked in ticked and today framed; the
// days so far and 立即签到. The service keeps the check-in and adds the membership time its
// operators set (/v1/public/user/check_in); the router remembers the days it saw, for the calendar.
import { h, fill, icon, glyph, emptyState } from '../dom.js';
import { api, apiError, read, write } from './common.js';
import { t } from '../i18n.js';

const pad = (n) => String(n).padStart(2, '0');
const dateKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
// The month's days, from Monday: the blanks before the 1st, then each day and its state.
export function monthView(year, month, checked, today) {
	const first = new Date(year, month, 1, 12);
	const total = new Date(year, month + 1, 0, 12).getDate();
	const days = [];
	for (let day = 1; day <= total; day++) {
		const key = year + '-' + pad(month + 1) + '-' + pad(day);
		days.push({ key, day, checked: checked.has(key), today: key === today, past: key < today });
	}
	return { offset: (first.getDay() + 6) % 7, days };
}
const weekdays = [t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六'), t('周日')];
// Membership time the service grants, in whole days or hours.
const reward = (seconds) => (seconds >= 86400 ? t('{n} 天', { n: Math.round(seconds / 86400) }) : t('{n} 小时', { n: Math.max(1, Math.round(seconds / 3600)) }));

export async function checkin(ui) {
	const head = h('div', { class: 'hv-checkin-head' },
		h('div', {}, h('h1', {}, t('每日签到')), h('p', {}, t('每天来看看，积累更多会员时长'))),
		h('span', { class: 'hv-checkin-art', 'aria-hidden': 'true' }, glyph('check_in', 72)));
	if (!ui.account.signedIn) {
		return h('div', { class: 'hv-checkin' }, head, h('section', { class: 'hv-card hv-calendar-card' },
			emptyState({ icon: 'user', title: t('登录后签到'), text: t('签到可以积累会员时长。'), action: ui.button(t('登录或注册'), () => ui.signIn(), 'ow-primary hv-pill'), flat: true })));
	}
	const [status, local] = await Promise.all([
		api(ui, 'GET', '/v1/public/user/check_in').catch((e) => ({ ok: false, error: e.message })),
		read(ui, 'checkin_status').catch(() => null),
	]);
	if (ui.signal.aborted) return h('div');
	let st = status?.ok ? status.data || {} : null;
	const seen = new Set(local?.dates || []);
	const note = (s) => {
		for (const d of s?.week || []) if (d.checked_in && d.date) seen.add(String(d.date).slice(0, 10));
		if (s?.checked_in_today && s.today) seen.add(String(s.today).slice(0, 10));
	};
	note(st);
	const card = h('section', { class: 'hv-card hv-calendar-card' });
	const line = ui.feedback(card, 'checkin');
	const now = new Date();
	function draw() {
		const today = st?.today ? String(st.today).slice(0, 10) : dateKey(new Date());
		const month = monthView(now.getFullYear(), now.getMonth(), seen, today);
		const done = !!st?.checked_in_today || seen.has(today);
		const button = ui.button(done ? t('今日已签到') : t('立即签到'), async () => {
			const r = await api(ui, 'POST', '/v1/public/user/check_in');
			if (!r?.ok) throw new Error(apiError(r, t('签到失败')));
			const data = r.data || {};
			st = data.status || { ...st, checked_in_today: true, today };
			note(st);
			seen.add(today);
			// The router keeps the day for the calendar of later months.
			write(ui, 'checkin', { date: today }).catch(() => {});
			draw();
			const got = (data.reward_seconds || 0) + (data.bonus_seconds || 0);
			ui.toast(t('签到成功'), got > 0 && data.granted !== false ? t('会员时长 +{time}', { time: reward(got) }) : t('已连续签到 {n} 天', { n: st.streak || 1 }));
			if (got > 0) ui.account.reload();
		}, 'ow-primary hv-pill');
		button.disabled = done || st?.enabled === false;
		fill(card,
			h('div', { class: 'hv-weekdays', 'aria-hidden': 'true' }, ...weekdays.map((d) => h('span', {}, d))),
			h('ol', { class: 'hv-calendar', 'aria-label': t('{year} 年 {month} 月签到记录', { year: now.getFullYear(), month: now.getMonth() + 1 }) },
				...Array.from({ length: month.offset }, () => h('li', { class: 'hv-blank', 'aria-hidden': 'true' })),
				...month.days.map((d) => h('li', {
					class: d.checked ? 'hv-checked' : d.today ? 'hv-today' : d.past ? 'hv-past' : '',
					'aria-current': d.today ? 'date' : null,
					'aria-label': t('{month} 月 {day} 日', { month: now.getMonth() + 1, day: d.day }) + (d.checked ? t('，已签到') : d.today ? t('，今天') : ''),
				}, d.checked ? h('span', { class: 'hv-check', 'aria-hidden': 'true' }, icon('check', 12, 3)) : String(d.day)))),
			h('div', { class: 'hv-checkin-foot' },
				h('div', {}, h('strong', { class: 'ow-num' }, t('{n} 天', { n: st?.total_days ?? seen.size })), h('small', {}, t('已累计签到'))),
				st?.streak > 1 ? h('small', { class: 'ow-muted' }, t('已连续签到 {n} 天', { n: st.streak })) : null,
				button),
			st?.enabled === false ? h('p', { class: 'ow-muted' }, t('签到活动暂未开放。')) : null,
			!status?.ok ? h('p', { class: 'ow-muted', 'data-tone': 'error' }, apiError(status, t('签到状态暂时无法读取'))) : null,
			line,
		);
	}
	draw();
	return h('div', { class: 'hv-checkin' }, head, card);
}
