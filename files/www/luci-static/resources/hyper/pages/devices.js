import { h, icon, segment, attach, emptyState, bytes } from '../dom.js';
import { focusKeys } from './settings.js';
import { t, tn } from '../i18n.js';

const ways = [['@proxy', t('代理')], ['@direct', t('直连')]];
const wayName = Object.fromEntries(ways);
// A device's own way, if it has one; and the way it goes, its own or 新设备默认.
const ownWay = (policy, d) => policy.devices?.find((r) => r.address.toLowerCase() === d.mac.toLowerCase())?.target || '';
export const deviceWay = (policy, d) => ownWay(policy, d) || (policy.default_direct ? '@direct' : '@proxy');
// The router adds up each device's traffic from the viewer's midnight, this long ago.
export const sinceMidnight = () => {
	const now = new Date();
	return now - new Date(now.getFullYear(), now.getMonth(), now.getDate());
};
const seen = (d) => (d.reachability !== 'reachable' ? [t('离线')] : d.today ? tn('今日 {amount}', { amount: h('span', { class: 'ow-device-today' }, bytes(d.today.up + d.today.down)) }) : []);
// The LAN's devices: whether each goes through the proxy, and the way to its connections. A device
// without a choice of its own follows 新设备默认 and says so.
export async function devices(ui) {
	const intent = ui.status.intent,
		policy = intent.policy || {};
	const found = await ui.rpc('devices', { today: sinceMidnight() }).catch(() => ({ unavailable: true, items: [] }));
	const all = found.items || [];
	const fallback = policy.default_direct ? '@direct' : '@proxy';
	const own = (d) => ownWay(policy, d);
	const effective = (d) => deviceWay(policy, d);
	async function choose(d, target) {
		if (target === fallback) target = '';
		if (target === own(d)) return;
		await ui.savePolicy((now) => {
			const way = target === (now.default_direct ? '@direct' : '@proxy') ? '' : target;
			const rest = (now.devices || []).filter((x) => x.address.toLowerCase() !== d.mac.toLowerCase());
			if (way) rest.push({ address: d.mac, target: way });
			return { ...now, devices: rest };
		});
		await ui.refresh();
	}
	const online = all.filter((d) => d.reachability === 'reachable').length;
	const defaults = focusKeys(segment(ui, t('新设备默认'), ways.map(([id, name]) => [id === '@direct' ? 'direct' : 'proxy', name]),
		policy.default_direct ? 'direct' : 'proxy', async (v) => {
			await ui.savePolicy((now) => ({ ...now, default_direct: v === 'direct' }));
			await ui.refresh();
		}, { size: 'sm' }), 'default');
	const head = h('div', { class: 'ow-page-head' },
		h('div', { class: 'ow-page-title' }, h('h1', {}, t('设备')), h('span', { class: 'ow-page-note ow-num' }, t('在线 {online} / {total}', { online, total: all.length }))),
		h('div', { class: 'ow-actions' }, h('span', { class: 'ow-default-label' }, t('新设备默认')), defaults));
	const headLine = ui.feedback(head);
	if (found.unavailable)
		return h('div', { class: 'ow-stack ow-devices-page' }, head, headLine,
			emptyState({ icon: 'alert', title: t('局域网接口尚未就绪'), text: t('路由器还在获取局域网地址'), action: ui.button(t('重新检测'), ui.refresh, 'ow-primary') }));
	const state = (ui.memory.devices ||= { filter: 'all', query: '' });
	const query = h('input', { type: 'search', placeholder: t('搜索名称、IP 或 MAC'), 'aria-label': t('搜索设备'), value: state.query });
	const list = h('div', { class: 'ow-list ow-device-list' });
	const filters = h('div', { class: 'ow-segment ow-sm', role: 'group', 'aria-label': t('设备筛选') });
	// A device's line follows its row through searches and filters.
	const lines = new Map(),
		traffics = new Map();
	function policyControl(d) {
		const name = d.name || d.mac;
		if (own(d)) {
			const seg = focusKeys(segment(ui, t('{name} 的去向', { name }), ways, effective(d), (v) => choose(d, v), { size: 'sm' }), 'device:' + d.mac);
			return seg;
		}
		const trigger = h('button', { type: 'button', class: 'ow-default-way', 'data-focus-key': 'way:' + d.mac }, t('默认 · {way}', { way: wayName[fallback] }), icon('chevron', 12, 2));
		trigger.setAttribute('aria-label', t('{name} 的去向：默认（{way}）', { name, way: wayName[fallback] }));
		return ui.menu(t('{name} 的去向', { name }), () => ways.map(([id, text]) => [id === fallback ? t('{way}（默认）', { way: text }) : t('只让这台设备{way}', { way: text }), () => choose(d, id), { checked: id === fallback }]), { trigger });
	}
	function row(d) {
		const reachable = d.reachability === 'reachable';
		const go = ui.button('', () => ui.go('connections', 'device:' + (d.addresses[0] || d.mac)), 'ow-icon-button ow-sm ow-ghost');
		go.append(icon('right', 14, 2));
		go.setAttribute('aria-label', t('查看 {name} 的连接', { name: d.name || d.mac }));
		go.dataset.focusKey = 'records:' + d.mac;
		const traffic = h('small', { class: 'ow-device-seen' }, seen(d));
		traffics.set(d.mac, traffic);
		const item = h('div', { class: 'ow-device-row' },
			h('span', { class: 'ow-dot' + (reachable ? ' good' : ''), 'aria-label': reachable ? t('在线') : t('离线'), role: 'img' }),
			h('strong', { class: 'ow-device-name' }, d.name || d.mac),
			h('small', { class: 'ow-mono ow-device-address' }, d.addresses.join(' · ') || d.mac),
			traffic,
			h('span', { class: 'ow-device-way' }, policyControl(d)),
			go);
		if (!lines.has(d.mac)) lines.set(d.mac, ui.feedback());
		return h('div', { class: 'ow-device' }, item, attach(item, lines.get(d.mac)));
	}
	function draw() {
		const q = state.query.trim().toLowerCase();
		const visible = all.filter((d) => {
			const direct = effective(d) === '@direct';
			return (!q || [d.name, d.mac, ...d.addresses].join(' ').toLowerCase().includes(q)) &&
				(state.filter === 'all' || (state.filter === 'online' && d.reachability === 'reachable') ||
					(state.filter === 'direct' && direct) || (state.filter === 'proxy' && !direct));
		});
		for (const b of filters.children) b.setAttribute('aria-pressed', String(b.dataset.value === state.filter));
		list.replaceChildren(...visible.map(row));
		if (!visible.length)
			list.replaceChildren(all.length
				? emptyState({ icon: 'search', title: t('没有匹配的设备'), text: t('换个名称、IP 或筛选再试'), flat: true })
				: emptyState({ icon: 'monitor', title: t('还没有局域网设备'), text: t('设备接入路由器后显示在这里'), flat: true }));
	}
	for (const [id, text] of [['all', t('全部')], ['online', t('在线')], ['proxy', t('代理')], ['direct', t('直连')]]) {
		const b = ui.button(text, () => {
			state.filter = id;
			draw();
		});
		b.dataset.value = id;
		filters.append(b);
	}
	query.addEventListener('input', () => {
		state.query = query.value;
		draw();
	});
	draw();
	ui.poll(async () => {
		const now = await ui.rpc('device_traffic', { today: sinceMidnight() }).catch(() => null);
		if (!now?.counted) return;
		for (const d of all) {
			d.today = now.devices?.[d.mac] || { up: 0, down: 0 };
			traffics.get(d.mac)?.replaceChildren(...seen(d));
		}
	}, 10000);
	return h('div', { class: 'ow-stack ow-devices-page' }, head, headLine,
		h('div', { class: 'ow-toolbar' }, filters, h('label', { class: 'ow-search ow-device-search' }, icon('search', 14), query)),
		list,
		h('p', { class: 'ow-muted ow-page-foot' }, t('没有单独设置的设备跟随「新设备默认」；点「默认 · {way}」可以给这台设备单独设置', { way: wayName[fallback] })),
		found.hardware_offload ? h('p', { class: 'ow-muted ow-page-foot' }, t('防火墙开启了硬件流量分载，部分路由器上直连流量统计不全')) : null);
}
