import { h, icon, kv, segment, day, say, hush, diagnosticMessage, probeMethod, setProbeMethod } from '../dom.js';
import { kernelStorage, kernelSummary, watchKernel } from './versions.js';
import { firewallName, firewallDetails, environmentNeeds, environmentRows, environmentReady } from './environment.js';
import { t, tc } from '../i18n.js';

// A redraw gives the focus back to the control drawn under the same key (app.js render).
export function focusKeys(group, prefix) {
	for (const b of group.querySelectorAll('button')) b.dataset.focusKey = prefix + ':' + b.textContent;
	return group;
}
function toggle(ui, label, value, fn) {
	const b = ui.button('', () => fn(!value), 'ow-switch');
	b.dataset.focusKey = 'switch:' + label;
	b.setAttribute('role', 'switch');
	b.setAttribute('aria-label', label);
	b.setAttribute('aria-checked', String(value));
	return b;
}
// A setting that links on, such as 管理 ›.
const onward = (ui, text, fn) => {
	const b = ui.button(text, fn, 'ow-link');
	b.append(icon('right', 12, 2.4));
	return b;
};
// The settings, in groups: proxy, DNS, faults, updates and the way back to the defaults.
export async function settings(ui) {
	const intent = ui.status.intent,
		running = ui.status.phase === 'running';
	const [prefs, env, kernel] = await Promise.all([
		ui.rpc('network_preferences'),
		ui.rpc('environment').catch(() => null),
		ui.kernelStatus(),
	]);
	const kernelUpdates = new EventTarget();
	watchKernel(ui, kernel, kernelUpdates);
	// A setting saved elsewhere, in another browser or by the router, redraws the page.
	ui.watch();
	const policy = intent.policy || {};
	// Only what changed is sent: the router keeps the rest as it has them, a change made elsewhere too.
	const saveP = async (changes) => {
		await ui.run('save_network', { args: changes });
		await ui.refresh();
	};
	const savePolicy = async (changes) => {
		await ui.savePolicy((now) => ({ ...now, ...changes }));
		await ui.refresh();
	};
	// A setting that fails to save says so on the line under its row.
	const lined = (row, key) => [row, ui.feedback(row, key)];
	const group = (title, ...rows) => h('section', { class: 'ow-set-group', 'aria-label': title }, h('h2', {}, title), h('div', { class: 'ow-list' }, ...rows.flat()));
	const regionRow = kv(t('区域绕过'), t('绕过的地区直连，不经内核；在海外选「绕过海外」；全局模式下不生效'),
		focusKeys(segment(ui, t('区域绕过'), [['off', tc('bypass', '关闭')], ['mainland', t('绕过大陆')], ['overseas', t('绕过海外')]],
			prefs.region_bypass || 'off', (v) => saveP({ region_bypass: v }), { size: 'sm' }), 'region'));
	const method = probeMethod();
	const methodRow = kv(t('测速方式'), method === 'tcp' ? t('TCP 只测握手，更快') : t('URL 测速更接近真实访问'),
		focusKeys(segment(ui, t('测速方式'), [['url', 'URL'], ['tcp', 'TCP']], method, (v) => {
			setProbeMethod(v);
			return ui.refresh();
		}, { size: 'sm' }), 'probe'));
	const proxyGroup = group(t('代理'),
		lined(kv(t('新设备默认'), t('新接入的设备先按这个走'), focusKeys(segment(ui, t('新设备默认'), [['proxy', t('代理')], ['direct', t('直连')]],
			policy.default_direct ? 'direct' : 'proxy', (v) => savePolicy({ default_direct: v === 'direct' }), { size: 'sm' }), 'default'))),
		lined(regionRow),
		methodRow,
		lined(kv(t('开机启动'), t('路由器重启后自动连接'), toggle(ui, t('开机启动'), prefs.enabled, (v) => saveP({ enabled: v })))),
	);
	// With the overseas bypass, mainland names resolve through the proxy and the rest directly.
	const overseas = intent.mode === 'smart' && prefs.region_bypass === 'overseas';
	const dnsGroup = group('DNS',
		lined(kv(t('DNS 保护'), t('由内核解析，防污染'), toggle(ui, t('DNS 保护'), prefs.dns_only || prefs.dns !== false, (v) => saveP(v ? { dns: true } : { dns: false, dns_only: false })))),
		upstreamRow(ui, t('国内域名'), overseas ? t('经代理解析') : t('直连解析'), 'domestic', prefs.dns_domestic, (v) => saveP({ dns_domestic: v })),
		upstreamRow(ui, t('其他域名'), overseas ? t('直连加密解析') : t('经代理加密解析'), 'foreign', prefs.dns_foreign, (v) => saveP({ dns_foreign: v })),
	);
	const failOpen = prefs.fail_open !== false;
	const failOpenLabel = t('代理无响应时回退直连');
	const fallback = toggle(ui, failOpenLabel, failOpen, (v) => saveP({ fail_open: v }));
	fallback.setAttribute('aria-describedby', 'ow-fail-open-help');
	const inspect = ui.button(t('检查运行环境'), () => environmentDialog(ui), 'ow-sm');
	const ok = environmentReady(env);
	const faultGroup = group(t('故障与恢复'),
		lined(kv(t('防火墙'), h('small', { class: 'ow-mono' }, [firewallName(env), prefs.method === 'tun' ? 'TUN' : 'TProxy', env && (ok ? t('运行环境正常') : t('需要处理'))].filter(Boolean).join(' · ')), inspect)),
		lined(kv(failOpenLabel, h('small', { id: 'ow-fail-open-help' }, failOpen ? t('连续 3 次检查失败后恢复直连') : t('内核故障时代理流量中断')), fallback)),
		lined(kv(t('节点失联时自动切换'), t('切到同组可用节点'),
			toggle(ui, t('节点失联时自动切换'), policy.auto_failover !== false, (v) => savePolicy({ auto_failover: v })))),
		lined(kv(t('记录连接'), t('在活动里保留每条连接的去向'),
			toggle(ui, t('记录连接'), policy.record_connections !== false, (v) => savePolicy({ record_connections: v })))),
		kv(t('日志'), t('服务、内核和后台任务的记录'), onward(ui, t('查看日志'), () => ui.go('logs'))),
	);
	const updateGroup = group(tc('section', '更新'),
		lined(kv(t('订阅自动更新'), prefs.update_hours > 0 ? updateInterval(ui, prefs.update_hours, saveP) : t('只在手动更新时获取'),
			toggle(ui, t('订阅自动更新'), prefs.update_hours > 0, (on) => saveP({ update_hours: on ? ui.memory.updateHours || 6 : 0 })))),
		kvOf(t('Hyper 插件'), ...pluginUpdate(ui)),
		kvOf(...kernelSummary(ui, kernel, kernelUpdates)),
		kvOf(t('内核存储位置'), ...kernelStorage(ui, kernel, kernelUpdates, segment)),
		// The router checks these lists itself once a week; there is nothing to press.
		kv(t('大陆域名与 IP 列表'), t('每周自动更新'),
			h('span', { class: 'ow-kv-value ow-num' }, ui.status.china_lists ? t('更新于 {date}', { date: day(ui.status.china_lists) }) : t('插件内置版本'))),
	);
	// Recommended settings; the LAN networks, start at boot and the update period are kept.
	const restore = ui.button(t('恢复默认…'), () => ui.confirm(
		t('恢复默认设置？'),
		t('DNS、区域绕过、故障回退和节点自动切换恢复默认，代理重启一次，约 5 秒；改过的这些设置无法找回。订阅、规则和设备设置不变。'),
		t('恢复默认'),
		async () => {
			await ui.savePolicy((now) => ({ ...now, auto_failover: undefined }));
			await ui.refresh();
			await ui.run('save_network', { args: {
				dns: true, dns_only: false, fail_open: true, region_bypass: 'off',
				dns_domestic: builtinDNS.domestic, dns_foreign: builtinDNS.foreign,
			} });
			await ui.refresh();
			ui.toast(t('已恢复默认设置'), running ? t('代理已重启') : '');
		},
	), 'ow-sm ow-quiet-danger');
	restore.dataset.focusKey = 'restore-defaults';
	const restoreGroup = group(t('恢复'),
		lined(kv(t('恢复默认设置'), t('DNS、区域绕过、故障回退和自动切换恢复默认，代理重启一次；订阅、规则和设备设置不变'), restore), 'repair'));
	return h('div', { class: 'ow-stack ow-settings-page' },
		h('div', { class: 'ow-page-head' }, h('div', { class: 'ow-page-title' }, h('h1', {}, t('设置')))),
		h('div', { class: 'ow-settings' }, proxyGroup, dnsGroup, faultGroup, updateGroup, restoreGroup));
}
// A row from the [title, action, note] the update helpers return.
function kvOf(title, action, note) {
	return h('div', { class: 'ow-kv' }, h('span', { class: 'ow-label' }, typeof title === 'string' ? h('span', {}, title) : title, note), action);
}
// The environment check: it runs when the dialog opens, row by row, then 完成 closes it.
async function environmentDialog(ui) {
	const body = h('div', { class: 'ow-stack' });
	const again = ui.button(t('重新检查'), () => draw());
	const done = ui.button(t('完成'), () => d.close(), 'ow-primary');
	const list = h('div');
	const needs = h('div');
	body.append(list, needs, ui.foot(again, done));
	const d = ui.dialog(t('运行环境'), body, { description: t('正在检查…') });
	const waiting = () => {
		d.head({ description: t('正在检查…') });
		list.replaceChildren(environmentRows([t('防火墙'), 'TProxy', 'TUN', t('DNS 接管')].map((key, i) =>
			[key, i ? h('span', { class: 'ow-muted' }, t('等待')) : h('span', { class: 'ow-checking' }, h('span', { class: 'ow-spinner ow-sm', 'aria-hidden': 'true' }), t('检查中'))])));
		needs.replaceChildren();
		done.textContent = t('检查中…');
		done.setAttribute('data-working', '');
		done.setAttribute('aria-disabled', 'true');
		again.setAttribute('aria-disabled', 'true');
	};
	// A check that fails says why at the dialog's top, with 重试.
	async function draw() {
		waiting();
		try {
			const env = await ui.rpc('environment');
			if (!d.open) return;
			d.head({ description: t('上次检查 刚刚') });
			list.replaceChildren(environmentRows(firewallDetails(env)));
			needs.replaceChildren(environmentNeeds(env) || '');
		} catch (e) {
			if (!d.open) return;
			d.head({ description: t('没有检查完') });
			list.replaceChildren();
			ui.notify(diagnosticMessage(e.message), 'error', () => draw(), d);
		} finally {
			done.textContent = t('完成');
			done.removeAttribute('data-working');
			done.removeAttribute('aria-disabled');
			again.removeAttribute('aria-disabled');
		}
	}
	await draw();
}
// The plugin row: 检查更新, then 更新到 vX…, which says how long the house is offline before it starts.
function pluginUpdate(ui) {
	const action = ui.button(t('检查更新'), () => {}, 'ow-sm'),
		note = h('small', { role: 'status' });
	let candidate = '', latest = false;
	const installed = ui.status.version && ui.status.version !== 'dev' ? ui.status.version : '';
	note.textContent = installed ? t('当前 {version}', { version: 'v' + installed }) : '';
	function show(text) {
		action.textContent = text || (candidate ? t('更新到 {version}…', { version: candidate }) : latest ? t('已是最新') : t('检查更新'));
		action.disabled = !!text || (latest && !candidate);
		action.classList.toggle('ow-primary', !text && !!candidate);
	}
	const update = () => ui.confirm(
		t('更新插件到 {version}？', { version: candidate }),
		t('安装时代理重启，全屋断网约 10 秒，完成后自动重连。'),
		t('更新并重启'),
		async () => {
			await ui.run('plugin_update', {});
			ui.toast(t('已更新到 {version}', { version: candidate }), t('刷新页面后使用新版'));
			note.textContent = t('已安装 {version}，刷新页面后生效', { version: candidate });
			candidate = '';
			latest = true;
			show();
		},
		{ tone: 'primary', detail: h('dl', { class: 'ow-facts' }, h('div', {}, h('dt', {}, t('当前')), h('dd', {}, installed ? 'v' + installed : '—')), h('div', {}, h('dt', {}, t('新版')), h('dd', {}, candidate))) },
	);
	action.addEventListener('click', async () => {
		if (candidate) return update();
		note.textContent = '';
		delete note.dataset.tone;
		try {
			show(t('正在检查…'));
			const info = await ui.run('plugin_check', {});
			// The release, without the package revision (1.2.1-1, 1.2.1-r1).
			candidate = info.available ? 'v' + info.candidate.replace(/^v/, '').replace(/-r?\d+$/, '') : '';
			latest = !candidate;
			const version = 'v' + info.installed.replace(/^v/, '').replace(/-r?\d+$/, '');
			note.textContent = candidate ? t('当前 {version} · 新版 {candidate}', { version, candidate }) : t('当前 {version}', { version });
		} catch (error) {
			if (error.name !== 'AbortError') {
				note.textContent = diagnosticMessage(error.message);
				note.dataset.tone = 'error';
			}
		} finally {
			show();
		}
	});
	return [action, note];
}

