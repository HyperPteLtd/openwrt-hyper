// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// 工具箱: 配置 DNS、管理规则与检查网络状态, as the macOS client has it, and the router's own tools
// beside them: the LAN's devices, connections and logs, and the router's settings and updates.
// The tools on the left, the one open on the right; each has its own address (#dns, #rules …).
import { h, fill, glyph, icon, segment, download } from '../dom.js';
import { rules } from './rules.js';
import { devices } from './devices.js';
import { records } from './records.js';
import { settings } from './settings.js';
import { input, field } from './common.js';
import { t } from '../i18n.js';

// [name, line under it, icon, the panel]. connections and logs are the two tabs of one tool.
export const toolPages = {
	dns: [t('DNS 配置'), t('服务器与加密查询'), 'dns', dnsPanel],
	rules: [t('规则管理'), t('应用与网站连接策略'), 'rules', rules],
	diagnostics: [t('网络诊断'), t('检查线路与连接状态'), 'diagnostics', diagnosticsPanel],
	devices: [t('局域网设备'), t('每台设备走代理或直连'), 'devices', devices],
	connections: [t('连接与日志'), t('每条连接的规则与出口'), 'wifi', records],
	logs: [t('连接与日志'), t('每条连接的规则与出口'), 'wifi', records],
	router: [t('路由器设置'), t('接管方式、区域绕过与更新'), 'settings', settings],
};
const listed = ['dns', 'rules', 'diagnostics', 'devices', 'connections', 'router'];

export async function toolbox(ui) {
	const open = ui.page === 'toolbox' ? 'dns' : ui.page;
	const lit = open === 'logs' ? 'connections' : open;
	const menu = h('nav', { class: 'hv-tools', 'aria-label': t('工具') }, ...listed.map((id) => {
		const [name, note, art] = toolPages[id];
		const a = h('a', { href: '#' + id, class: 'hv-tool', 'aria-current': id === lit ? 'page' : null, 'data-focus-key': 'tool:' + id },
			h('span', { class: 'hv-tool-icon' }, glyph(art, 20)),
			h('span', { class: 'hv-row-text' }, h('strong', {}, name), h('small', {}, note)),
			icon('right', 14, 2));
		return a;
	}));
	const panel = await toolPages[open][3](ui);
	return h('div', { class: 'hv-toolbox' },
		h('div', { class: 'ow-page-head hv-page-head' }, h('div', { class: 'ow-page-title' }, h('h1', {}, t('工具箱')), h('p', { class: 'ow-page-note' }, t('配置 DNS、管理规则与检查网络状态')))),
		h('div', { class: 'hv-toolbox-grid' }, menu, h('section', { class: 'hv-card hv-tool-panel', 'data-tool': open }, panel)));
}

// --- DNS 配置 ------------------------------------------------------------------------------------

