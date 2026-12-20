// Deterministic rpcd replies for exercising presentation states without a router: a router signed
// in to a Hyper account (or not, with signedOut), its synced lines and the account service's
// replies. fixture(empty, preparing) or fixture({ signedOut, preparing }).
export function fixture(empty = false, preparing = false) {
	if (empty && typeof empty === 'object') ({ signedOut: empty = false, preparing = false } = empty);
	let signedIn = !empty;
	const now = Date.now();
	const id = (n) => 'node:' + String(n).padStart(32, '0');
	// Named, coded and placed as the router reads the clients' profile (JP 01, country JP, city
	// Tokyo); Japan has two nodes, one line; ZZ is the line without a country.
	const nodes = [['JP 01', 'JP', 'Tokyo'], ['JP 02', 'JP', 'Tokyo'], ['HK 01', 'HK', 'Hong Kong'], ['SG 01', 'SG', 'Singapore'], ['KR 01', 'KR', 'Seoul'],
		['US 01', 'US', 'Los Angeles'], ['DE 01', 'DE', 'Frankfurt'], ['ZZ 01', 'ZZ', '']].map(([name, country, city], i) => ({
		name,
		country,
		city,
		id: id(i + 1),
		protocol: i < 2 ? 'naive' : 'anytls',
		tcp_probe: i !== 1,
	}));
	const groups = [
		{ id: 'group:watch', name: 'Hyper', kind: 'selector', members: nodes.map((n) => n.id) },
		{ id: 'group:domestic', name: 'Domestic', kind: 'selector', members: ['@direct', nodes[0].id] },
	];
	// The account's lines, as the router keeps them (internal/subscription hyper.go).
	const sources = [{
		source: 'hyper', name: 'Hyper', kind: 'hyper', format: 'hyper', ready: true, epoch: 1, generation: 1,
		node_count: nodes.length, group_count: 1, rule_count: 3, updated_at: new Date(now - 3600e3).toISOString(),
	}];
	if (empty) sources.length = 0;
	// Custom rules as the policy keeps them: a match, a target, and an optional note or off switch.
	// The second matches one long name, which has to wrap in the rules page's narrow column.
	const customRules = [
		{ id: 'rule-1', match: { domain_suffix: ['example.com', 'example.net'] }, target: '@direct', note: '工作网站' },
		{ id: 'rule-2', match: { domain: ['mediaassetsdeliverynetworkforstreamingvideosegments.edgecachenodesacrosstheasiapacificregion.originshieldtier.cdn.example.org'] }, target: 'group:watch' },
		{ id: 'rule-3', match: { ip_cidr: ['192.0.2.0/24'] }, target: '@reject', enabled: false },
	];
	const saved = { revision: 5, mode: 'smart', enabled: !empty, source: empty ? '' : 'hyper', policy: empty ? {} : { rules: customRules }, choices: {} };
	const kernel = { target: 'arm64', selected: preparing ? '' : 'hyper-v0.1.3', trust_ready: false };
	if (preparing) kernel.bootstrap = {id:'initial', action:'kernel/bootstrap', stage:'running'};
	const installs = [];
	const probes = { url: {}, tcp: {} };
	const controls = { holdProbe: false, longRefresh: false, phase: null, loginPlans: 1, failRefresh: false,
		// Each device's traffic since the viewer's midnight, up and down; whether fw4 offloads in hardware.
		deviceTraffic: { '02:00:00:01:00:01': [0.3 * 2 ** 30, 6.5 * 2 ** 30], '02:00:00:01:00:02': [0, 0] },
		hardwareOffload: false,
		// The built-in provider list (assets providers.json); providersFail makes reading it fail.
		providers: [
			{ name: '示例服务商', url: 'https://platform.example', logo: '' },
			{ name: 'Hyper 演示', url: 'https://demo.example', logo: '' },
		],
		providersFail: false,
		// What status.repair offers, and which repairs ran.
		repair: null, repairs: [],
		// What status.exit reports: undefined follows the phase, null leaves it out.
		exit: undefined };
	let pendingProbe;
	const refreshTasks = new Set();
	const reads = [];
	// What each refresh was asked: the source, the file's text, the routing choice and confirmation.
	const refreshes = [];
	// Updates a refresh reviewed that still wait for a confirmation, by source.
	const reviews = new Map();
	let maxRefreshTasks = 0;
	const choices = {},
		tasks = new Map(),
		trace = [];
	let serial = 0,
		logs = [
			{ time: Date.now(), source: 'service', level: 'warn', message: 'conflict_services_stopped', detail: 'openclash, passwall2' },
			{ time: Date.now(), source: 'service', level: 'info', message: 'running' },
			{ time: Date.now(), source: 'kernel', level: 'warn', message: 'local_core_unavailable' },
			{ time: Date.now(), source: 'core', level: 'error', message: 'network_unreachable', count: 3 },
			// The core's own words, redacted (records.go coreDetail), and a refresh runJob logs as held.
			{ time: Date.now(), source: 'core', level: 'warn', message: 'core_diagnostic', detail: 'tcp keepalive not supported on <addr>' },
			{ time: Date.now(), source: 'task', level: 'info', message: 'subscription_write/refresh held 0123456789abcdef01234567 confirmation_required' },
		],
		connections = [
			{
				id: 'c',
				created_at: Date.now(),
				device: '192.168.1.23',
				destination: 'media.example:443',
				chain: [nodes[0].id, 'group:watch'],
				outbound: nodes[0].id,
				network: 'tcp',
				rule: 'DomainSuffix,media.example',
				result: 'traffic_observed',
				download: 412 * 2 ** 20,
				upload: 3.1 * 2 ** 20,
			},
			// The router's rules: a mainland name the proxy must carry, a mainland name, and QUIC
			// that would leave through the proxy, refused (router config.go).
			{
				id: 'c-play', created_at: Date.now(), device: '192.168.1.31', destination: 'play.googleapis.cn:443',
				chain: [nodes[1].id, 'group:watch'], outbound: nodes[1].id, network: 'tcp',
				rule: 'RuleSet,hyper-cn-proxied', result: 'traffic_observed', download: 86 * 2 ** 10, upload: 4 * 2 ** 10,
			},
			{
				id: 'c-cn', created_at: Date.now(), device: '192.168.1.31', destination: 'www.baidu.com:443',
				chain: ['@direct'], outbound: '@direct', network: 'tcp', rule: 'RuleSet,hyper-dns-cn', result: 'traffic_observed',
				upload: 2 * 2 ** 20,
			},
			{
				id: 'c-quic', created_at: Date.now(), device: '192.168.1.23', destination: 'video.example:443',
				chain: ['@reject'], outbound: '@reject', network: 'udp', result: 'routed',
				rule: 'AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((RULE-SET,hyper-dns-cn))),(NOT,((RULE-SET,hyper-ip-cn,no-resolve))))',
			},
		];
	// controls.log(entry) adds a newer log entry, as the router would.
	controls.log = (entry) => { logs = [entry, ...logs]; };
	// controls.grow(bytes) lets the first connection carry more, as the core reports it.
	controls.grow = (bytes) => { connections[0] = { ...connections[0], download: connections[0].download + bytes }; };
	// controls.saveElsewhere() changes a setting as another browser would; the pages redraw for it,
	// while a node picked (a new revision alone) they follow in place.
	controls.saveElsewhere = () => {
		saved.policy = { ...saved.policy, elsewhere: (saved.policy.elsewhere || 0) + 1 };
		saved.revision++;
	};
	// controls.addNodes(n) gives the first subscription n more nodes in 香港, all in 流媒体.
	controls.addNodes = (n) => {
		for (let i = 0; i < n; i++) {
			const node = { name: '香港 ' + String(i + 2).padStart(2, '0'), id: id(100 + i), protocol: 'trojan', tcp_probe: true };
			nodes.push(node);
			groups[0].members.push(node.id);
		}
		sources[0].node_count = nodes.length;
		sources[0].generation++;
	};
	let prefs = {
		method: 'tproxy',
		dns: true,
		// The helper reads the region back with the mainland switch of earlier pages.
		region_bypass: 'off',
		bypass_cn: false,
		ipv6: false,
		update_hours: 6,
		enabled: false,
		networks: ['lan'],
		fail_open: true,
		router_self: true,
		auto_check: true,
		auto_update: false,
		log_level: 'warning',
		dns_domestic: ['https://223.5.5.5/dns-query', '119.29.29.29'],
		dns_foreign: ['https://1.1.1.1/dns-query', 'tls://dns.google'],
	};
	// A start goes through starting: the first status read after it reports starting, and so does
	// every read while controls.holdStart is set. From that first read the router confirms the
	// start for 3 seconds, and reports the seconds left as it does.
	// A stop goes through releasing while controls.holdStop is set.
	let starting = false,
		startSeen = false,
		confirmUntil = 0,
		releasing = false;
	const phase = () =>
			controls.phase || (releasing ? 'releasing'
				: saved.enabled && saved.mode !== 'direct' ? (starting ? 'starting' : 'running') : 'direct'),
		activeSince = Date.now() - 86400000;
	const updates = new Map();
	const job = (result) => {
		const task = 'job-' + ++serial;
		tasks.set(task, { stage: 'done', result });
		return { task };
	};
	// The Hyper service, as the router relays it (subscription_write api).
	const day = 86400e3;
	const checkins = new Set([1, 2, 3, 4, 5, 6].map((n) => new Date(now - n * day).toISOString().slice(0, 10)));
	const service = {
		'GET /v1/public/user/info': { nickname: 'Astra345', email: 'astra345@gmail.com', refer_code: 'ASTRA345', balance: 1200, commission: 300 },
		'GET /v1/public/user/subscribe': { list: [{
			id: 7, subscribe: { name: { 'zh-CN': '年度会员', 'en-US': 'Annual' }, device_limit: 5 },
			traffic: 0, upload: 5e9, download: 37e9, expire_time: now + 366 * day - 3600e3, start_time: now - 30 * day,
		}] },
		'GET /v1/public/user/devices': { list: [
			{ id: 1, current: true, name: 'OpenWrt', platform: 'OpenWrt', ip: '香港', online: true, last_login_at: now - 600e3 },
			{ id: 2, device_name: 'iPhone', platform: 'iOS', last_login_at: now - 6 * day, online: false, updated_at: now - 5 * day },
			{ id: 3, name: '23116PN5BC', platform: 'Android', ip: '香港', online: false, updated_at: now - 5 * day },
		] },
		'GET /v1/common/site/config': { site: { host: 'https://www.hypervpn.app', site_name: 'Hyper VPN' }, currency: { currency_unit: 'CNY', currency_symbol: '¥' } },
		'GET /v1/public/user/affiliate/count': { registers: 3, total_commission: 300 },
		'GET /v1/public/announcement/list': { announcements: [
			{ id: 1, read: false, title: { 'zh-CN': '部分线路维护通知', 'en-US': 'Maintenance on some lines' }, created_at: now - 2 * day,
				content: { 'zh-CN': '尊敬的 Hyper 用户：\n\n为提升连接稳定性与访问速度，我们将对部分香港、日本线路进行维护升级。\n\n维护期间，相关线路可能出现短暂断开或连接延迟，其他地区线路可正常使用。\n\nHyper 团队', 'en-US': 'Dear Hyper user,\n\nWe will upgrade some Hong Kong and Japan lines.\n\nThe Hyper team' } },
			{ id: 2, read: true, title: { 'zh-CN': '新增日本与新加坡高速线路', 'en-US': 'New lines in Japan and Singapore' }, created_at: now - 4 * day, content: { 'zh-CN': '新增线路已上线。', 'en-US': 'The new lines are live.' } },
			{ id: 3, read: true, title: { 'zh-CN': 'Hyper 2.0 版本更新公告', 'en-US': 'Hyper 2.0 is out' }, created_at: now - 6 * day, content: { 'zh-CN': '全新界面。', 'en-US': 'A new look.' } },
		] },
		'GET /v1/public/subscribe/list': { list: [
			{ id: 1, name: '{"en-US":"Basic","zh-CN":"Basic"}', unit_time: 'Day', unit_price: 0, sell: true, show: true,
				description: '{"zh-CN":"无限流量\\n全球接入\\n多种加密\\n专人服务\\nIP 托管\\n3 台设备\\n200 Mbps+ 带宽保障","en-US":"Unlimited data\\nGlobal access\\nMultiple ciphers\\nPersonal support\\nIP hosting\\n3 devices\\n200 Mbps+ bandwidth"}',
				discount: [{ quantity: 30, original_price: 999, sell_price: 999, recommend: false }, { quantity: 90, original_price: 2499, sell_price: 2499, recommend: false }, { quantity: 365, original_price: 7999, sell_price: 7999, recommend: true }] },
		], units: { amount_scale: 100, currency_symbol: '¥', currency_unit: 'CNY' } },
		'POST /v1/public/announcement/read': {},
		'PUT /v1/public/user/profile': {},
		'PUT /v1/public/user/device/kick_offline': {},
	};
	const checkinStatus = () => {
		const today = new Date().toISOString().slice(0, 10);
		const monday = new Date(now - ((new Date().getDay() + 6) % 7) * day);
		const week = Array.from({ length: 7 }, (_, i) => {
			const date = new Date(monday.getTime() + i * day).toISOString().slice(0, 10);
			return { date, checked_in: checkins.has(date) };
		});
		return { enabled: true, today, checked_in_today: checkins.has(today), streak: 6, total_days: checkins.size, reward_seconds: day / 1000, week };
	};
	function hyperRpc(m, r) {
		if (m === 'subscription_read') {
			if (r.action === 'account') return { ok: true, data: signedIn ? { signed_in: true, email: 'astra345@gmail.com' } : { signed_in: false } };
			if (r.action === 'checkin_status') return { ok: true, data: { result: true, dates: [...checkins] } };
			if (r.action === 'catalog') return { ok: true, data: { items: [
				{ key: '流媒体', policy: 'PROXY', server_enabled: true, entries: 1200, enabled: true },
				{ key: '游戏', policy: 'DIRECT', server_enabled: true, entries: 400, enabled: false },
				{ key: '广告拦截', policy: 'REJECT', server_enabled: false, entries: 9000, enabled: false },
			] } };
			if (r.action === 'list' && !signedIn) return { ok: true, data: [] };
		}
		if (m !== 'subscription_write') return null;
		if (r.action === 'api') {
			const key = (r.args.api_method || 'GET') + ' ' + r.args.path;
			if (key === 'GET /v1/public/user/check_in') return job({ ok: true, data: { ok: true, status: 200, data: checkinStatus() } });
			if (key === 'POST /v1/public/user/check_in') {
				checkins.add(new Date().toISOString().slice(0, 10));
				return job({ ok: true, data: { ok: true, status: 200, data: { granted: true, reward_seconds: 86400, status: checkinStatus() } } });
			}
			if (key === 'GET /v1/public/portal/subscribe') return job({ ok: true, data: { ok: true, status: 200, data: service['GET /v1/public/subscribe/list'] } });
			if (!signedIn && key !== 'GET /v1/common/site/config') return job({ ok: true, data: { ok: false, status: 401, error: 'not_signed_in' } });
			const data = service[key];
			return job(data ? { ok: true, data: { ok: true, status: 200, code: 200, data } } : { ok: true, data: { ok: false, status: 404, error: 'api_unavailable' } });
		}
		if (r.action === 'send_code') return job({ ok: true, data: { result: true } });
		if (r.action === 'login' && r.args.code) {
			signedIn = true;
			return job({ ok: true, data: { result: true } });
		}
		if (r.action === 'logout') {
			signedIn = false;
			return job({ ok: true, data: { result: true } });
		}
		if (r.action === 'checkin') return job({ ok: true, data: { result: true, dates: [...checkins] } });
		if (r.action === 'rule_toggle') return job({ ok: true, data: { result: true } });
		return null;
	}
	async function rpc(m, r = {}) {
		trace.push(m);
		// controls.fail = { method: 'router error' } makes that call fail as rpcd reports it.
		if (controls.fail?.[m]) throw Error(controls.fail[m]);
		const hyper = hyperRpc(m, r);
		if (hyper) return hyper;
		switch (m) {
			case 'status': {
				if (startSeen && !controls.holdStart) starting = false;
				startSeen = starting;
				if (!controls.holdStop) releasing = false;
				if (starting && !confirmUntil) confirmUntil = Date.now() + 3000;
				const left = phase() === 'starting' && confirmUntil ? Math.ceil((confirmUntil - Date.now()) / 1000) : 0;
				return {
					saved, phase: phase(), running_since: activeSince,
					...(left > 0 ? { confirmation_seconds: left } : {}),
					...(controls.problem ? { error: controls.problem } : {}),
					...(controls.repair ? { repair: controls.repair } : {}),
					// The exit hyperd looked up: through the proxy while it runs, else the router's own.
					...(controls.exit !== null ? { exit: controls.exit || (phase() === 'running'
						? { ip: '203.0.113.8', country: 'HK', via: 'proxy' }
						: { ip: '198.51.100.23', country: 'CN', via: 'direct' }) } : {}),
				};
			}
			case 'providers':
				if (controls.providersFail) {
					const task = 'job-' + ++serial;
					tasks.set(task, { stage: 'failed', error: 'provider list unavailable' });
					return { task };
				}
				// controls.holdProviders keeps the list coming until controls.releaseProviders().
				if (controls.holdProviders) {
					controls.holdProviders = false;
					const held = job({ providers: controls.providers });
					const done = tasks.get(held.task);
					tasks.set(held.task, { stage: 'running' });
					controls.releaseProviders = () => tasks.set(held.task, done);
					return held;
				}
				return job({ providers: controls.providers });
			case 'rule_test': {
				// The router's order: custom rules, the subscription's sets, the mainland lists, then
				// the default route (router config.go); a lookup the way set_match answers it.
				const q = String(r.query || '').trim().toLowerCase();
				if (!q || /[\s/:@*+,]/.test(q)) throw Error('invalid_set_query');
				const ip = /^[\d.]+$/.test(q);
				const steps = [];
				for (const [i, rule] of (saved.policy?.rules || []).entries()) {
					const m = rule.match || {}, off = rule.enabled === false;
					const hit = !off && ((m.domain || []).includes(q) || (m.domain_suffix || []).some((d) => q === d || q.endsWith('.' + d)) ||
						(ip && (m.ip_cidr || []).some((c) => q.startsWith(c.split('/')[0].split('.').slice(0, 3).join('.') + '.'))));
					// A rule for one device needs the connection's source: a lookup skips it.
					const sourced = !!m.source_ip_cidr;
					steps.push({ kind: 'custom', index: i + 1, id: rule.id, target: rule.target, matched: hit && !sourced, ...(sourced ? { skipped: 'source' } : {}) });
				}
				const sets = [['Streaming', /stream/i, 'group:watch'], ['Domestic', /^$/, '@direct'],
					['hyper-dns-cn', /(\.cn|baidu\.com)$/, '@direct'], ['hyper-ip-cn', /^$/, '@direct']];
				for (const [i, [set, re, target]] of sets.entries())
					steps.push({ kind: 'rule', index: i + 1, set, target, matched: re.test(q) });
				steps.push({ kind: 'final', rule: 'MATCH,group:watch', target: 'group:watch', matched: true });
				const matched = steps.findIndex((x) => x.matched);
				return { query: q, kind: ip ? 'ip' : 'domain', mode: saved.mode, steps: steps.slice(0, matched + 1), matched, target: steps[matched].target };
			}
			case 'repair':
				controls.repairs.push(r.action);
				controls.repair = null;
				delete controls.problem;
				controls.phase = null;
				return job(r.action === 'rules' ? { repaired: true } : null);
			case 'source_url':
				return { ok: true, data: { url: 'https://fixture.invalid/current' } };
			case 'subscription_read': {
				const action = r.action;
				reads.push(action);
				if (action === 'list') return { ok: true, data: sources };
				// The mainland domain list holds .cn and baidu.com names; the subscription's sets stream ones.
				if (action === 'set_match')
					return { ok: true, data: { matched: (r.args.rule_set === '@hyper-geosite-cn' ? /(\.cn|baidu\.com)$/ : /stream/i).test(r.args.query) } };
				if (action === 'agents') return { ok: true, data: ['clash', 'sing-box', 'Hyper'] };
				if (action === 'profile')
					return {
						ok: true,
						data: {
							source: saved.source,
							format: 'clash',
							nodes,
							groups,
							rules: [],
							local: false,
							final: groups[0].id,
						},
					};
				if (action === 'status') return { ok: true, data: sources.find((s) => s.source === r.args.source) };
                if (action === 'rules') {
                    // The subscription's own sets, then its GEOSITE,CN and GEOIP,CN rules, which name the
                    // plugin's mainland lists by their tags.
                    const tags = ['Streaming', 'Domestic', '@hyper-geosite-cn', '@hyper-geoip-cn'];
					const items = tags.filter(tag => !r.args.rule_set || tag === r.args.rule_set)
						.map(tag => ({match:tag.startsWith('@') ? {clash:'RULE-SET,' + tag} : {rule_set:tag},rule_set:tag,target:'@direct'}));
					const sets = Object.fromEntries(tags.map(tag => [tag,1])),
						own = Object.fromEntries(tags.slice(0, 2).map(tag => [tag,1]));
					return {ok:true,data:{items,total:items.length,positions:items.map(row => tags.indexOf(row.rule_set)+1),sets,entries:own,binary:own}};
				}
				const rows =
					action === 'nodes'
						? nodes
						: action === 'groups'
							? groups
							: [];
				return {
					ok: true,
					data: {
						items: rows.slice(r.args.offset || 0, (r.args.offset || 0) + (r.args.limit || 50)),
						total: rows.length,
					},
				};
			}
			case 'subscription_write':
				if (r.action === 'site') return job({ok:true,data:{name:'本地服务商'}});
				if (r.action === 'login') {
					const plans = Array.from({length:controls.loginPlans}, (_, i) => ({id:i+1, usable:true, planName:'测试套餐 '+(i+1)}));
					const ids = plans.map(p=>'account-plan-'+p.id);
					for(const [i,plan] of plans.entries()) {
						if(!sources.some(s=>s.source===ids[i])) sources.push({source:ids[i],name:plan.planName,kind:'platform',ready:false});
					}
					return job({ok:true,data:{site:{name:'本地服务商'}, plans, sources:ids}});
				}
				if (r.action === 'configure') {
					controls.configured = r.args.config;
					// Unnamed, a link takes its host for a name until its own title arrives.
					const { id, kind, name, url } = r.args.config;
					sources.push({ source: id, kind, name: name || (url ? new URL(url).hostname : ''), ready: false });
				}
				// The helper decodes requests strictly. A routing choice is no preference: it comes
				// with the refresh read with it, and is saved with the update that applies.
				if (r.action === 'preferences' && 'rules' in (r.args.preferences || {})) {
					const refused = job({});
					tasks.set(refused.task, {stage:'failed', error:'invalid_request'});
					return refused;
				}
				if (r.action === 'refresh') {
					refreshes.push(r.args);
					// controls.holdRefresh keeps the next refresh running until controls.release(code) fails it.
					if (controls.holdRefresh) {
						controls.holdRefresh = false;
						const held = job({});
						tasks.set(held.task, {stage:'running'});
						controls.release = (code) => { tasks.set(held.task, {stage:'failed', error:code}); };
						return held;
					}
					if(controls.failRefresh) {
						controls.failRefresh = false;
						const failed = job({});
						tasks.set(failed.task, {stage:'failed',error:'subscription_request_failed'});
						return failed;
					}
					// controls.blockConfirmed: the version confirmed is still one the router cannot use.
					if (controls.blockConfirmed && r.args.confirm) {
						controls.blockConfirmed = false;
						return job({ok:true,data:{decision:'blocked',notices:[{code:'routing_disappeared'}]}});
					}
					// The built-in rules lack the subscription's REJECT rule: switching to them asks first.
					const routed = sources.find(s => s.source === r.args.source);
					if (r.args.rules !== undefined && r.args.rules !== (routed?.rules || '') && r.args.confirm !== 'routing') {
						return job({ok:true,data:{decision:'confirmation_required',confirmation_id:'routing',notices:[{code:'rejection_removed',dangerous:true}]}});
					}
					// Refreshed by the administrator, a pending update opens its review, which clears it from
					// the record. A version the router cannot use is shown once; a change asks again at
					// every refresh until a confirmation applies it.
					const pendingRow = sources.find(s => s.source === r.args.source && s.pending_update);
					if (pendingRow && !r.args.confirm) {
						reviews.set(pendingRow.source, pendingRow.pending_update);
						delete pendingRow.pending_update;
					}
					const reviewed = !r.args.confirm && reviews.get(r.args.source);
					if (reviewed) {
						const notices = reviewed.notices.map(code => ({code, dangerous:code === 'rejection_removed'}));
						if (reviewed.code === 'update_blocked') {
							reviews.delete(r.args.source);
							return job({ok:true,data:{decision:'blocked',notices}});
						}
						// What the waiting version changes, compared with the one in use.
						const changes = {added:[{name:'日本 05'},{name:'韩国 01'}], removed:[{name:'美国 03'}], affected_groups:['group:watch'], missing_active_targets:[]};
						return job({ok:true,data:{decision:'confirmation_required',confirmation_id:'pending-update',notices,changes}});
					}
					if (r.args.confirm === 'pending-update') reviews.delete(r.args.source);
					if (controls.partialReview && !r.args.confirm) {
						return job({ok:true,data:{decision:'confirmation_required',retains_routing:true,confirmation_id:'keep-rest',notices:[
							{code:'mihomo_unsupported_rule_set',at:'Streaming',resource:'SRS'},
                            {code:'rule_provider_reference_unavailable',at:'rule 1 · Streaming',dangerous:true},
						]}});
					}
					if (r.args.confirm === 'keep-rest') controls.partialReview = false;
					if (controls.providerFailure) {
						const code = controls.providerFailure;
						controls.providerFailure = false;
						const failed = job({});
						const provider = {code, kind:'rule', file:'geosite-cn.mrs'};
						const row = sources.find(s => s.source === r.args.source);
						if (row) { row.last_provider = provider; row.last_failure = provider.code; }
						tasks.set(failed.task, {stage:'failed', error:provider.code, result:{ok:false,error:provider.code,provider}});
						return failed;
					}
					if (controls.longRefresh) {
						controls.longRefresh = false;
						return job({ ok: true, data: { decision: 'blocked', notices: Array.from({ length: 24 }, (_, i) => ({
							at: '测试节点 ' + (i+1), code: 'subconv_unsupported_rule',
						})) } });
					}
					const row = sources.find(s => s.source === r.args.source);
					if (row) {
						row.ready = true;delete row.last_failure;delete row.last_provider;
						if (r.args.rules !== undefined) row.rules = r.args.rules;
						if (!saved.source) saved.source = row.source;
						if (row.kind === 'platform') row.notices = [{code:'platform_routing_warnings', at:'STATIC_REJECT=2,NO_GROUP_NODES=3'}];
					}
					const accepted = job({ ok: true, data: { decision: 'ready', node_count: 1, notices:row?.notices } });
					refreshTasks.add(accepted.task);
					maxRefreshTasks = Math.max(maxRefreshTasks, refreshTasks.size);
					return accepted;
				}
				return job({ ok: true, data: {} });
			case 'environment':
				return { firewall4: true, firewall_backend: 'fw4', firewall_engine: 'nftables', firewall_version: '1.1.1', firewall_tproxy: true, firewall_tun: true, free_bytes: 128e6, ...controls.environment };
			case 'network_preferences':
				return prefs;
			case 'save_network':
				// The router lays the fields sent over the ones it has.
				controls.network = r.args;
				prefs = { ...prefs, ...r.args };
				return job({});
			// Today's traffic counts from the viewer's midnight, which the page says how long ago was.
			case 'devices': {
				const day = (mac) => (r.today > 0 && r.today <= 864e5 ? { up: controls.deviceTraffic[mac][0], down: controls.deviceTraffic[mac][1] } : undefined);
				return {
					hardware_offload: controls.hardwareOffload || undefined,
					items: [
						{
							mac: '02:00:00:01:00:01',
							name: '客厅电视',
							addresses: ['192.168.1.23'],
							reachability: 'reachable',
							today: day('02:00:00:01:00:01'),
						},
						{
							mac: '02:00:00:01:00:02',
							name: '工作电脑',
							addresses: ['192.168.1.31'],
							reachability: 'reachable',
							today: day('02:00:00:01:00:02'),
						},
					],
				};
			}
			case 'device_traffic':
				if (!(r.today > 0 && r.today <= 864e5)) return { counted: false };
				return { counted: true, devices: Object.fromEntries(Object.entries(controls.deviceTraffic).map(([mac, [up, down]]) => [mac, { up, down }])) };
			case 'kernel_read':
				return r.action === 'status' ? kernel : job([
					{ tag: 'hyper-v0.1.4', prerelease: false, installable: true, asset: 'mihomo-0.1.4-linux-arm64.tar.gz' },
					{ tag: 'v0.0.0-alpha.2ca4a53', prerelease: true, installable: true, asset: 'mihomo-linux-arm64-alpha-2ca4a53.gz' },
					{ tag: 'v0.1.5-rc1', prerelease: true, installable: false },
				]);
			case 'kernel_write':
				if (controls.kernelInstallError) throw Error(controls.kernelInstallError);
				installs.push(r.args);
				kernel.mode = r.args.mode;
				kernel.selected = r.args.tag;
				return job({ selected: kernel.selected });
			case 'conflicts':
				if (controls.conflicts) return controls.conflicts;
				// A fresh router often still runs the plugin it replaces.
				return empty
					? { blocked: true, resources: [
						{ kind: 'nft', name: 'inet table openclash', service: 'openclash' },
						{ kind: 'service', name: 'openclash', service: 'openclash' },
					] }
					: { resources: [], blocked: false };
			case 'rule_hits':
				// The core counts the mainland list's hits under the built-in set's name.
				return { Streaming: { count: 3, last: Date.now() }, 'hyper-dns-cn': { count: 2, last: Date.now() } };
			case 'traffic':
				return {
					available: true,
					up_bytes: 7e8,
					down_bytes: 17.9e9,
					up_bytes_per_second: 2.1e6,
					down_bytes_per_second: 38.2e6,
				};
			case 'health_check':
				return job({
					core: { ok: true, delay_ms: 1 },
					dns: { ok: true, delay_ms: 4 },
					baidu: { ok: true, delay_ms: 32 },
					netease: { ok: true, delay_ms: 41 },
					google: { ok: true, delay_ms: 138 },
					youtube: { ok: true, delay_ms: 152 },
					github: { ok: false, delay_ms: 5000 },
				});
			case 'groups':
				return choices;
			case 'latencies':
				return probes[r.method || 'url'];
			case 'test_nodes': {
				if (controls.holdProbe) {
					controls.holdProbe = false;
					pendingProbe = job({}).task;
					tasks.set(pendingProbe, { stage: 'running' });
					// controls.answer() lets the held batch's next node answer, as results come in one by one.
					const waiting = [...r.args.nodes];
					controls.answer = () => {
						const id = waiting.shift();
						if (id) probes[r.method][id] = { node: id, latency: { measured_at: Math.floor(Date.now() / 1000), delay_ms: 64 } };
					};
					return {task: pendingProbe};
				}
				for (const id of r.args.nodes) {
					const node = nodes.find(n => n.id === id);
					if (!node || (r.method === 'tcp' && !node.tcp_probe)) throw Error('Invalid fixture probe target');
					// The router stamps a measurement in seconds.
					probes[r.method][id] = {node: id, latency: { measured_at: Math.floor(Date.now() / 1000), delay_ms: r.method === 'tcp' ? 12 : 87 }};
				}
				return job({});
			}
			case 'cancel_tests':
				if (pendingProbe) {
					tasks.set(pendingProbe, { stage: 'failed', error: 'context canceled' });
					pendingProbe = null;
				}
				return { cancelled: true };
			case 'live_groups':
				return { items: groups.map((g) => ({ tag: g.id, selected: choices[g.id]?.saved || g.members[0] })) };
			case 'select_node':
				// The router keeps the choice with the settings and bumps their revision.
				saved.choices = { ...saved.choices, [saved.source]: { ...saved.choices?.[saved.source], [r.group]: r.node } };
				choices[r.group] = {
					state: phase() === 'running' ? 'applied' : 'saved',
					saved: r.node,
					applied: phase() === 'running' ? r.node : '',
				};
				break;
			case 'start':
				if (r.revision !== undefined && r.revision !== saved.revision) throw Error('configuration revision changed');
				saved.enabled = true;
				starting = true;
				startSeen = false;
				confirmUntil = 0;
				break;
			case 'stop':
				// The router refuses a change made against a revision that is no longer current.
				if (r.revision !== saved.revision) throw Error('configuration revision changed');
				saved.enabled = false;
				starting = false;
				releasing = !!controls.holdStop;
				break;
			case 'policy':
				if (r.revision !== saved.revision) throw Error('configuration revision changed');
				saved.policy = r.policy;
				break;
			case 'save_rules':
				if (r.revision !== saved.revision) throw Error('configuration revision changed');
				saved.policy.rules = r.args;
				break;
			case 'source':
				if (r.revision !== saved.revision) throw Error('configuration revision changed');
				probes.url = {};
				probes.tcp = {};
				saved.source = r.source;
				break;
			case 'mode':
				if (r.revision !== saved.revision) throw Error('configuration revision changed');
				saved.mode = r.mode;
				break;
			case 'custom_rules':
				return { items: saved.policy.rules || [] };
			// Each list comes whole in one read, up to 512 records; logs take no filters.
			case 'logs':
				return { items: logs.slice(r.offset || 0, (r.offset || 0) + Math.min(r.limit || 100, 512)) };
			case 'connections':
				return { items: connections.slice(r.offset || 0, (r.offset || 0) + Math.min(r.limit || 100, 512)) };
			case 'clear':
				if (r.page === 'logs') logs = [];
				else connections = [];
				return { cleared: true };
			// The plugin's own update (package-update through hyperd): a newer release, installed
			// in a task the package's restart of the service interrupts, as on a router.
			case 'plugin_check':
				return job({ installed: '1.2.0-1', candidate: '1.2.1-1', available: true });
			case 'plugin_update': {
				const task = 'job-' + ++serial;
				let reads = 0;
				updates.set(task, () => {
					reads++;
					// Downloading, then the package stops the service; the new version answers again.
					if (reads === 1) return { stage: 'running' };
					if (reads <= 4) throw Error('RPC call to hyper/task failed with ubus code 5: No data received');
					return { stage: 'done', result: { installed: '1.2.1-1', candidate: '1.2.1-1', available: false } };
				});
				return { task };
			}
			case 'task':
				refreshTasks.delete(r.task);
				if (updates.has(r.task)) return updates.get(r.task)();
				return tasks.get(r.task);
			default:
				throw Error('Unexpected fixture operation ' + m);
		}
		return { task: 'intent-' + ++saved.revision, revision: saved.revision };
	}
	return { rpc, saved, kernel, choices, sources, trace, controls, reads, refreshes, get maxRefreshTasks() { return maxRefreshTasks; }, installs };
}