// Hours between automatic subscription refreshes, typed by the user (1–720), in the row's note. A
// value out of range or a failed save is reported on the line under it.
function updateInterval(ui, hours, saveP) {
	ui.memory.updateHours = hours;
	const line = ui.feedback();
	const input = h('input', {
		type: 'number', min: 1, max: 720, step: 1, inputmode: 'numeric', value: hours,
		'aria-label': t('更新间隔（小时）'), class: 'ow-hours', 'aria-describedby': line.id, 'data-focus-key': 'update-hours',
	});
	input.addEventListener('change', async () => {
		hush(line);
		const value = Number(input.value);
		if (!Number.isInteger(value) || value < 1 || value > 720) {
			say(line, t('请输入 1 到 720 之间的整数小时'));
			input.value = hours;
			return;
		}
		if (value === hours) return;
		try {
			ui.memory.updateHours = value;
			await saveP({ update_hours: value });
		} catch (e) {
			if (e.name !== 'AbortError') say(line, diagnosticMessage(e.message));
			input.value = hours;
		}
	});
	return h('span', { class: 'ow-interval' }, h('small', {}, t('每')), input, h('small', {}, t('小时')), line);
}

// Upstreams show a short summary; a dialog edits the ordered list and restores the built-in servers.
const presetDNS = {
	domestic: [
		[t('阿里 DoH'), 'https://223.5.5.5/dns-query'], [t('阿里 DoH 备用'), 'https://223.6.6.6/dns-query'],
		[t('腾讯 DoH'), 'https://120.53.53.53/dns-query'], [t('腾讯 DoH 备用'), 'https://1.12.12.12/dns-query'],
		[t('阿里 DoT'), 'tls://223.5.5.5'], [t('腾讯 DoT'), 'tls://1.12.12.12'],
	],
	foreign: [
		['Cloudflare DoH', 'https://1.1.1.1/dns-query'], [t('Cloudflare DoH 备用'), 'https://1.0.0.1/dns-query'],
		['Google DoH', 'https://8.8.8.8/dns-query'], [t('Google DoH 备用'), 'https://8.8.4.4/dns-query'],
		['Quad9 DoH', 'https://9.9.9.9/dns-query'], ['Cloudflare DoT', 'tls://1.1.1.1'], ['Google DoT', 'tls://8.8.8.8'],
	],
};
const builtinDNS = {
	domestic: ['https://223.5.5.5/dns-query', 'https://120.53.53.53/dns-query'],
	foreign: ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query'],
};
function upstreamRow(ui, title, note, kind, list, save) {
	const builtin = builtinDNS[kind];
	const current = list?.length ? list : builtin;
	const named = new Map(presetDNS[kind].map(([name, v]) => [v, name]));
	const host = (v) => named.get(v) || v.replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '');
	const same = current.join(' ') === builtin.join(' ');
	const servers = current.map(host).join(t('、'));
	const summary = same ? t('内置 · {servers}', { servers }) : servers;
	// The servers in order, dragged by their grip or moved with the arrow keys on it; one field adds a
	// common server or the address typed, and marks the common ones already in the list.
	const open = () => {
		let items = [...current];
		const rows = h('div', { class: 'ow-upstreams' });
		const body = h('div', { class: 'ow-stack' });
		const line = ui.feedback(body);
		const listId = 'ow-dns-' + kind + '-choices';
		const input = h('input', {
			type: 'text', class: 'ow-mono', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': listId,
			placeholder: t('输入 https://、tls:// 或 IP，或从常用里选'), 'aria-label': t('添加 DNS 服务器'), spellcheck: 'false', autocomplete: 'off',
		});
		const choices = h('div', { class: 'ow-combo-list', role: 'listbox', id: listId, 'aria-label': t('常用服务器'), hidden: true });
		const opener = h('button', { type: 'button', class: 'ow-combo-toggle', tabindex: '-1', 'aria-label': t('常用服务器') }, icon('chevron', 14, 2));
		let active = -1, options = [];
		const add = (v) => {
			if (!v || items.includes(v)) return false;
			if (items.length >= 4) {
				say(line, t('最多 4 个服务器'), { control: input });
				return false;
			}
			items.push(v);
			render();
			return true;
		};
		// A common server already in the list comes out of it when chosen again.
		const choose = (v) => {
			if (items.includes(v)) items.splice(items.indexOf(v), 1);
			else if (!add(v)) return;
			input.value = '';
			render();
			close();
			input.focus();
		};
		const close = () => {
			choices.hidden = true;
			input.setAttribute('aria-expanded', 'false');
			input.removeAttribute('aria-activedescendant');
			active = -1;
		};
		const show = () => {
			const typed = input.value.trim(), q = typed.toLowerCase();
			options = presetDNS[kind].filter(([name, v]) => !q || name.toLowerCase().includes(q) || v.includes(q)).map(([name, v]) => ({ name, v }));
			if (typed && !named.has(typed)) options.push({ name: t('使用输入的地址'), v: typed });
			choices.replaceChildren(...options.map((o, i) => {
				const on = items.includes(o.v);
				const el = h('div', { class: 'ow-combo-option', role: 'option', id: listId + '-' + i, 'aria-selected': String(on), 'data-active': i === active ? '' : null },
					h('span', {}, h('strong', {}, o.name), h('small', { class: 'ow-mono' }, o.v)), on && icon('check', 16, 2));
				el.addEventListener('pointerdown', (e) => e.preventDefault());
				el.addEventListener('click', () => choose(o.v));
				return el;
			}));
			choices.hidden = !options.length;
			input.setAttribute('aria-expanded', String(!choices.hidden));
			if (active >= 0 && options[active]) input.setAttribute('aria-activedescendant', listId + '-' + active);
			else input.removeAttribute('aria-activedescendant');
		};
		input.addEventListener('input', () => {
			active = -1;
			show();
		});
		input.addEventListener('focus', show);
		input.addEventListener('click', show);
		input.addEventListener('blur', close);
		opener.addEventListener('pointerdown', (e) => e.preventDefault());
		opener.addEventListener('click', () => {
			if (choices.hidden) {
				input.focus();
				show();
			} else close();
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				if (choices.hidden) show();
				active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
				show();
				choices.children[active]?.scrollIntoView({ block: 'nearest' });
			} else if (e.key === 'Enter') {
				e.preventDefault();
				if (active >= 0 && options[active]) choose(options[active].v);
				else if (add(input.value.trim())) {
					input.value = '';
					close();
				}
			} else if (e.key === 'Escape' && !choices.hidden) {
				e.preventDefault();
				e.stopPropagation();
				close();
			}
		});
		const move = (from, to) => {
			if (to < 0 || to >= items.length || from === to) return;
			items.splice(to, 0, items.splice(from, 1)[0]);
			render();
			rows.children[to]?.querySelector('.ow-grip')?.focus();
		};
		let dragging = -1;
		const render = () => {
			rows.replaceChildren(...items.map((v, i) => {
				const name = named.get(v) || v;
				const remove = ui.button('', () => { items.splice(i, 1); render(); }, 'ow-icon-button ow-ghost');
				remove.append(icon('x', 14, 2));
				remove.setAttribute('aria-label', t('移除 {name}', { name }));
				const grip = h('button', { type: 'button', class: 'ow-grip', 'aria-label': t('调整 {name} 的顺序，第 {position} 个；用上下方向键移动', { name, position: i + 1 }) }, icon('grip', 14));
				grip.addEventListener('keydown', (e) => {
					if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
					e.preventDefault();
					move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
				});
				const row = h('div', { class: 'ow-upstream', draggable: 'true' },
					grip,
					h('span', { class: 'ow-muted ow-num' }, String(i + 1)),
					h('span', {}, h('code', {}, v), named.has(v) && h('small', {}, named.get(v))),
					remove);
				row.addEventListener('dragstart', (e) => {
					dragging = i;
					row.classList.add('is-dragging');
					e.dataTransfer.effectAllowed = 'move';
					e.dataTransfer.setData('text/plain', String(i));
				});
				row.addEventListener('dragend', () => {
					dragging = -1;
					row.classList.remove('is-dragging');
				});
				row.addEventListener('dragover', (e) => {
					if (dragging >= 0) e.preventDefault();
				});
				row.addEventListener('drop', (e) => {
					e.preventDefault();
					const from = dragging;
					dragging = -1;
					if (from >= 0) move(from, i);
				});
				return row;
			}));
			if (!items.length) rows.append(h('p', { class: 'ow-muted' }, t('还没有服务器')));
			if (!choices.hidden) show();
		};
		body.append(
			h('div', { class: 'ow-field' }, h('span', { class: 'ow-row' }, t('服务器'), h('small', {}, t('拖动调整顺序'))), rows),
			h('div', { class: 'ow-field' }, h('span', {}, t('添加服务器')), h('div', { class: 'ow-combo' }, input, opener, choices),
				h('small', {}, t('最多 4 个，至少保留 1 个'))),
			line,
			ui.foot(
				ui.button(t('恢复内置'), () => { items = [...builtin]; render(); }, 'ow-text'),
				ui.button(t('取消'), () => d.close()),
				ui.button(t('保存'), async (ev) => {
					if (!items.length) return say(line, t('至少保留 1 个服务器'), { control: ev.currentTarget });
					await save(items);
					d.close();
				}, 'ow-primary')),
		);
		const d = ui.dialog(kind === 'domestic' ? t('国内域名 DNS') : t('其他域名 DNS'), body, { description: kind === 'domestic' ? t('直连解析大陆域名，按顺序使用') : t('解析其他域名，按顺序使用') });
		render();
	};
	const manage = onward(ui, t('管理'), open);
	manage.dataset.focusKey = 'dns:' + kind;
	return h('div', { class: 'ow-kv' }, h('span', { class: 'ow-label' }, h('span', {}, title), h('small', {}, note + ' · ' + summary)), manage);
}
