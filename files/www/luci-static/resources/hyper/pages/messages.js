// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// 消息 (M20, M26 empty): the service's announcements, pinned first then newest, on the left; the
// one chosen on the right. 全部标为已读 marks them all read on the service.
import { h, fill, emptyState } from '../dom.js';
import { api, apiError, localizedText, toDate } from './common.js';
import { t, locale } from '../i18n.js';

const when = (ts) => {
	const d = toDate(ts);
	if (!d) return '';
	const p = (x) => String(x).padStart(2, '0');
	return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};
const longDate = (ts) => {
	const d = toDate(ts);
	return d ? new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }).format(d) : '';
};
// Minutes it takes to read, at about 400 characters a minute.
const reading = (text) => Math.max(1, Math.round(String(text || '').length / 400));

export async function messages(ui) {
	const head = (...actions) => h('div', { class: 'ow-page-head hv-page-head' }, h('div', { class: 'ow-page-title' }, h('h1', {}, t('消息'))), h('div', { class: 'ow-actions' }, ...actions));
	if (!ui.account.signedIn) {
		return h('div', { class: 'hv-messages' }, head(), h('section', { class: 'hv-card hv-messages-empty' },
			emptyState({ icon: 'inbox', title: t('登录后查看消息'), text: t('服务公告、维护通知和会员提醒会显示在这里。'), action: ui.button(t('登录或注册'), () => ui.signIn(), 'ow-primary hv-pill'), flat: true })));
	}
	const profile = await ui.account.reload();
	if (ui.signal.aborted) return h('div');
	const items = [...(profile?.notices || [])];
	items.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.created_at || 0) - (a.created_at || 0));
	ui.countUnread(profile?.unread || 0);
	const markAll = ui.button(t('全部标为已读'), async () => {
		const r = await api(ui, 'POST', '/v1/public/announcement/read', { body: { all: true } });
		if (!r?.ok) throw new Error(apiError(r, t('操作失败')));
		for (const n of items) n.read = n.is_read = true;
		ui.countUnread(0);
		draw();
		ui.toast(t('已全部标为已读'));
	}, 'ow-ghost');
	markAll.disabled = !items.some((n) => n.read === false || n.is_read === false);
	if (!items.length) {
		return h('div', { class: 'hv-messages' }, head(), h('section', { class: 'hv-messages-empty' },
			emptyState({ icon: 'inbox', title: t('暂无消息'), text: t('有新的公告时会显示在这里。'), flat: true })));
	}
	const memory = (ui.memory.messages ||= {});
	if (!items.some((n) => String(n.id) === memory.open)) memory.open = String(items[0].id);
	const list = h('div', { class: 'hv-message-list', role: 'listbox', 'aria-label': t('消息') });
	const detail = h('article', { class: 'hv-card hv-message', 'aria-live': 'polite' });
	function draw() {
		fill(list, ...items.map((n) => {
			const b = h('button', { type: 'button', class: 'hv-message-row', role: 'option', 'aria-selected': String(String(n.id) === memory.open), 'data-unread': String(n.read === false || n.is_read === false) },
				h('strong', {}, n.pinned ? t('[置顶] {title}', { title: localizedText(n.title, t('公告')) }) : localizedText(n.title, t('公告'))),
				h('small', { class: 'ow-num' }, when(n.created_at)));
			b.addEventListener('click', () => {
				memory.open = String(n.id);
				draw();
				if (n.read === false || n.is_read === false) {
					api(ui, 'POST', '/v1/public/announcement/read', { body: { ids: [Number(n.id)] } }).then((r) => {
						if (!r?.ok) return;
						n.read = n.is_read = true;
						ui.countUnread(items.filter((x) => x.read === false || x.is_read === false).length);
						if (!ui.signal.aborted) draw();
					}).catch(() => {});
				}
			});
			return b;
		}));
		const n = items.find((x) => String(x.id) === memory.open);
		const text = localizedText(n?.content, '');
		fill(detail,
			h('h2', {}, localizedText(n?.title, t('公告'))),
			h('small', { class: 'hv-message-meta' }, t('发布于 {date} · 阅读约 {n} 分钟', { date: longDate(n?.created_at), n: reading(text) })),
			h('hr'),
			h('div', { class: 'hv-message-body' }, ...text.split(/\n{2,}/).map((p) => h('p', {}, p))),
		);
		markAll.disabled = !items.some((x) => x.read === false || x.is_read === false);
	}
	draw();
	return h('div', { class: 'hv-messages' }, head(markAll), h('div', { class: 'hv-messages-grid' }, list, detail));
}
