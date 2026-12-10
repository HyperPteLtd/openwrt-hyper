// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// 会员套餐 (M06 新版), as the macOS client draws it (PlanCard.qml, viewmodels/purchase.py): 选择你的
// VPN 套餐, one card a plan and period, longest first. Each card: the period, a month's share of
// its price, what the period saves, its total with the undiscounted one struck through, 选择…套餐
// and 比较所有功能; the plan the service recommends has the accent outline and ★ 最划算 on a band.
// Guests see the plans too. The router takes no payment: 选择…套餐 opens the website's checkout,
// and the membership is read again when the page is back in view.
import { h, fill, icon, emptyState } from '../dom.js';
import { get, apiError, localizedText, money, resolveCurrency, siteCurrency } from './common.js';
import { t } from '../i18n.js';

const image = (name) => new URL('../img/' + name, import.meta.url).href;
const unitDays = { day: 1, week: 7, month: 30, quarter: 90, year: 365 };
// The whole months a period comes to: 30 days 1, 90 days 3, 365 days 12.
const months = (days) => Math.round(days / 30.4);
// A period's name as the clients write it (payment.billing*).
const periodName = (days) => ({ 7: t('周付'), 30: t('月付'), 90: t('季付'), 365: t('年付') })[days] || t('{n}天', { n: days });
const renews = { 30: t('按月续费'), 90: t('按季续费'), 365: t('按年续费') };

// 比较所有功能: the plan's description, one item a line (or split at |), without bullets, at most 8.
export function benefits(description) {
	const items = [];
	for (const part of localizedText(description, '').split(/\r?\n|[|｜]/)) {
		const item = part.replace(/^[\s*•·✓✔-]+/, '').trim();
		if (!item || items.includes(item)) continue;
		items.push(item.length > 120 ? item.slice(0, 120) + '…' : item);
		if (items.length >= 8) break;
	}
	return items;
}

// The ways to buy, as the macOS client lists them (purchase.py offers): each plan's discounts,
// a period in days at its price, or the plan's own price for its unit of time; the struck-through
// price is the tier's original, else the same months paid month by month. The longest period
// first, plan by plan; plans that share a period are told apart by their name.
export function offers(plans) {
	const result = [];
	for (const plan of plans) {
		if (plan.sell === false || plan.show === false) continue;
		const tiers = (plan.discount || []).filter((d) => d.quantity > 0);
		const rows = tiers.length
			? tiers.map((d) => ({ days: d.quantity, total: d.sell_price ?? 0, original: d.original_price > d.sell_price ? d.original_price : 0, recommended: !!d.recommend }))
			: [{ days: unitDays[String(plan.unit_time || '').trim().toLowerCase()] || 30, total: plan.unit_price ?? 0, original: 0, recommended: false }];
		const list = benefits(plan.description);
		for (const row of rows) result.push({ ...row, plan, benefits: list, id: plan.id + ':' + row.days });
	}
	const monthly = new Map(result.filter((o) => months(o.days) === 1).map((o) => [o.plan.id, o.total]));
	for (const o of result) {
		const base = (monthly.get(o.plan.id) || 0) * months(o.days);
		if (!o.original && base > o.total) o.original = base;
	}
	const shared = new Map();
	for (const o of result) shared.set(o.days, new Set([...(shared.get(o.days) || []), o.plan.id]));
	const order = new Map(plans.map((p, i) => [p.id, i]));
	result.sort((a, b) => order.get(a.plan.id) - order.get(b.plan.id) || b.days - a.days);
	for (const o of result) o.name = (shared.get(o.days).size > 1 ? localizedText(o.plan.name, '') + ' · ' : '') + periodName(o.days);
	return result;
}

