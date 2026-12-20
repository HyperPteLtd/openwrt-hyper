// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// 全球线路 (M04, M05 no results): 选择你的下一站. All, favourite and recent lines, a search, the
// latencies measured again, and 自动选择, which measures every node and takes the fastest. The
// current line on the left; on the right the lines, one a country as the clients list them
// (places.js), a press switching to the country's fastest node. The router keeps the choice; the
// favourites and the recent lines are this browser's.
import { h, fill, glyph, icon, segment, emptyState, probeMethod, diagnosticMessage } from '../dom.js';
import { router } from './proxy.js';
import { latencyTone } from './connect.js';
import { HYPER, syncHyper, watchFirstSync, linePhoto } from './common.js';
import { flagIcon, linesOf, lineWords, nodeCount } from '../places.js';
import { t } from '../i18n.js';

const image = (name) => new URL('../img/' + name, import.meta.url).href;
const store = (key, fallback) => {
	try {
		return JSON.parse(localStorage.getItem(key)) || fallback;
	} catch (_) {
		return fallback;
	}
};
const keep = (key, value) => {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch (_) {}
};

export async function lines(ui) {
	const intent = ui.status.intent,
		running = ui.status.phase === 'running';
	const method = probeMethod();
	const head = h('div', { class: 'ow-page-head hv-page-head' },
		h('div', { class: 'ow-page-title' }, h('h1', {}, t('选择你的下一站')), h('p', { class: 'ow-page-note' }, t('按地区浏览，或自动选择响应更快的线路。'))));
	const source = ui.sources.find((s) => s.source === HYPER);
	const signedIn = ui.account.signedIn && !source?.login_required;
	const cat = signedIn ? await ui.catalog() : null;
	const main = cat?.groups.find((g) => !g.hidden);
	const group = cat && intent.mode === 'global' ? { id: '@global', members: cat.nodes.map((n) => n.id) } : main;
	const byId = new Map(cat?.nodes.map((n) => [n.id, n]));
	const nodes = (group?.members || []).map((id) => byId.get(id)).filter(Boolean);
	if (!nodes.length) {
		if (signedIn && !cat.primary) watchFirstSync(ui);
		const sync = signedIn
			? ui.button(t('同步线路'), async () => {
				if (await syncHyper(ui, line)) await ui.refresh();
			}, 'ow-primary hv-pill')
			: ui.button(ui.account.signedIn ? t('重新登录') : t('登录或注册'), () => ui.signIn(), 'ow-primary hv-pill');
		const line = ui.feedback(sync);
		const reason = source?.login_required ? 'login_required' : source?.suspended ? 'no_subscription' : source?.last_failure;
		const action = signedIn && reason === 'subscription_token_missing'
			? h('div', { class: 'ow-actions' }, sync, ui.button(t('重新登录'), () => ui.signIn(), 'hv-chip'))
			: sync;
		const text = reason ? diagnosticMessage(reason) : signedIn ? t('同步账户的线路后，可以在这里选择。') : t('登录 Hyper 账户，路由器会自动同步线路。');
		return h('div', { class: 'hv-lines' }, head, h('section', { class: 'hv-card hv-lines-empty' },
			emptyState({ icon: 'globe', title: ui.account.signedIn ? t('还没有线路') : t('登录后查看全球线路'), text, action, flat: true }), line));
	}
	const [picks, speeds, live] = await Promise.all([
		ui.rpc('groups').catch(() => ({})),
		ui.rpc('latencies', { method }).catch(() => ({})),
		running ? ui.rpc('live_groups').catch(() => ({ items: [] })) : { items: [] },
	]);
	const net = { picks, speeds, live: new Map((live.items || []).map((g) => [g.tag, g.selected])) };
	const usable = (n) => n.availability !== 'unsupported';
	const probes = nodes.filter((n) => usable(n) && (method !== 'tcp' || n.tcp_probe !== false)).map((n) => n.id);
	const places = linesOf(nodes);
	const placeOf = new Map(places.flatMap((l) => l.nodes.map((n) => [n.id, l])));
	const favKey = 'hyper.lines.favourite-places', recentKey = 'hyper.lines.recent-places';
	const memory = (ui.memory.lines ||= { tab: 'all', query: '' });
	let favourites = new Set(store(favKey, []));
	let recent = store(recentKey, []);
	const current = () => {
		const end = group ? router(cat, net, running)(group.id).at(-1) : '';
		return end?.startsWith('node:') ? end : '';
	};
	const ms = (id) => net.speeds[id]?.latency?.delay_ms;
	// A line's latency is its fastest node's; it timed out only when every node did.
	const lineMs = (l) => {
		const all = l.nodes.filter(usable).map((n) => ms(n.id)).filter((v) => v != null);
		return all.length ? Math.min(...all) : null;
	};
	const timedOut = (l) => l.nodes.filter(usable).every((n) => net.speeds[n.id]?.error);
	// The node a press on a line takes: its fastest measured one, else its first.
	const fastest = (list) => list.filter(usable).map((n) => [n.id, ms(n.id)]).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1])[0]?.[0];
	let busy = '';

	// The toolbar: the tabs, the search, 刷新延迟 and 自动选择.
	const tabs = segment(ui, t('线路分类'), [['all', t('全部')], ['favourites', t('收藏')], ['recent', t('最近')]], memory.tab, (tab) => {
		memory.tab = tab;
		draw();
	}, { size: 'sm' });
	tabs.classList.add('hv-tabs-pill');
	const search = h('input', { type: 'search', placeholder: t('搜索国家、地区或城市'), value: memory.query, 'aria-label': t('搜索线路') });
	search.addEventListener('input', () => {
		memory.query = search.value;
		draw();
	});
	const searchBox = h('label', { class: 'ow-search hv-search' }, icon('search', 16, 2), search);
	const refresh = ui.button(t('刷新延迟'), () => measure(probes), 'hv-chip');
	refresh.prepend(glyph('refresh', 16));
	const auto = ui.button(t('自动选择'), async () => {
		await measure(probes, true);
		const best = fastest(nodes);
		if (!best) throw new Error(t('没有可用的线路，请稍后重试'));
		await choose(placeOf.get(best), best);
	}, 'hv-chip hv-primary');
	refresh.disabled = auto.disabled = !probes.length;
	head.append(ui.button(t('同步线路'), async () => {
		if (await syncHyper(ui, barLine)) await ui.refresh();
	}, 'hv-chip'));
	const toolbar = h('div', { class: 'hv-lines-bar' }, tabs, h('span', { class: 'ow-spacer' }), searchBox, refresh, auto);
	const barLine = ui.feedback(toolbar, 'lines');

	// The current line, and the list.
	const featured = h('section', { class: 'hv-card hv-featured' });
	const list = h('div', { class: 'hv-line-list', role: 'radiogroup', 'aria-label': t('线路') });
	const listCard = h('section', { class: 'hv-card hv-line-list-card' }, list);

	async function measure(ids, quiet = false) {
		busy = 'measure';
		draw();
		try {
			await ui.run('test_nodes', { source: intent.source || HYPER, method, args: { nodes: ids } });
		} catch (err) {
			if (err.message !== 'context canceled') throw err;
		} finally {
			busy = '';
			net.speeds = await ui.rpc('latencies', { method }).catch(() => net.speeds);
			if (!ui.signal.aborted) draw();
		}
		if (!quiet) ui.toast(t('测速完成'));
	}
	async function choose(line, id = fastest(line.nodes) || line.nodes.find(usable)?.id) {
		if (!id || !group || id === current()) return;
		busy = line.key;
		draw();
		try {
			await ui.run('select_node', { source: intent.source || HYPER, group: group.id, node: id });
			net.picks = await ui.rpc('groups').catch(() => net.picks);
			if (running) net.live.set(group.id, net.picks[group.id]?.applied || id);
			recent = [line.key, ...recent.filter((x) => x !== line.key)].slice(0, 12);
			keep(recentKey, recent);
			ui.toast(t('已切换线路'), line.name);
		} finally {
			busy = '';
			if (!ui.signal.aborted) draw();
		}
	}
	function row(l, chosen) {
		const unsupported = !l.nodes.some(usable);
		const latency = lineMs(l);
		const failed = !unsupported && latency == null && timedOut(l);
		const fav = favourites.has(l.key);
		const star = h('button', { type: 'button', class: 'hv-star', 'aria-pressed': String(fav), 'aria-label': fav ? t('取消收藏 {name}', { name: l.name }) : t('收藏 {name}', { name: l.name }) }, icon('star', 16, 1.8));
		star.addEventListener('click', (e) => {
			e.stopPropagation();
			if (favourites.has(l.key)) favourites.delete(l.key);
			else favourites.add(l.key);
			keep(favKey, [...favourites]);
			draw();
		});
		const b = h('button', { type: 'button', class: 'hv-line-row', role: 'radio', 'aria-checked': String(chosen), 'data-focus-key': 'line:' + l.key },
			flagIcon(l.code, 40),
			h('span', { class: 'hv-row-text' }, h('strong', {}, l.name), h('small', {}, unsupported ? t('当前内核不支持') : chosen ? t('当前线路') : l.key.startsWith('c:') ? nodeCount(l.nodes.length) : t('高速线路'))),
			star,
			h('span', { class: 'hv-line-latency ow-num', 'data-tone': failed ? 'poor' : latencyTone(latency) },
				busy === 'measure' ? h('span', { class: 'ow-spinner ow-sm', 'aria-hidden': 'true' }) : latency != null ? latency + ' ms' : failed ? t('超时') : '--'),
			busy === l.key ? h('span', { class: 'ow-spinner', 'aria-hidden': 'true' }) : h('span', { class: 'hv-radio', 'aria-hidden': 'true' }, icon('check', 12, 3)));
		b.disabled = unsupported;
		// The line in use stays as it is: its node is the one the router chose.
		b.addEventListener('click', () => (chosen ? null : choose(l).catch((e) => ui.report(b, e))));
		return b;
	}
	// The site's photo of the line's country, else the city the clients open with.
	const photo = (line) => {
		const img = h('img', { src: linePhoto(ui.account.profile?.site, line?.code) || image('hero-city.jpg'), alt: '', decoding: 'async' });
		img.addEventListener('error', () => { img.src = image('hero-city.jpg'); }, { once: true });
		return img;
	};
	function draw() {
		const chosen = current();
		const q = memory.query.trim().toLowerCase();
		const using = placeOf.get(chosen);
		let shown = places;
		if (memory.tab === 'favourites') shown = places.filter((l) => favourites.has(l.key));
		if (memory.tab === 'recent') shown = recent.map((key) => places.find((l) => l.key === key)).filter(Boolean);
		if (q) shown = shown.filter((l) => lineWords(l).includes(q));
		const focused = list.contains(document.activeElement) ? document.activeElement.dataset.focusKey : '';
		fill(list, ...(shown.length ? shown.map((l) => row(l, l === using)) : [
			emptyState({
				icon: 'search',
				title: q ? t('没有找到线路') : memory.tab === 'favourites' ? t('还没有收藏的线路') : t('还没有最近使用的线路'),
				text: q ? t('换个国家、地区或城市试试。') : memory.tab === 'favourites' ? t('点线路右侧的星标即可收藏。') : t('切换过的线路会出现在这里。'),
				flat: true,
			}),
		]));
		if (focused) list.querySelector('[data-focus-key="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
		// The current line.
		const node = cat.nodes.find((n) => n.id === chosen);
		const latency = node ? ms(node.id) : null;
		fill(featured,
			h('div', { class: 'hv-featured-photo' }, photo(using),
				h('div', { class: 'hv-featured-copy' }, h('strong', {}, using?.name || t('自动选择')), h('small', {}, running ? t('当前连接') : t('已选线路')))),
			h('div', { class: 'hv-featured-figure' }, h('strong', { class: 'ow-num', 'data-tone': latencyTone(latency) }, latency != null ? latency + ' ms' : '-- ms'), h('small', {}, t('线路延迟'))),
			h('hr'),
			h('strong', { class: 'hv-featured-kind' }, intent.mode === 'global' ? t('全局 · 高速线路') : t('高速线路')),
			h('p', { class: 'ow-muted' }, running ? t('已连接到此地区。切换线路后，新的连接会走新线路，已有连接保持不变。') : t('连接后，全屋设备的代理流量会从这条线路出去。')),
		);
		for (const b of [refresh, auto]) b.toggleAttribute('data-working', busy === 'measure');
	}
	draw();
	ui.watch({
		async steady() {
			if (busy) return;
			const [p, s] = await Promise.all([ui.rpc('groups').catch(() => net.picks), ui.rpc('latencies', { method }).catch(() => net.speeds)]);
			if (ui.signal.aborted || busy) return;
			const changed = JSON.stringify([p, s]) !== JSON.stringify([net.picks, net.speeds]);
			net.picks = p;
			net.speeds = s;
			if (changed) draw();
		},
	}, 4500);
	// Without any measurement yet, the lines are measured once the page shows.
	if (probes.length && !probes.some((id) => net.speeds[id])) ui.afterRender = () => measure(probes, true).catch((e) => ui.report(refresh, e));
	return h('div', { class: 'hv-lines' }, head, toolbar, barLine, h('div', { class: 'hv-lines-grid' }, featured, listCard));
}
