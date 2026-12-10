// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// 连接 (M01 connected, M02 not connected, M03 failed), as the macOS client lays it out: the photo
// with its line of copy, then the current line, the connection's figures and 访问保护 on the left,
// the mode and the two buttons on the right. The router's own states (its kernel, a takeover to
// mend, falling back to direct) read in the same places.
import { h, fill, glyph, icon, say, hush, attach, diagnosticMessage, probeMethod } from '../dom.js';
import { regionOf } from '../regions.js';
import { installLatest, watchKernel } from './versions.js';
import { router } from './proxy.js';
import { HYPER, syncHyper, linePhoto } from './common.js';
import { membershipEnded } from './account.js';
import { t } from '../i18n.js';

const image = (name) => new URL('../img/' + name, import.meta.url).href;
// A region's flag from its code, as emoji; where the system draws no flags, its code.
const drawsFlags = !/Windows/.test(navigator.userAgent);
export function flag(name, size = 40) {
	const place = regionOf(name || '');
	const code = place?.code || '';
	const text = code && drawsFlags ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : code;
	return h('span', { class: 'hv-flag' + (code ? '' : ' hv-flag-none'), 'aria-hidden': 'true', style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * (drawsFlags ? 0.95 : 0.34)) + 'px' } },
		text || glyph('lines', Math.round(size * 0.5)));
}
// A latency's colour: under 100 ms good, up to 300 ms fair, slower or no answer poor.
export const latencyTone = (ms) => (ms == null ? '' : ms < 100 ? 'good' : ms <= 300 ? 'fair' : 'poor');
const pad = (n) => String(n).padStart(2, '0');
// How long the proxy has run, as 00:01:24 and past a day 2 天 03:04:05.
export function duration(ms) {
	const s = Math.max(0, Math.floor(ms / 1000));
	const days = Math.floor(s / 86400);
	const clock = pad(Math.floor((s % 86400) / 3600)) + ':' + pad(Math.floor((s % 3600) / 60)) + ':' + pad(s % 60);
	return days ? t('{n} 天 {clock}', { n: days, clock }) : clock;
}
// What a press on the main button does: off it connects; connecting, the router is still taking
// over; on, it disconnects; disconnecting, it waits for the router to let go.
function powerLook({ intent, phase }) {
	if (phase === 'releasing') return 'disconnecting';
	if (!intent.enabled)
		return ['running', 'starting', 'protected', 'release_failed'].includes(phase) ? 'disconnecting' : 'off';
	if (phase === 'initializing' || phase === 'starting' || (phase === 'direct' && intent.mode !== 'direct'))
		return 'connecting';
	return 'on';
}
// The hero's copy and photo for each state: [title, line, photo].
const heroes = {
	running: [t('世界很大，自在连接。'), t('你的网络连接正在受到保护。'), 'hero-city.jpg'],
	direct: [t('直连模式'), t('所有设备直连，代理保持待命。'), 'hero-city.jpg'],
	connecting: [t('正在连接…'), t('正在启动代理服务，全屋网络稍后受到保护。'), 'hero-trails.jpg'],
	releasing: [t('正在断开…'), t('正在释放网络规则。'), 'hero-trails.jpg'],
	off: [t('下一站，连接世界。'), t('选择一条线路，开启受保护的访问。'), 'hero-trails.jpg'],
	failed: [t('下一站，连接世界。'), t('选择一条线路，开启受保护的访问。'), 'hero-trails.jpg'],
	signin: [t('下一站，连接世界。'), t('登录 Hyper 账户，开启全屋受保护的访问。'), 'hero-trails.jpg'],
	empty: [t('下一站，连接世界。'), t('同步账户的线路后即可连接。'), 'hero-trails.jpg'],
	expired: [t('会员已到期'), t('续费后即可恢复全部会员权益。'), 'hero-trails.jpg'],
	kernel: [t('下一站，连接世界。'), t('首次连接前，路由器会先下载内核。'), 'hero-trails.jpg'],
	preparing: [t('正在准备内核'), t('下载完成后即可连接。'), 'hero-trails.jpg'],
	fail_open: [t('已回退直连'), t('代理故障，局域网已恢复直连。'), 'hero-trails.jpg'],
	protected: [t('故障保护中'), t('代理流量已暂停，等待内核恢复。'), 'hero-trails.jpg'],
	release_failed: [t('正在恢复网络'), t('防火墙规则被清掉，正在重新写入。'), 'hero-trails.jpg'],
	mend: [t('状态待修复'), t('代理没有接管流量。'), 'hero-trails.jpg'],
};
// What the takeover's repair buttons say they do while they run.
const repairs = { rules: [t('重新写入'), t('正在重新写入…')], restart: [t('重启代理'), t('正在重启代理…')] };
const modes = [
	['smart', t('智能'), t('根据规则自动选择代理或直连'), 'mode_smart'],
	['global', t('全局'), t('所有流量通过代理'), 'mode_global'],
];