export async function plans(ui) {
	const head = h('div', { class: 'hv-plans-head' },
		h('h1', {}, t('选择你的 VPN 套餐')),
		h('p', {}, t('所有套餐均可使用完整的 Hyper VPN 网络。按你喜欢的周期付费。')));
	const signedIn = ui.account.signedIn;
	// Signed in, the account's own list; a guest, or an account whose list fails, the public one.
	const [own, site, profile] = await Promise.all([
		signedIn ? get(ui, '/v1/public/subscribe/list') : null,
		get(ui, '/v1/common/site/config'),
		signedIn ? ui.account.ready().catch(() => null) : null,
	]);
	const list = own?.ok ? own : await get(ui, '/v1/public/portal/subscribe');
	if (ui.signal.aborted) return h('div');
	if (!list?.ok) {
		const retry = ui.button(t('重试'), () => ui.refresh(), 'ow-primary hv-pill');
		return h('div', { class: 'hv-plans' }, head, h('section', { class: 'hv-card hv-plans-empty' },
			emptyState({ icon: 'alert', title: t('套餐暂时无法加载，请稍后重试。'), text: apiError(list), action: retry, flat: true })));
	}
	const units = list.data?.units || {};
	const fallback = site?.ok ? siteCurrency(site.data) : profile?.currency;
	const currency = units.currency_symbol || units.currency_unit ? resolveCurrency(units, fallback) : fallback;
	// amount_scale is what the amounts are divided by (100: hundredths), as the API documents it.
	const scale = Number(units.amount_scale) > 0 ? Number(units.amount_scale) : 100;
	const price = (amount) => money(amount, currency, scale);
	const all = offers(list.data?.list || []);
	const website = profile?.website || (site?.ok && /^https:\/\//.test(site.data?.site?.host || '') ? site.data.site.host : 'https://www.hypervpn.app');
	// Back from the website, the membership is read again.
	const memory = (ui.memory.plans ||= {});
	const back = () => {
		if (!document.hidden && memory.awaiting && Date.now() - memory.awaiting > 3000) {
			memory.awaiting = 0;
			if (ui.account.signedIn) ui.account.reload().then(() => ui.refresh());
		}
	};
	document.addEventListener('visibilitychange', back);
	ui.signal.addEventListener('abort', () => document.removeEventListener('visibilitychange', back), { once: true });
	const choose = () => {
		if (!ui.account.signedIn) return ui.signIn();
		window.open(website, '_blank', 'noopener');
		memory.awaiting = Date.now();
		ui.toast(t('已在新窗口打开购买页面'), t('支付完成后回到这里，会员会自动刷新'));
	};
	const card = (o) => {
		const count = months(o.days);
		const [amount, unit] = count < 1 ? [price(o.total), t('/ {n} 天', { n: o.days })] : [price(Math.round(o.total / count)), t('/ 月')];
		const saving = o.original > o.total ? ((o.original - o.total) * 100 / o.original).toFixed(1).replace(/\.0$/, '') : '';
		const action = ui.button(t('选择{name}套餐', { name: o.name }), choose, 'hv-pill hv-plan-action' + (o.recommended ? ' hv-primary' : ''));
		action.dataset.focusKey = 'plan:' + o.id;
		return h('section', { class: 'hv-plan' + (o.recommended ? ' hv-plan-best' : ''), 'aria-label': o.name },
			o.recommended ? h('div', { class: 'hv-plan-band' }, h('span', { 'aria-hidden': 'true' }, '★'), t('最划算')) : null,
			h('div', { class: 'hv-plan-main' },
				h('h2', { class: 'hv-plan-name' }, o.name),
				h('p', { class: 'hv-plan-amount' }, h('strong', { class: 'ow-num' }, amount), h('span', {}, unit)),
				h('p', { class: 'hv-plan-offer' },
					saving ? h('span', { class: 'hv-plan-saving' }, t('省 {percent}%', { percent: saving })) : null,
					h('span', {}, saving ? t('每个计费周期节省 {amount}', { amount: price(o.original - o.total) }) : renews[o.days] || '')),
				h('p', { class: 'hv-plan-total' },
					h('span', {}, t('{name}总价', { name: o.name })),
					o.original > o.total ? h('s', { 'aria-label': t('原价 {amount}', { amount: price(o.original) }) }, price(o.original)) : null,
					h('strong', { class: 'ow-num' }, price(o.total))),
				action),
			o.benefits.length ? h('div', { class: 'hv-plan-benefits' },
				h('h3', {}, t('比较所有功能')),
				h('ul', {}, ...o.benefits.map((item) => h('li', {}, h('span', { class: 'hv-plan-tick', 'aria-hidden': 'true' }, icon('check', 10, 3)), h('span', {}, item))))) : null);
	};
	const cards = h('div', { class: 'hv-plan-grid' });
	fill(cards, all.length ? all.map(card) : emptyState({ icon: 'box', title: t('暂无可购买套餐'), text: t('稍后再来看看。'), flat: true }));
	const method = (logo, name) => h('span', { class: 'hv-pay-method' }, h('img', { src: image(logo), alt: '', width: 26, height: 26 }), name);
	return h('div', { class: 'hv-plans' },
		head,
		h('div', { class: 'hv-plan-list' }, cards, all.length ? h('p', { class: 'hv-plans-foot' }, t('月均价格已四舍五入。折扣以相同周期连续月付的总价为准。')) : null),
		h('div', { class: 'hv-pay-methods' },
			h('span', {}, t('支持的购买方式')),
			method('pay-usdt.png', 'USDT / USDC'),
			method('pay-wechat.png', t('微信支付')),
			method('pay-alipay.png', t('支付宝'))),
		h('p', { class: 'hv-plans-note' }, t('购买和支付在 Hyper 网站完成，路由器不保存任何支付信息。')));
}
