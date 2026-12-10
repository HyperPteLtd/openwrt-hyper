import { h, field, select, pages, planExpired, icon, tag, attach, emptyState, regionBadge, latencyTone, protocolNames, providerMark, siteLogo, probeMethod, diagnosticMessage } from '../dom.js';
import { regionOf } from '../regions.js';
import { t } from '../i18n.js';

const kindName = { selector: t('手选'), urltest: t('自动'), loadbalance: t('负载均衡'), fallback: t('故障转移') };
const sorts = [['default', t('默认顺序')], ['delay', t('按延迟')], ['name', t('按名称')]];
// The minutes since the last measurement, while it is from today; the router gives seconds.
function since(at) {
	const minutes = Math.floor((Date.now() - at * 1000) / 60000);
	if (!(at > 0) || minutes < 0 || minutes >= 1440) return '';
	return minutes < 1 ? t('刚刚测速') : minutes < 60 ? t('{n} 分钟前测速', { n: minutes }) : t('{n} 小时前测速', { n: Math.floor(minutes / 60) });
}
// Where a choice leads: each group's running choice, else its saved one, else what a hand-picked group
// starts with, followed to a node or to 直连 and 拦截. The panel and the map follow the same way.
export function router(cat, net, running) {
	const groups = new Map(cat.groups.map((g) => [g.id, g]));
	const next = (id) => {
		const g = groups.get(id);
		return (running && (net.live.get(id) || net.picks[id]?.applied)) || net.picks[id]?.saved ||
			(id === '@global' ? cat.nodes[0]?.id : g?.kind === 'selector' ? g.default || g.members[0] : '') || '';
	};
	return (id) => {
		const chain = [];
		for (const seen = new Set(); id && !seen.has(id); id = next(id)) {
			seen.add(id);
			chain.push(id);
		}
		return chain;
	};
}
// The home page's panel of policy groups: each opens to its nodes under their regions, the chosen
// one ticked. net holds what the router said about choices, latencies and the running groups;
// changed() tells the home page a choice moved, so the map follows.
export function groupPanel(ui, cat, net, changed) {
	const { nodes, groups: allGroups, primary } = cat;
	const { intent } = ui.status,
		global = intent.mode === 'global';
	const groups = allGroups.filter((g) => !g.hidden || g.id === ui.detail);
	const state = (ui.memory.proxy ||= { open: new Set(), regions: new Map(), query: '', sort: 'default' });
	if (ui.detail) state.open.add(ui.detail);
	const method = probeMethod();
	const data = new Map([...nodes, ...allGroups].map((x) => [x.id, x]));
	const label = (id) => (id === '@direct' ? t('直连') : id === '@reject' ? t('拦截') : data.get(id)?.name || ui.name(id));
	const matches = (s) => String(s).toLocaleLowerCase().includes(state.query.trim().toLocaleLowerCase());
	const running = ui.status.phase === 'running';
	const preferred = (id) => (running ? net.live.get(id) || net.picks[id]?.applied : '');
	// A node's region comes from its name, which does not change; routes are worked out once a draw.
	const places = new Map();
	const place = (id) => {
		if (!id?.startsWith('node:')) return null;
		if (!places.has(id)) places.set(id, regionOf(label(id)));
		return places.get(id);
	};
	let routes = new Map();
	const follow = router(cat, net, running);
	const route = (id) => {
		if (!routes.has(id)) routes.set(id, follow(id));
		return routes.get(id);
	};
	const revisions = new Map();
	// How many nodes each open region shows, by group and region; a switch that failed, by group.
	const limits = new Map();
	const failed = new Map();
	const compact = matchMedia('(max-width: 640px)').matches;
	const initialLimit = compact ? 6 : global ? 16 : 9;
	let probeJob = null;
	const chosenOf = (g) => net.picks[g.id]?.saved || preferred(g.id) || (g.kind === 'selector' ? g.default || g.members[0] : '');
	// A group's way out: the node its choice leads to, or 直连 and 拦截.
	const endOf = (g) => route(g.id).slice(1).at(-1) || '';
	const sample = (id) => net.speeds[id];
	const pending = (id) => probeJob?.candidates.has(id) && JSON.stringify(sample(id) ?? null) === probeJob.before.get(id);
	// A latency in its colour; 测速中 while a batch has yet to reach it; 未响应 without an answer.
	function latency(id, { dash = true } = {}) {
		if (method === 'tcp' && id?.startsWith('node:') && (data.get(id)?.tcp_probe === false || sample(id)?.error === 'not_applicable'))
			return h('span', { class: 'ow-latency ow-muted' }, t('不支持'));
		if (pending(id)) return h('span', { class: 'ow-latency ow-muted' }, h('span', { class: 'ow-spinner ow-sm', 'aria-hidden': 'true' }), t('测速中'));
		const s = sample(id);
		if (s?.latency) return h('span', { class: 'ow-latency', 'data-tone': latencyTone(s) }, s.latency.delay_ms + ' ms');
		if (s?.error) return h('span', { class: 'ow-latency', 'data-tone': 'bad' }, t('未响应'));
		return dash ? h('span', { class: 'ow-latency ow-muted' }, '—') : null;
	}
	const fastest = (ids) => {
		let best = null;
		for (const id of ids) {
			const ms = sample(route(id).at(-1))?.latency?.delay_ms;
			if (ms != null && (best == null || ms < best.ms)) best = { id: route(id).at(-1), ms };
		}
		return best;
	};
	const canMeasure = () => method === 'tcp' || ui.status.phase === 'running';
	const measurable = (id) => {
		const end = route(id).at(-1);
		return end?.startsWith('node:') && data.get(end)?.availability !== 'unsupported' && (method !== 'tcp' || data.get(end)?.tcp_probe !== false) ? end : '';
	};
	async function measure(ids) {
		const candidates = new Set(ids.map(measurable).filter(Boolean));
		if (!candidates.size) return;
		const job = { candidates, before: new Map([...candidates].map((id) => [id, JSON.stringify(sample(id) ?? null)])) };
		probeJob = job;
		draw();
		// The results count up while the batch runs: a read a second, each after the last one ends.
		let tick;
		const progress = async () => {
			if (probeJob !== job || ui.signal.aborted) return;
			await net.update().catch(() => {});
			if (probeJob === job && !ui.signal.aborted) tick = setTimeout(progress, 1000);
		};
		tick = setTimeout(progress, 1000);
		let cancelled = false;
		try {
			await ui.run('test_nodes', { source: intent.source, method, args: { nodes: [...candidates] } });
		} catch (err) {
			// Cancelling or superseding a batch finishes its task with this context error.
			if (err.message !== 'context canceled') throw err;
			cancelled = true;
		} finally {
			clearTimeout(tick);
			if (probeJob === job) {
				probeJob = null;
				if (!ui.signal.aborted) await net.update();
				draw();
			}
		}
		if (cancelled || ui.signal.aborted) return;
		const best = fastest([...candidates]);
		const silent = [...candidates].filter((id) => sample(id)?.error).length;
		tell(t('测速完成'), [best && t('最快 {node} {ms} ms', { node: label(best.id), ms: best.ms }), silent && t('{n} 个节点超时', { n: silent })].filter(Boolean).join(' · '));
	}
	// How a batch went, under the panel's head for a few seconds; the × puts it away sooner.
	const notice = h('div', { class: 'ow-panel-notice', role: 'status', hidden: true });
	let noticeTimer;
	function tell(title, text) {
		const close = h('button', { type: 'button', class: 'ow-icon-button ow-ghost ow-sm', 'aria-label': t('关闭') }, icon('x', 14, 2));
		close.addEventListener('click', () => (notice.hidden = true));
		notice.replaceChildren(h('span', { class: 'ow-toast-icon' }, icon('check', 14, 2.4)), h('span', {}, h('strong', {}, title), text && h('small', {}, text)), close);
		notice.hidden = false;
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice.hidden = true), 8000);
	}
	ui.signal.addEventListener('abort', () => clearTimeout(noticeTimer), { once: true });
	const visibleIds = () => (global ? nodes.map((n) => n.id) : groups.flatMap((g) => g.members)).filter((id) => matches(label(id)));
	// The head: the subscription, its node count and when it was measured, and 测速 or its progress.
	const head = h('div', { class: 'ow-panel-head' });
	const progress = h('div', { class: 'ow-meter ow-probe-progress', role: 'progressbar', 'aria-label': t('测速进度'), hidden: true }, h('i'));
	const testAll = ui.button('', () => measure(visibleIds()), 'ow-sm');
	testAll.dataset.focusKey = 'panel:test';
	const cancel = ui.button(t('取消'), () => ui.run('cancel_tests', {}), 'ow-sm');
	cancel.dataset.focusKey = 'panel:cancel';
	// Why 测速 cannot run shows under the head, as its tooltip is out of reach on a phone.
	const unmeasurable = t('URL 测速需要先连接；可在设置里改用 TCP');
	const reason = h('small', { class: 'ow-disabled-reason ow-phone-only', hidden: true }, unmeasurable);
	const stamp = h('small', { class: 'ow-num' });
	const avatar = providerMark({ name: primary?.name || t('订'), logo: primary?.kind === 'platform' ? siteLogo(primary.origin) : '' }, 40),
		title = h('span', { class: 'ow-panel-title' }, h('strong', {}, primary?.name || primary?.source || t('当前订阅')), stamp);
	testAll.append(icon('bolt', 14), t('测速'));
	// 刚刚测速 turns into minutes as they pass.
	ui.poll(() => {
		if (!probeJob) drawHead();
	}, 30000);
	function drawHead() {
		const done = probeJob ? [...probeJob.candidates].filter((id) => !pending(id)).length : 0;
		const total = probeJob?.candidates.size || 0;
		const last = Math.max(0, ...Object.values(net.speeds).map((s) => s?.latency?.measured_at || 0));
		testAll.disabled = !canMeasure();
		testAll.title = canMeasure() ? '' : unmeasurable;
		stamp.textContent = probeJob ? t('正在测速 {done} / {total}', { done, total }) : [t('{n} 个节点', { n: nodes.length }), since(last)].filter(Boolean).join(' · ');
		reason.hidden = canMeasure() || !!probeJob;
		// 测速 and 取消 take each other's place, and the focus with it.
		const action = probeJob ? cancel : testAll;
		if (head.lastChild !== action) {
			const focused = document.activeElement === testAll || document.activeElement === cancel;
			head.replaceChildren(avatar, title, action);
			if (focused) action.focus({ preventScroll: true });
		}
		progress.hidden = !probeJob;
		if (probeJob) {
			progress.setAttribute('aria-valuenow', String(done));
			progress.setAttribute('aria-valuemax', String(total));
			progress.firstChild.style.width = ((done / total) * 100).toFixed(1) + '%';
		}
	}
	const search = h('input', { type: 'search', placeholder: t('搜索节点或策略组'), 'aria-label': t('搜索节点或策略组'), value: state.query });
	let typing;
	search.addEventListener('input', () => {
		state.query = search.value;
		clearTimeout(typing);
		typing = setTimeout(() => {
			limits.clear();
			draw();
		}, 150);
	});
	ui.signal.addEventListener('abort', () => clearTimeout(typing), { once: true });
	const sortButton = ui.menu(t('节点排序'), () => sorts.map(([id, text]) => [text, () => {
		state.sort = id;
		draw();
	}, { checked: state.sort === id }]), { trigger: h('button', { type: 'button', class: 'ow-icon-button', 'aria-label': t('节点排序'), 'data-focus-key': 'panel:sort' }, icon('sort', 16)) });
	const add = ui.button('', () => localGroupDialog(ui), 'ow-icon-button');
	add.append(icon('plus', 16, 2));
	add.setAttribute('aria-label', t('新建本地策略组'));
	add.dataset.focusKey = 'panel:add';
	const tools = h('div', { class: 'ow-panel-tools' }, h('label', { class: 'ow-search' }, icon('search', 14), search), sortButton, global ? null : add);
	const list = h('div', { class: 'ow-group-list' });
	// Each group reports its choices and tests on its own line, which outlives the redraws.
	const lines = new Map();
	const lineOf = (id) => {
		if (!lines.has(id)) lines.set(id, ui.feedback());
		return lines.get(id);
	};
	const order = (ids) => {
		const out = [...ids];
		if (state.sort === 'name') out.sort((a, b) => label(a).localeCompare(label(b)));
		if (state.sort === 'delay') out.sort((a, b) => (sample(route(a).at(-1))?.latency?.delay_ms ?? Infinity) - (sample(route(b).at(-1))?.latency?.delay_ms ?? Infinity));
		return out;
	};
	// A node's row; in a group chosen by hand, a press picks it.
	function nodeRow(g, id, chosen) {
		const node = data.get(id),
			picked = chosen === id,
			end = route(id).at(-1) || id;
		const unavailable = node?.availability === 'unsupported' ? t('当前内核不支持') : node?.availability === 'unverified' ? t('待选择内核后确认') : '';
		const detail = unavailable || (id.startsWith('node:') ? protocolNames[node?.protocol] || node?.protocol || '' : end !== id ? '→ ' + label(end) : kindName[node?.kind] ? t('策略组') : '');
		const silent = !!sample(end)?.error && !pending(end);
		const content = [
			picked ? icon('check', 16, 2) : null,
			h('span', { class: 'ow-node-text' }, h('strong', {}, label(id)), detail && h('small', {}, detail)),
			latency(end),
		];
		const cls = 'ow-node-row' + (picked ? ' is-active' : '') + (silent ? ' is-silent' : '');
		const key = 'node:' + g.id + ':' + id;
		if (g.kind !== 'selector') return h('div', { class: cls, 'data-focus-key': key }, content);
		const b = ui.button('', () => !picked && pick(g, id), cls);
		b.disabled = node?.availability === 'unsupported';
		b.setAttribute('aria-pressed', String(picked));
		b.dataset.focusKey = key;
		b.append(...content.filter(Boolean));
		return b;
	}
	// A switch that fails says so over the group, naming the node, with 重试.
	async function pick(g, id) {
		const seq = (revisions.get(g.id) || 0) + 1;
		revisions.set(g.id, seq);
		try {
			await ui.run('select_node', { source: intent.source, group: g.id, node: id });
		} catch (e) {
			if (e.name === 'AbortError' || ui.signal.aborted || revisions.get(g.id) !== seq) throw e;
			failed.set(g.id, { node: id, error: diagnosticMessage(e.message) });
			draw();
			return;
		}
		failed.delete(g.id);
		const current = await ui.rpc('groups');
		if (!ui.signal.aborted && revisions.get(g.id) === seq) {
			net.picks[g.id] = current[g.id];
			if (current[g.id]?.state === 'applied') net.live.set(g.id, current[g.id].applied);
			draw();
			changed();
		}
	}
	// The nodes under their regions, in the order the regions first come, or the fastest first when
	// sorting by latency; members no name places go last, under 其他. The region of the chosen node
	// and the first ones open until the user says otherwise.
	function members(g, found) {
		const chosen = chosenOf(g);
		const ids = order(g.members.filter((id) => found || matches(label(id) + ' ' + (data.get(id)?.protocol || ''))));
		const regions = new Map();
		for (const id of ids) {
			const where = place(id);
			const key = where?.code || '';
			if (!regions.has(key)) regions.set(key, { key, where, ids: [] });
			regions.get(key).ids.push(id);
		}
		let blocks = [...regions.values()];
		if (state.sort === 'delay') blocks.sort((x, y) => (fastest(x.ids)?.ms ?? Infinity) - (fastest(y.ids)?.ms ?? Infinity));
		if (state.sort === 'name') blocks.sort((x, y) => (x.where?.name || '').localeCompare(y.where?.name || ''));
		blocks = [...blocks.filter((r) => r.where), ...blocks.filter((r) => !r.where)];
		const opened = state.regions.get(g.id) || new Map();
		const chosenRegion = place(chosen)?.code;
		const out = [];
		blocks.forEach((r, i) => {
			const open = state.query.trim() !== '' || blocks.length === 1 ||
				(opened.has(r.key) ? opened.get(r.key) : r.key === chosenRegion || i < (chosenRegion && blocks[0]?.key !== chosenRegion ? 1 : 2));
			const best = fastest(r.ids);
			const toggle = h('button', { type: 'button', class: 'ow-region-row', 'aria-expanded': String(open), 'data-focus-key': 'region:' + g.id + ':' + r.key },
				icon(open ? 'chevron' : 'right', 14, 2), regionBadge(r.where), h('strong', {}, r.where?.name || t('其他')),
				h('small', {}, t('{n} 个节点', { n: r.ids.length })), h('span', { class: 'ow-spacer' }),
				best ? h('span', { class: 'ow-latency', 'data-tone': latencyTone(sample(best.id)) }, best.ms + ' ms') : h('span', { class: 'ow-latency ow-muted' }, '—'));
			toggle.addEventListener('click', () => {
				const next = state.regions.get(g.id) || new Map();
				next.set(r.key, !open);
				state.regions.set(g.id, next);
				draw();
			});
			out.push(toggle);
			if (!open) return;
			// A long region shows its first nodes and the chosen one; 显示更多 under it adds the next ones.
			const key = g.id + ':' + r.key,
				limit = limits.get(key) || initialLimit,
				shown = r.ids.filter((id, at) => at < limit || id === chosen);
			for (const id of shown) out.push(nodeRow(g, id, chosen));
			const hidden = r.ids.length - shown.length;
			if (hidden) {
				const more = ui.button(t('显示更多节点（{n}）', { n: hidden }), () => {
					limits.set(key, limit + 96);
					draw();
				}, 'ow-link ow-node-more');
				more.dataset.focusKey = 'more-nodes:' + key;
				out.push(more);
			}
		});
		return out;
	}
	// A switch that failed shows over the group's nodes, which keep the old choice.
	function failure(g) {
		const miss = failed.get(g.id);
		if (miss) {
			const again = ui.button(t('重试'), () => pick(g, miss.node), 'ow-sm');
			again.dataset.focusKey = 'retry-pick:' + g.id;
			return h('div', { class: 'ow-banner ow-sm', 'data-tone': 'error', role: 'alert' },
				h('span', { class: 'ow-banner-text' }, miss.error ? t('切换到 {node} 失败：{error}', { node: label(miss.node), error: miss.error }) : t('切换到 {node} 失败', { node: label(miss.node) })), again);
		}
		const saved = net.picks[g.id];
		if (!saved?.error) return null;
		return h('div', { class: 'ow-banner ow-sm', 'data-tone': 'error', role: 'alert' },
			h('span', { class: 'ow-banner-text' }, t('切换到 {node} 失败：{error}', { node: label(saved.saved), error: diagnosticMessage(saved.error) })),
			ui.button(t('重试'), async () => {
				await ui.run('select_node', { source: intent.source, group: g.id, node: saved.saved });
				await net.update();
			}, 'ow-sm'));
	}
	function testButton(g, name) {
		const test = ui.button('', () => measure(g.members), 'ow-icon-button ow-sm');
		test.append(icon('bolt', 14));
		test.setAttribute('aria-label', t('测速 {name}', { name }));
		test.title = t('测速 {name}', { name });
		test.dataset.focusKey = 'test:' + g.id;
		test.disabled = !canMeasure();
		return test;
	}
	// What a closed group shows at its right: where it goes out, or how many nodes a group that
	// chooses by itself has.
	function summary(g) {
		const end = endOf(g);
		if (end === '@direct' || end === '@reject') return h('span', { class: 'ow-group-choice' }, label(end));
		if (g.kind !== 'selector' && !preferred(g.id)) {
			const best = fastest(g.members);
			return h('span', { class: 'ow-group-choice' }, t('{n} 个节点', { n: g.members.length }), best && latency(best.id));
		}
		return h('span', { class: 'ow-group-choice' }, regionBadge(place(end)), h('span', { class: 'ow-truncate' }, end ? label(end) : t('未选择')), end && latency(end, { dash: false }));
	}
	function groupBlock(g, { found, open, note }) {
		const local = g.id.startsWith('local:');
		const toggle = h('button', { type: 'button', class: 'ow-group-toggle', 'aria-expanded': String(open), 'data-focus-key': 'group:' + g.id },
			icon(open ? 'chevron' : 'right', 16, 2),
			h('strong', {}, g.name),
			open ? tag((kindName[g.kind] || g.kind) + ' · ' + g.members.length) : null,
			local ? tag(t('本地'), true) : null);
		toggle.addEventListener('click', () => {
			if (state.query.trim()) return;
			state.touched = true;
			if (open) state.open.delete(g.id);
			else state.open.add(g.id);
			draw();
		});
		const end = endOf(g);
		const right = open
			? [latency(end, { dash: false }), g.members.some(measurable) ? testButton(g, g.name) : null]
			: [summary(g)];
		const more = local && ui.menu(t('{name} 的操作', { name: g.name }), () => [
			[t('编辑…'), () => localGroupDialog(ui, g.id)],
			[t('测速这一组'), () => measure(g.members), { disabled: !canMeasure() }],
			'-',
			[t('删除…'), () => removeLocal(ui, g.id), { danger: true }],
		]);
		if (more) more.dataset.focusKey = 'more:' + g.id;
		const row = h('div', { class: 'ow-group-row' + (open ? ' is-open' : '') }, toggle, ...right.filter(Boolean), more);
		const line = lineOf(g.id);
		const block = h('section', { class: 'ow-group' + (open ? ' is-open' : ''), 'aria-label': g.name }, row);
		if (open) block.append(...[note && h('p', { class: 'ow-group-note' }, note), failure(g), ...members(g, found)].filter(Boolean));
		block.append(attach(block, line));
		return block;
	}
	function draw() {
		routes = new Map();
		const active = document.activeElement,
			focusKey = list.contains(active) || head.contains(active) || tools.contains(active) ? active.dataset.focusKey : '';
		drawHead();
		const blocks = [];
		if (global) {
			const g = { id: '@global', name: t('全局'), kind: 'selector', members: nodes.map((n) => n.id) };
			const block = groupBlock(g, { found: false, open: true, note: t('全局模式下所有流量走这里选的节点，策略组暂不生效') });
			block.querySelector('.ow-group-row .ow-tag').textContent = t('{n} 个节点', { n: nodes.length });
			blocks.push(block);
		} else {
			for (const [i, g] of groups.entries()) {
				const found = matches(g.name);
				if (!found && !g.members.some((id) => matches(label(id) + ' ' + (data.get(id)?.protocol || '')))) continue;
				const open = state.query.trim() !== '' || state.open.has(g.id) || (!state.touched && !ui.detail && i === 0);
				blocks.push(groupBlock(g, { found, open }));
			}
		}
		list.replaceChildren(...blocks);
		if (!blocks.length)
			list.append(state.query
				? emptyState({ icon: 'search', title: t('没有匹配项'), text: t('换个名称或协议再试'), flat: true, action: ui.button(t('清除搜索'), () => { search.value = ''; search.dispatchEvent(new Event('input')); }, 'ow-primary') })
				: planExpired(primary)
					? emptyState({ icon: 'alert', title: t('套餐已到期'), text: t('续费后线路就会回来'), flat: true, action: ui.button(t('续费会员'), () => ui.go('plans'), 'ow-primary') })
					: emptyState({ icon: 'server', title: t('暂无可用节点'), text: t('当前订阅没有可选的策略组'), flat: true }));
		if (focusKey && (!document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected))
			panel.querySelector('[data-focus-key="' + CSS.escape(focusKey) + '"]')?.focus({ preventScroll: true });
	}
	const panel = h('aside', { class: 'ow-panel', 'aria-label': t('策略组与节点') }, h('div', { class: 'ow-panel-inner' }, head, reason, progress, notice, tools, list));
	panel.redraw = draw;
	draw();
	return panel;
}
// The panel before there is a subscription to list, or when none is chosen.
export function emptyPanel(ui, hasSources) {
	if (hasSources)
		return h('aside', { class: 'ow-panel', 'aria-label': t('策略组与节点') }, h('div', { class: 'ow-panel-inner' },
			emptyState({ icon: 'server', title: t('同步线路后可查看节点'), text: t('线路来自 Hyper 账户'), flat: true, action: ui.button(t('查看线路'), () => ui.go('lines'), 'ow-primary') })));
	return h('aside', { class: 'ow-panel', 'aria-label': t('策略组与节点') }, h('div', { class: 'ow-panel-inner' },
		h('div', { class: 'ow-panel-head' }, h('span', { class: 'ow-avatar' }, icon('inbox', 16)),
			h('span', { class: 'ow-panel-title' }, h('strong', {}, t('还没有订阅')), h('small', {}, t('添加后这里列出策略组和节点')))),
		h('div', { class: 'ow-skeleton', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i'))));
}
const localKinds = [['selector', t('手动选择')], ['urltest', t('自动选择（延迟最低）')], ['fallback', t('故障转移')], ['loadbalance', t('负载均衡')]];
const kindHint = { selector: t('在首页面板里手动选一个节点'), urltest: t('定时测速，自动用延迟最低的节点'), fallback: t('按列表顺序使用第一个可用的节点'), loadbalance: t('按连接分散到已选节点') };
const kindTitle = { selector: t('手动选择'), urltest: t('自动选择'), fallback: t('故障转移'), loadbalance: t('负载均衡') };
// Deleting a local group moves the custom rules that point at it to the subscription's first group,
// so the configuration still builds; the question lists them.
async function removeLocal(ui, id, within) {
	const policy = ui.status.intent.policy || {},
		groups = policy.groups || [];
	const g = groups.find((x) => x.id === id);
	if (!g) return;
	const cat = await ui.catalog();
	const heir = cat.groups.find((x) => !x.hidden && !x.id.startsWith('local:') && x.id !== '@default') || cat.groups.find((x) => x.id === '@default');
	const rules = (policy.rules || []).map((r, i) => [r, i]).filter(([r]) => r.target === id);
	const detail = rules.length > 0 && h('dl', { class: 'ow-facts ow-rule-moves' }, rules.map(([r, i]) => h('div', {},
		h('dt', {}, h('strong', {}, '#' + (i + 1) + ' ' + Object.values(r.match || {}).flat().join(', ')), r.note && h('small', {}, r.note)),
		h('dd', {}, '→ ' + (heir?.name || t('直连'))))));
	return ui.confirm(t('删除本地策略组「{name}」？', { name: g.name }),
		rules.length ? t('引用它的 {n} 条规则改走「{group}」；删除后无法找回。', { n: rules.length, group: heir?.name || t('直连') }) : t('删除后无法找回。'),
		t('删除'),
		async () => {
			await ui.savePolicy((now) => ({
				...now,
				groups: (now.groups || []).filter((x) => x.id !== id),
				rules: (now.rules || []).map((r) => (r.target === id ? { ...r, target: heir?.id || '@direct' } : r)),
			}));
			await ui.refresh();
		},
		{ detail, within });
}
// New and existing local groups share one 600px form: name, type, and the nodes under their regions,
// each region saying how many of its nodes are picked. 删除 waits at the left of an existing one.
export async function localGroupDialog(ui, id = '') {
	const policy = ui.status.intent.policy || {},
		existing = policy.groups || [];
	const g = existing.find((x) => x.id === id) || null;
	const ready = ui.sources.filter((x) => x.ready);
	// Subscriptions are read one after another: each read parses one on the router.
	const latencies = ui.rpc('latencies', { method: 'url' }).catch(() => ({}));
	const all = [];
	for (const s of ready) for (const n of await pages(ui, s.source, 'nodes')) if (n.availability !== 'unsupported') all.push({ s, n });
	const speeds = await latencies;
	const title = h('input', { required: true, maxlength: 128, placeholder: t('例如 游戏加速') }),
		kind = select(t('类型'), localKinds, 'selector', () => counted()),
		hint = h('small', {}),
		query = h('input', { type: 'search', placeholder: t('搜索节点或地区'), 'aria-label': t('搜索节点或地区') }),
		picker = h('div', { class: 'ow-picker ow-region-picker' }),
		count = h('small', {}),
		choices = [];
	const several = new Set(all.map(({ s }) => s.source)).size > 1;
	const regions = new Map();
	for (const { s, n } of all) {
		const where = regionOf(n.name);
		const key = where?.code || '';
		if (!regions.has(key)) regions.set(key, { key, where, rows: [] });
		const choice = {
			checked: !!g?.members.some((r) => r.node === n.id && r.source === s.source),
			text: (n.name + ' ' + (where?.name || '') + ' ' + (where?.code || '')).toLowerCase(),
			ref: { source: s.source, node: n.id },
			row: null,
		};
		// A row is made the first time it shows: a long subscription has thousands of nodes.
		choice.draw = () => {
			if (choice.row) return choice.row;
			const b = h('input', { type: 'checkbox' });
			b.checked = choice.checked;
			b.addEventListener('change', () => {
				choice.checked = b.checked;
				counted();
			});
			const sample = speeds[n.id];
			choice.row = h('label', { class: 'ow-pick' }, b, regionBadge(where) || h('span', { 'aria-hidden': 'true' }),
				h('span', {}, h('strong', {}, n.name), h('small', {}, [protocolNames[n.protocol] || n.protocol, several && (s.name || s.source)].filter(Boolean).join(' · '))),
				sample?.latency ? h('span', { class: 'ow-latency', 'data-tone': latencyTone(sample) }, sample.latency.delay_ms + ' ms')
					: sample?.error ? h('span', { class: 'ow-latency', 'data-tone': 'bad' }, t('未响应')) : h('span'));
			return choice.row;
		};
		choices.push(choice);
		regions.get(key).rows.push(choice);
	}
	const blocks = [...regions.values()].sort((x, y) => Number(!x.where) - Number(!y.where));
	const heads = blocks.map((r) => h('div', { class: 'ow-region-head' }, r.where ? regionBadge(r.where) : null, h('strong', {}, r.where?.name || t('其他')), h('small', {})));
	// Each region shows its first nodes and every picked one; 显示全部 shows the rest.
	const regionLimit = 30;
	const whole = new Set();
	function counted() {
		const n = choices.filter((c) => c.checked).length;
		hint.textContent = kindHint[kind.value];
		count.textContent = n ? (kind.value === 'fallback' ? t('已选 {n} 个 · 按顺序转移', { n }) : t('已选 {n} 个', { n })) : t('至少选择一个节点');
		blocks.forEach((r, i) => (heads[i].lastChild.textContent = t('已选 {picked} / {total}', { picked: r.rows.filter((c) => c.checked).length, total: r.rows.length })));
	}
	function draw() {
		const q = query.value.trim().toLowerCase();
		picker.replaceChildren(...blocks.flatMap((r, i) => {
			const rows = r.rows.filter((c) => !q || c.text.includes(q));
			if (!rows.length) return [];
			const shown = whole.has(r.key) ? rows : rows.filter((c, at) => at < regionLimit || c.checked);
			const rest = rows.length - shown.length;
			const more = rest > 0 && ui.button(t('显示全部 {n} 个', { n: rows.length }), () => {
				whole.add(r.key);
				draw();
			}, 'ow-link ow-pick-more');
			return [heads[i], ...shown.map((c) => c.draw()), more];
		}));
		if (!picker.firstChild) picker.append(h('p', { class: 'ow-empty' }, t('没有匹配的节点')));
	}
	let typing;
	query.addEventListener('input', () => {
		clearTimeout(typing);
		typing = setTimeout(draw, 150);
	});
	title.value = g?.name || '';
	kind.value = g?.kind || 'selector';
	const save = ui.button(g ? t('保存') : t('创建'), async () => {
		if (!title.reportValidity()) return;
		const selected = choices.filter((c) => c.checked).map((c) => c.ref);
		if (!selected.length) throw Error(t('请至少选择一个节点'));
		const groupId = g?.id || 'local:' + Array.from(crypto.getRandomValues(new Uint32Array(2)), (x) => x.toString(16)).join('');
		const next = { id: groupId, name: title.value.trim(), members: selected };
		if (kind.value !== 'selector') next.kind = kind.value;
		await ui.savePolicy((now) => ({ ...now, groups: [...(now.groups || []).filter((x) => x.id !== groupId), next] }));
		d.close();
		await ui.refresh();
	}, 'ow-primary');
	const form = h('div', { class: 'ow-stack' },
		h('div', { class: 'ow-field-pair' }, field(t('名称'), title), field(t('类型'), kind)),
		hint,
		h('div', { class: 'ow-field' }, h('span', { class: 'ow-row' }, t('节点'), count), h('label', { class: 'ow-search ow-search-lg' }, icon('search', 14), query), picker),
		ui.foot(g && ui.button(t('删除'), () => removeLocal(ui, g.id, d), 'ow-text ow-quiet-danger'), ui.button(t('取消'), () => d.close()), save));
	counted();
	draw();
	const d = ui.dialog(g ? t('编辑本地策略组') : t('新建本地策略组'), form, {
		size: 'l',
		description: g ? g.name + ' · ' + kindTitle[g.kind || 'selector'] : t('只在这台路由器上生效，订阅更新时保留'),
	});
}