export async function connect(ui) {
	const intent = ui.status.intent,
		phase = ui.status.phase,
		running = phase === 'running';
	const method = probeMethod();
	const [prefs, initialKernel, cat, picks, speeds, live, devices] = await Promise.all([
		ui.rpc('network_preferences').catch(() => ({})),
		ui.kernelStatus(),
		ui.catalog(),
		ui.rpc('groups').catch(() => ({})),
		ui.rpc('latencies', { method }).catch(() => ({})),
		running ? ui.rpc('live_groups').catch(() => ({ items: [] })) : { items: [] },
		ui.rpc('devices').catch(() => ({ items: [] })),
	]);
	let kernel = initialKernel;
	const kernelUpdates = new EventTarget();
	kernelUpdates.addEventListener('change', (event) => { kernel = event.detail; }, { signal: ui.signal });
	watchKernel(ui, kernel, kernelUpdates);
	const net = { picks, speeds, live: new Map((live.items || []).map((g) => [g.tag, g.selected])) };
	const byId = new Map([...cat.nodes, ...cat.groups].map((x) => [x.id, x]));
	// The line the house goes out through: the main group's choice, or the global one, followed
	// through the groups it picks to a node.
	const entry = intent.mode === 'global' ? '@global' : cat.groups.find((g) => !g.hidden)?.id || '';
	const exitNode = () => {
		const end = entry ? router(cat, net, running)(entry).at(-1) : '';
		return end?.startsWith('node:') ? end : '';
	};
	let nodeId = exitNode();
	const offered = (ui.status.repair || []).filter((action) => repairs[action]);
	const mending = offered.length > 0;
	const problem = ui.status.error ? diagnosticMessage(ui.status.error) : '';
	const membership = ui.account.profile?.membership;
	let preparing = false;
	let look = powerLook(ui.status);
	function state() {
		if (mending || phase === 'state_unavailable') return 'mend';
		if (look === 'disconnecting') return 'releasing';
		if (phase === 'release_failed') return 'release_failed';
		if (look === 'connecting') return 'connecting';
		if (look === 'on') return phase === 'fail_open' || phase === 'protected' || phase === 'direct' ? phase : 'running';
		if (!ui.account.signedIn) return 'signin';
		if (membership && membershipEnded(membership)) return 'expired';
		if (!cat.primary) return 'empty';
		if (!kernel.selected) return preparing || kernel.bootstrap?.stage === 'running' ? 'preparing' : 'kernel';
		return problem ? 'failed' : 'off';
	}

	// The photo and its copy.
	const photo = h('img', { alt: '', decoding: 'async' });
	photo.addEventListener('error', () => { if (!photo.src.includes('/img/')) photo.src = image('hero-city.jpg'); });
	const heroTitle = h('h1', {}), heroLine = h('p', {});
	const hero = h('section', { class: 'hv-hero', 'aria-label': t('连接状态') }, photo, h('div', { class: 'hv-hero-shade', 'aria-hidden': 'true' }), h('div', { class: 'hv-hero-copy', role: 'status' }, heroTitle, heroLine));

	// 当前线路: the line's flag and name, its latency, and the way to the lines.
	const lineName = h('strong', {}), lineNote = h('small', {}), lineFlag = h('span', { class: 'hv-line-flag' }), lineMs = h('span', { class: 'hv-line-ms' });
	const lineButton = h('button', { type: 'button', class: 'hv-line', 'data-focus-key': 'line' }, lineFlag, h('span', { class: 'hv-line-text' }, lineName, lineNote), lineMs);
	lineButton.addEventListener('click', () => ui.go('lines'));
	const lineCard = h('section', { class: 'hv-card hv-line-card' }, h('h2', {}, t('当前线路')), lineButton);

	// The connection's figures, or why it failed.
	const stats = h('section', { class: 'hv-card hv-stats', 'aria-label': t('连接信息') });
	const figure = (value, label, cls = '') => h('div', { class: cls }, h('strong', { class: 'ow-num' }, value), h('small', {}, label));
	const failure = h('section', { class: 'hv-card hv-failure', 'aria-live': 'polite' });
	const powerLine = h('p', { class: 'hv-failure-text', role: 'alert' });
	const repairLine = ui.feedback();
	const fixes = offered.map((name) => {
		const b = ui.button(repairs[name][0], async () => {
			b.textContent = repairs[name][1];
			for (const x of fixes) if (x !== b) x.setAttribute('aria-disabled', 'true');
			try {
				await ui.run('repair', { action: name });
				await ui.refresh();
			} finally {
				if (b.isConnected) b.textContent = repairs[name][0];
				for (const x of fixes) x.removeAttribute('aria-disabled');
			}
		}, 'ow-sm');
		b.dataset.focusKey = 'repair:' + name;
		attach(b, repairLine);
		return b;
	});

	// 访问保护: DNS protection, which keeps names from leaking while the house is connected.
	const protect = h('button', { type: 'button', class: 'hv-card hv-protect', 'data-focus-key': 'protect' });
	protect.addEventListener('click', () => ui.go('dns'));

	// 连接模式: 智能 or 全局, a press saves it.
	const modeRows = modes.map(([id, name, note, art]) => {
		const b = ui.button('', async () => {
			if (intent.mode === id) return;
			for (const x of modeRows) x.setAttribute('aria-checked', String(x === b));
			try {
				await ui.write((saved) => ui.run('mode', { mode: id, revision: saved.revision }));
			} catch (e) {
				for (const x of modeRows) x.setAttribute('aria-checked', String(x.dataset.mode === intent.mode));
				throw e;
			}
			await ui.refresh();
		}, 'hv-mode');
		b.dataset.mode = id;
		b.dataset.focusKey = 'mode:' + id;
		b.setAttribute('role', 'radio');
		b.setAttribute('aria-checked', String(intent.mode === id));
		b.append(h('span', { class: 'hv-mode-icon' }, glyph(art, 18)), h('span', { class: 'hv-row-text' }, h('strong', {}, name), h('small', {}, note)), h('span', { class: 'hv-tick', 'aria-hidden': 'true' }, icon('check', 12, 3)));
		return b;
	});
	const modeGroup = h('div', { class: 'hv-mode-list', role: 'radiogroup', 'aria-label': t('连接模式') }, ...modeRows);
	const modeCard = h('section', { class: 'hv-card hv-mode-card' }, h('h2', {}, t('连接模式')), modeGroup, intent.mode === 'direct' ? h('small', { class: 'ow-muted' }, t('当前为直连模式：所有设备直连，代理保持待命。')) : null);
	modeCard.append(ui.feedback(modeCard));

	// The two buttons: the main one changes with the state; 选择线路 goes to the lines.
	const action = ui.button('', () => press(), 'hv-pill');
	action.dataset.focusKey = 'power';
	const pick = ui.button(t('选择线路'), () => ui.go('lines'), 'hv-pill');
	pick.dataset.focusKey = 'pick';
	const actionLine = ui.feedback(action, 'power', { assertive: true });
	const buttons = h('div', { class: 'hv-connect-actions' });

	let exit = ui.status.exit || null;
	const proxied = (devices.items || []).filter((d) => d.reachability === 'reachable').length;
	function paint() {
		const now = state();
		const [title, line, picture] = heroes[now];
		hero.dataset.state = now;
		// Connected, the site's photo of the line's country, as the clients show it.
		const place = now === 'running' ? linePhoto(ui.account.profile?.site, regionOf(byId.get(exitNode())?.name || '')?.code) : '';
		const src = place || image(picture);
		if (photo.src !== src) photo.src = src;
		heroTitle.textContent = title;
		heroLine.textContent = now === 'running' && proxied ? line.replace(/。$/, '') + ' · ' + t('{n} 台设备在线', { n: proxied }) : line;
		// The line.
		nodeId = exitNode();
		const node = byId.get(nodeId);
		const ms = node ? net.speeds[node.id]?.latency?.delay_ms : null;
		fill(lineFlag, node ? flag(node.name) : h('span', { class: 'hv-flag hv-flag-none', 'aria-hidden': 'true' }, glyph('lines', 20)));
		lineName.textContent = node?.name || (cat.primary ? t('自动选择') : t('还没有线路'));
		lineNote.textContent = node ? (intent.mode === 'global' ? t('全局 · 高速线路') : t('高速线路')) : cat.primary ? '' : t('登录并同步后可选择');
		lineNote.hidden = !lineNote.textContent;
		fill(lineMs, h('span', { 'data-tone': latencyTone(ms) }, ms != null ? ms + ' ms' : '-- ms'), glyph('swap', 18));
		lineButton.setAttribute('aria-label', t('当前线路 {name}，选择线路', { name: lineName.textContent }));
		// The figures, or the failure.
		const failed = now === 'failed' || now === 'mend' || now === 'fail_open' || now === 'protected' || now === 'expired';
		stats.hidden = failed;
		failure.hidden = !failed;
		if (failed) {
			const head = { failed: t('连接失败'), mend: t('状态待修复'), fail_open: t('已回退直连'), protected: t('故障保护中'), expired: t('会员已到期') }[now];
			const text = now === 'failed' ? problem || t('连接失败，请切换线路后重试。')
				: now === 'expired' ? t('会员已到期，VPN 服务已暂停。续费后即可恢复。')
				: problem || heroes[now][1];
			powerLine.textContent = text;
			fill(failure, h('h2', {}, head), powerLine, ...(fixes.length ? [h('div', { class: 'ow-actions' }, ...fixes), repairLine] : []),
				(problem || mending) && ui.button(t('查看日志'), () => ui.go('logs'), 'ow-link'));
		}
		timer();
		// 访问保护.
		const dns = prefs.dns !== false;
		const shield = running && dns ? t('已生效') : !dns ? t('未开启') : t('未连接');
		protect.dataset.on = String(running && dns);
		fill(protect, h('span', { class: 'hv-row-text' }, h('strong', {}, t('访问保护'))), h('span', { class: 'hv-row-value' }, shield, icon('right', 14, 2)));
		protect.setAttribute('aria-label', t('访问保护（DNS 保护）：{state}', { state: shield }));
		// The buttons.
		const [word, kind, waiting] = {
			running: [t('断开连接'), 'danger'],
			direct: [t('断开连接'), 'danger'],
			fail_open: [t('断开连接'), 'danger'],
			protected: [t('断开连接'), 'danger'],
			connecting: [t('取消连接'), 'danger'],
			releasing: [t('断开中…'), '', true],
			release_failed: [t('恢复中…'), '', true],
			preparing: [t('正在准备内核…'), '', true],
			off: [t('连接'), 'primary'],
			failed: [t('重新连接'), 'primary'],
			signin: [t('登录或注册'), 'primary'],
			empty: [t('同步线路'), 'primary'],
			expired: [t('立即续费'), 'primary'],
			kernel: [t('下载内核并连接'), 'primary'],
			mend: [t('查看日志'), ''],
		}[now];
		action.className = 'hv-pill' + (kind ? ' hv-' + kind : '');
		action.textContent = word;
		if (waiting) action.setAttribute('aria-disabled', 'true');
		else if (!action.hasAttribute('aria-busy')) action.removeAttribute('aria-disabled');
		const on = ['running', 'direct', 'fail_open', 'protected', 'connecting'].includes(now);
		pick.className = 'hv-pill' + (on ? ' hv-primary' : '');
		pick.hidden = ['signin', 'empty', 'expired'].includes(now);
		fill(buttons, ...(on ? [pick, action] : [action, pick]), actionLine);
	}
	// The figures: how long the proxy has run, the line's latency and the address the house leaves from.
	function timer() {
		if (stats.hidden) return;
		const node = byId.get(nodeId);
		const ms = node ? net.speeds[node.id]?.latency?.delay_ms : null;
		const ip = (exit?.via === (running ? 'proxy' : 'direct') && exit.ip) || '—';
		fill(stats,
			figure(running && ui.status.running_since ? duration(Date.now() - ui.status.running_since) : '--:--:--', t('连接时长')),
			figure(ms != null ? ms + ' ms' : '-- ms', t('线路延迟'), 'hv-center'),
			figure(ip, running ? t('当前 IP') : t('本机 IP'), 'hv-end'),
		);
	}
	async function press() {
		const now = state();
		if (now === 'releasing' || now === 'release_failed' || now === 'preparing') return;
		if (now === 'mend') return ui.go('logs');
		if (now === 'signin') return ui.signIn();
		if (now === 'expired') return ui.go('plans');
		if (now === 'empty') {
			if (await syncHyper(ui, actionLine)) await ui.refresh();
			return;
		}
		// Connecting and disconnecting act at once: the page's change is the answer.
		if (look === 'connecting' || look === 'on') {
			const before = look;
			look = 'disconnecting';
			paint();
			try {
				// An open dialog holds the page's redraws back: the stop names the revision now current.
				await ui.write((saved) => ui.run('stop', { revision: saved.revision }));
			} catch (error) {
				look = before;
				paint();
				throw error;
			}
			await ui.refresh();
			return;
		}
		hush(actionLine);
		if (!kernel.selected) {
			// Connecting needs a kernel: the newest stable one downloads first.
			preparing = true;
			paint();
			try {
				kernel = await installLatest(ui, kernelUpdates);
			} catch (error) {
				preparing = false;
				paint();
				if (error.name === 'AbortError') return;
				throw error;
			}
			preparing = false;
		}
		look = 'connecting';
		paint();
		try {
			// The account's lines are the source the router routes by.
			if (!intent.source) await ui.write((saved) => (saved.source ? null : ui.run('source', { source: HYPER, revision: saved.revision })));
			await ui.write((saved) => ui.run('start', { revision: saved.revision }));
		} catch (error) {
			look = 'off';
			paint();
			throw error;
		}
		await ui.refresh();
	}
	kernelUpdates.addEventListener('change', () => look === 'off' && !preparing && paint(), { signal: ui.signal });
	// Signed in, the router syncs the account's lines by itself: the page follows once they arrive.
	if (ui.account.signedIn && !cat.primary)
		ui.poll(async () => {
			const list = await ui.rpc('subscription_read', { action: 'list', args: {} });
			if ((list.data || []).some((s) => s.ready && !s.revoked)) await ui.refresh();
		}, 3000);
	paint();
	ui.poll(timer, 1000);
	ui.watch({
		async steady(st) {
			exit = st.exit || null;
			const [p, s, l] = await Promise.all([
				ui.rpc('groups').catch(() => net.picks),
				ui.rpc('latencies', { method }).catch(() => net.speeds),
				running ? ui.rpc('live_groups').catch(() => ({ items: [] })) : { items: [] },
			]);
			if (ui.signal.aborted) return;
			net.picks = p;
			net.speeds = s;
			net.live = new Map((l.items || []).map((g) => [g.tag, g.selected]));
			paint();
		},
	});
	if (problem && ui.memory.problem !== problem) say(actionLine, problem, { control: action });
	ui.afterRender = () => {
		if (problem) ui.memory.problem = problem;
		else if (running) delete ui.memory.problem;
	};
	return h('div', { class: 'hv-connect' },
		hero,
		h('div', { class: 'hv-connect-grid' },
			h('div', { class: 'hv-connect-col' }, lineCard, stats, failure, protect),
			h('div', { class: 'hv-connect-col' }, modeCard, buttons)));
}