// A server as the router stores it: https://host/path (DoH), tls://host:port (DoT), quic://host:port
// (DoQ) or a plain address.
const kinds = [['doh', 'DoH'], ['dot', 'DoT'], ['doq', 'DoQ'], ['plain', t('普通')]];
function kindOf(v) {
	return /^https:/.test(v) ? 'doh' : /^tls:/.test(v) ? 'dot' : /^quic:/.test(v) ? 'doq' : 'plain';
}
function describe(v) {
	try {
		if (kindOf(v) === 'plain') return [v, t('普通 DNS · 端口 53')];
		const u = new URL(v);
		const port = u.port || { doh: '443', dot: '853', doq: '853' }[kindOf(v)];
		return [kindOf(v) === 'doh' ? u.host + u.pathname : u.hostname, t('{kind} · 端口 {port}', { kind: kinds.find(([k]) => k === kindOf(v))[1], port })];
	} catch (_) {
		return [v, ''];
	}
}
async function dnsPanel(ui) {
	const prefs = await ui.rpc('network_preferences');
	const save = async (change) => {
		await ui.run('save_network', { args: change });
		Object.assign(prefs, change);
	};
	const switches = {};
	function drawSwitches() {
		switches.dns.setAttribute('aria-checked', String(prefs.dns_only === true || prefs.dns !== false));
		switches.dns_only.setAttribute('aria-checked', String(prefs.dns_only === true));
	}
	const toggleRow = (key, label, note) => {
		const sw = h('span', { class: 'ow-switch', role: 'presentation', 'aria-hidden': 'true' });
		const b = ui.button('', async () => {
			const on = b.getAttribute('aria-checked') !== 'true';
			// DNS-only forces DNS on in the firewall. Persist both values atomically.
			const change = { [key]: on };
			if (key === 'dns_only' && on) change.dns = true;
			if (key === 'dns' && !on) change.dns_only = false;
			for (const el of Object.values(switches)) el.disabled = true;
			try {
				await save(change);
				drawSwitches();
				if (key === 'dns') ui.toast(on ? t('DNS 保护已开启') : t('DNS 保护已关闭'), ui.status.phase === 'running' ? t('代理会重新接管一次，全屋断网约几秒') : '');
			} finally {
				for (const el of Object.values(switches)) el.disabled = false;
			}
		}, 'hv-row-button');
		switches[key] = b;
		b.setAttribute('role', 'switch');
		b.append(h('span', { class: 'hv-row-text' }, h('strong', {}, label), h('small', {}, note)), sw);
		const row = h('div', { class: 'hv-pref-row' }, b);
		row.append(ui.feedback(row));
		return row;
	};
	const lists = h('div', { class: 'hv-dns-lists' });
	function drawLists() {
		fill(lists, ...[
			['dns_foreign', t('国外 DNS'), t('解析需要代理的网站，经代理加密查询')],
			['dns_domestic', t('国内 DNS'), t('解析国内网站，直连查询更快')],
		].map(([key, title, note]) => {
			const items = prefs[key] || [];
			const add = ui.button(t('添加'), () => addServer(key, title), 'hv-chip');
			add.disabled = items.length >= 4;
			const section = h('section', { class: 'hv-dns-list' },
				h('div', { class: 'hv-dns-list-head' }, h('div', { class: 'hv-row-text' }, h('strong', {}, title), h('small', {}, t('{n} 个服务器 · {note}', { n: items.length, note }))), add),
				...items.map((v) => {
					const [name, line] = describe(v);
					const remove = ui.button(t('删除'), async () => {
						if (items.length <= 1) throw new Error(t('至少保留一个服务器'));
						await save({ [key]: items.filter((x) => x !== v) });
						drawLists();
					}, 'ow-link ow-danger');
					remove.setAttribute('aria-label', t('删除 {name}', { name }));
					return h('div', { class: 'hv-dns-row' }, h('span', { class: 'hv-row-text' }, h('strong', { class: 'ow-mono' }, name), h('small', {}, line)), remove);
				}));
			section.append(ui.feedback(section));
			return section;
		}));
	}
	function addServer(key, title) {
		let kind = 'doh';
		const host = input(ui, { type: 'text', required: true, placeholder: 'https://1.1.1.1/dns-query', autocomplete: 'off', spellcheck: 'false' });
		const port = input(ui, { type: 'number', min: 1, max: 65535, placeholder: '443' });
		const hostField = field(ui, t('服务器 URL'), host);
		const portField = field(ui, t('端口'), port);
		const kindControl = segment(ui, t('类型'), kinds, kind, (k) => {
			kind = k;
			hostField.firstElementChild.textContent = k === 'doh' ? t('服务器 URL') : t('服务器');
			host.placeholder = { doh: 'https://1.1.1.1/dns-query', dot: 'dns.google', doq: 'dns.adguard-dns.com', plain: '223.5.5.5' }[k];
			port.placeholder = { doh: '443', dot: '853', doq: '853', plain: '53' }[k];
			portField.hidden = k === 'plain' || k === 'doh';
		}, { full: true });
		portField.hidden = true;
		const body = h('form', { class: 'ow-stack' }, field(ui, t('类型'), kindControl), hostField, portField);
		const d = ui.dialog(t('添加{list}服务器', { list: title }), body, { description: t('加密查询经代理发出，保护你的 DNS 不被窥探。') });
		body.append(ui.foot(ui.button(t('取消'), () => d.close()), ui.button(t('添加服务器'), async () => {
			let v = host.value.trim();
			if (!v) throw new Error(t('请输入服务器地址'));
			const p = port.value.trim();
			if (!portField.hidden && !port.reportValidity()) return;
			if (kind === 'doh' && !/^https:\/\//.test(v)) v = 'https://' + v.replace(/^\/+/, '') + (v.includes('/') ? '' : '/dns-query');
			if (kind === 'dot' || kind === 'doq') {
				const scheme = kind === 'dot' ? 'tls:' : 'quic:';
				if (!v.startsWith(scheme + '//')) v = scheme + '//' + v;
				try {
					const url = new URL(v);
					if (!url.hostname || url.username || url.password || url.pathname || url.search || url.hash || url.port === '0') throw new Error();
					v = scheme + '//' + url.hostname + (p || url.port ? ':' + (p || url.port) : '');
				} catch (_) {
					throw new Error(t('DNS 上游无效'));
				}
			}
			const items = prefs[key] || [];
			if (items.includes(v)) throw new Error(t('这个服务器已经在列表里'));
			await save({ [key]: [...items, v] });
			d.close();
			drawLists();
			ui.toast(t('已添加服务器'), describe(v)[0]);
		}, 'ow-primary')));
		body.addEventListener('submit', (e) => e.preventDefault());
	}
	drawLists();
	const controls = h('div', { class: 'hv-dns-switches' },
		toggleRow('dns', t('DNS 保护'), t('接管局域网的 DNS 查询，防止域名泄露')),
		toggleRow('dns_only', t('仅 DNS 保护'), t('只接管 DNS，不代理任何流量')));
	drawSwitches();
	return h('div', { class: 'hv-dns' },
		h('div', { class: 'hv-tool-head' }, h('h2', {}, t('DNS 服务器')), h('p', {}, t('路由器为局域网解析域名：国外网站经代理加密查询，国内网站直连查询。'))),
		h('div', { class: 'hv-dns-columns' }, controls, lists));
}

// --- 网络诊断 ------------------------------------------------------------------------------------

const probes = [
	['core', t('代理服务'), 'settings'],
	['dns', t('DNS 查询'), 'dns'],
	['baidu', t('国内网站'), 'wifi'],
	['google', 'Google', 'lines'],
	['youtube', 'YouTube', 'lines'],
	['github', 'GitHub', 'lines'],
];
async function diagnosticsPanel(ui) {
	const running = ui.status.phase === 'running';
	const env = await ui.rpc('environment').catch(() => null);
	const list = h('div', { class: 'hv-diag-list' });
	const summary = h('p', { class: 'hv-diag-summary' });
	const box = h('div', { class: 'hv-diag' },
		h('div', { class: 'hv-tool-head hv-diag-head' }, h('div', {}, h('h2', {}, t('网络诊断')), summary), h('span', { class: 'hv-diag-art', 'aria-hidden': 'true' }, glyph('wifi', 40))),
		list);
	const line = ui.feedback(box, 'diagnostics');
	function draw(busy = false) {
		const v = ui.memory.checks?.since === ui.status.running_since && running ? ui.memory.checks.result : null;
		let good = 0, bad = 0;
		fill(list, ...probes.map(([key, name, art]) => {
			const r = v?.[key];
			const ok = key === 'core' ? running && (!r || r.ok) : r?.ok;
			if (r || key === 'core') ok ? good++ : bad++;
			const value = busy && key !== 'core' ? h('span', { class: 'ow-spinner ow-sm', 'aria-hidden': 'true' })
				: key === 'core' ? (running ? (r && !r.ok ? t('无响应') : t('正常')) : t('未运行'))
				: r ? (r.ok ? r.delay_ms + ' ms' : t('异常')) : '—';
			return h('div', { class: 'hv-diag-row' }, h('span', { class: 'hv-tool-icon' }, glyph(art, 18)), h('strong', {}, name),
				h('span', { class: 'hv-diag-value', 'data-tone': ok ? 'good' : r || key === 'core' ? 'poor' : '' }, value));
		}));
		const env_issues = [...(env?.network_requirements || []), env?.dns_issue].filter(Boolean).length;
		summary.textContent = !running ? t('连接后才能检测线路与网站。')
			: busy ? t('正在检测…')
			: v ? (bad ? t('{good} 项检测通过，{bad} 项需关注', { good, bad }) : t('{good} 项检测全部通过', { good })) : t('点「重新检测」检查线路与常用网站。');
		if (env_issues) summary.textContent += ' ' + t('路由器环境有 {n} 项需处理，见「路由器设置」。', { n: env_issues });
	}
	const recheck = ui.button(t('重新检测'), async () => {
		draw(true);
		try {
			const result = await ui.run('health_check', {});
			ui.memory.checks = { since: ui.status.running_since, result, at: Date.now() };
		} finally {
			draw();
		}
	}, 'ow-primary hv-pill');
	recheck.disabled = !running;
	const exporter = ui.button(t('导出诊断日志'), async () => {
		const [status, kernel, logs] = await Promise.all([
			ui.rpc('status'),
			ui.rpc('kernel_read', { action: 'status' }),
			ui.rpc('logs', { offset: 0, limit: 200 }).catch(() => ({ items: [] })),
		]);
		// Codes, counts and settings only: no account, names, links or servers.
		download('hyper-diagnostics.json', JSON.stringify({
			schema_version: 1,
			exported_at: new Date().toISOString(),
			version: status.version,
			phase: status.phase,
			mode: status.saved?.mode,
			error: status.error || null,
			core: { target: kernel.target, active: kernel.active, selected: kernel.selected },
			environment: env,
			checks: ui.memory.checks?.result || null,
			sources: ui.sources.map((s) => ({ kind: s.kind, ready: s.ready, node_count: s.node_count, rule_count: s.rule_count, last_failure: s.last_failure || null })),
			events: (logs.items || []).map(({ time, source, level, message }) => ({ time, source, level, message })),
		}, null, 2));
		ui.toast(t('诊断日志已导出'), t('不含账户、线路地址等隐私信息'));
	}, 'hv-chip');
	const logsLink = ui.button(t('查看日志'), () => ui.go('logs'), 'ow-link');
	draw();
	box.append(h('div', { class: 'hv-diag-actions' }, logsLink, h('span', { class: 'ow-spacer' }), exporter, recheck), line);
	if (running && !ui.memory.checks) ui.afterRender = () => recheck.click();
	return box;
}
