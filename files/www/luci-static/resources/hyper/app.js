import { h, knownNames, pages, feedback, feedbackFor, say, hush, diagnosticMessage, nameMembers, glyph, appIcon, icon, emptyState } from './dom.js';
import { lang, t, tc } from './i18n.js';
import { HYPER } from './pages/common.js';
import { connect } from './pages/connect.js';
import { lines } from './pages/lines.js';
import { plans } from './pages/plans.js';
import { toolbox, toolPages } from './pages/toolbox.js';
import { messages } from './pages/messages.js';
import { checkin } from './pages/checkin.js';
import { accountState, sidebarFoot, signInDialog, inviteDialog, settingsDialog, expiredNotice } from './pages/account.js';

// The pages: [name in the sidebar, the page, its icon]. The toolbox's own tools open in its page,
// with 工具箱 lit in the sidebar.
const views = {
	connect: [tc('nav', '连接'), connect, 'connect'],
	lines: [t('全球线路'), lines, 'lines'],
	plans: [t('会员套餐'), plans, 'plans'],
	toolbox: [t('工具箱'), toolbox, 'toolbox'],
	messages: [t('消息'), messages, 'messages'],
	checkin: [t('每日签到'), checkin, 'check_in'],
};
for (const page of Object.keys(toolPages)) views[page] = [t('工具箱'), toolbox, 'toolbox'];
const mainPages = ['connect', 'lines', 'plans', 'toolbox'];
const minePages = ['messages', 'checkin'];
const aliases = {
	home: 'connect',
	overview: 'connect',
	proxy: 'lines',
	nodes: 'lines',
	groups: 'lines',
	account: 'connect',
	subscriptions: 'plans',
	subs: 'plans',
	settings: 'router',
	activity: 'connections',
	events: 'logs',
	versions: 'router',
};
function route() {
	const [key, raw = ''] = location.hash.slice(1).split('/');
	let detail = '';
	try {
		detail = decodeURIComponent(raw);
	} catch (_) {}
	const page = aliases[key] || key;
	return { page: Object.hasOwn(views, page) ? page : 'connect', detail };
}
const systemDark = matchMedia('(prefers-color-scheme: dark)');
// The height LuCI's header and footer leave of the view that scrolls the plugin, the window or a
// theme's own: the frame takes it and its pages scroll inside. What follows the plugin, such as
// the theme's footer, is measured from the elements below it, which do not grow with the frame.
function fillHeight(root) {
	let scroller = null;
	for (let el = root.parentElement; el && el !== document.body && !scroller; el = el.parentElement)
		if (/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) scroller = el;
	const view = scroller ? scroller.clientHeight : innerHeight;
	const top = root.getBoundingClientRect().top + (scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : scrollY);
	const px = (v) => parseFloat(v) || 0;
	let below = 0;
	for (let el = root; el.parentElement && el !== scroller && el !== document.body; el = el.parentElement) {
		const box = el.getBoundingClientRect();
		below += px(getComputedStyle(el).marginBottom);
		for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
			const style = getComputedStyle(next), r = next.getBoundingClientRect();
			if (style.position === 'fixed' || style.position === 'absolute' || r.height === 0 || r.top < box.bottom - 1) continue;
			below += r.height + px(style.marginTop) + px(style.marginBottom);
		}
		const parent = getComputedStyle(el.parentElement);
		if (el.parentElement !== scroller) below += px(parent.paddingBottom) + px(parent.borderBottomWidth);
	}
	return Math.max(560, Math.floor(view - top - below));
}
// Light or dark follows LuCI's theme: the flag a theme such as Bootstrap sets on the page, else the
// colour the theme paints behind the plugin, else the system's preference.
function themeScheme(root) {
	let host = '', scheme = '';
	for (let el = root.parentElement; el && !host; el = el.parentElement) {
		const c = getComputedStyle(el).backgroundColor.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
		if (!c || (c[4] !== undefined && Number(c[4]) < 0.5)) continue;
		const [r, g, b] = c.slice(1, 4).map(Number);
		host = 'rgb(' + r + ' ' + g + ' ' + b + ')';
		scheme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? 'dark' : 'light';
	}
	const flag = document.documentElement.getAttribute('data-darkmode');
	if (flag === 'true' || flag === 'false') scheme = flag === 'true' ? 'dark' : 'light';
	scheme ||= systemDark.matches ? 'dark' : 'light';
	return { scheme, host: host || (scheme === 'dark' ? '#000' : '#fff') };
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function mount(root, invoke) {
	root.className = 'ow hv';
	root.lang = lang === 'zh' ? 'zh-CN' : 'en';
	const navItem = (page) => h('a', { href: '#' + page, class: 'hv-nav-item', 'data-page': page }, glyph(views[page][2], 20), h('span', {}, views[page][0]));
	const inviteItem = h('button', { type: 'button', class: 'hv-nav-item', 'data-action': 'invite' }, glyph('invite', 20), h('span', {}, t('邀请好友')));
	const items = h('div', { class: 'hv-nav' },
		h('div', { class: 'hv-nav-group' }, ...mainPages.map(navItem)),
		h('div', { class: 'hv-nav-section' }, t('我的 Hyper')),
		h('div', { class: 'hv-nav-group' }, ...minePages.map(navItem), inviteItem));
	const sideFoot = h('div', { class: 'hv-side-foot' });
	const nav = h('nav', { class: 'hv-side', 'aria-label': 'Hyper VPN' }, h('div', { class: 'hv-brand' }, appIcon(28), h('span', {}, 'Hyper VPN')), items, sideFoot);
	const main = h('div', { class: 'ow-main' });
	const alert = h('div', { class: 'ow-alert', role: 'status', hidden: true });
	const toasts = h('div', { class: 'ow-toasts', role: 'status' });
	const loading = h('div', { class: 'ow-loading-bar', role: 'progressbar', 'aria-label': t('正在加载') });
	const pane = h('div', { class: 'ow-page' }, loading, alert, main);
	// Messages count the account's unread announcements.
	const unread = h('em', { class: 'ow-count', 'aria-hidden': 'true', hidden: true });
	items.querySelector('a[data-page="messages"]').append(unread);
	function countUnread(n) {
		unread.textContent = n > 99 ? '99+' : n || '';
		unread.hidden = !n;
	}
	root.replaceChildren(h('div', { class: 'ow-frame hv-frame' }, nav, pane), toasts);
	const paintScheme = () => {
		const { scheme, host } = themeScheme(root);
		if (root.dataset.scheme !== scheme) root.dataset.scheme = scheme;
		root.style.setProperty('--ow-host', host);
	};
	paintScheme();
	const fit = () => {
		if (!root.isConnected) return;
		const height = fillHeight(root) + 'px';
		if (root.style.getPropertyValue('--ow-height') !== height) root.style.setProperty('--ow-height', height);
	};
	const fitWatch = new ResizeObserver(fit);
	fitWatch.observe(document.body);
	window.addEventListener('resize', fit);
	const themeWatch = new MutationObserver(paintScheme);
	themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-darkmode', 'class', 'style'] });
	if (document.body) themeWatch.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
	systemDark.addEventListener('change', paintScheme);
	let scope,
		disconnected = false,
		noticeTimer,
		onceMounted = root.isConnected,
		// The page main shows, so a redraw of it can keep the focus where it was.
		drawn = '';
	const memory = {};
	// The mounted page's feedback lines by key, for outcomes reported after it re-rendered.
	let keyed = new Map();
	// How long the alert shows a notice, and a keyed line keeps one across re-renders.
	const linger = 8000;
	let names = new Map(),
		catalogKey = '',
		catalogRequest;
	const name = (id) => names.get(id) || knownNames[id] || id || '—';
	// The service's errors name a node or group by its ID; they read with its name once known.
	nameMembers((id) => names.get(id) || '');
	// Starting or stopping the proxy reloads the firewall, DNS and routes, which can drop the
	// browser's open requests ("XHR request aborted by browser"). Reads are retried briefly.
	const transient = (e) => /aborted|timed? ?out|network|xhr/i.test(e?.message || '');
	// A read that timed out is tried once more; one the reload dropped, for a few seconds.
	const tries = (e) => (/timed? ?out/i.test(e?.message || '') ? 2 : 6);
	const rereadable = new Set(['task', 'status', 'traffic', 'groups', 'live_groups', 'latencies', 'logs',
		'connections', 'environment', 'devices', 'custom_rules', 'network_preferences', 'plugin_check',
		'subscription_read', 'source_url', 'kernel_read', 'conflicts']);
	const call = async (method, args) => {
		for (let attempt = 1; ; attempt++) {
			try {
				return await invoke(method, args);
			} catch (e) {
				if (!transient(e) || !rereadable.has(method) || attempt >= tries(e) || disconnected) throw e;
				await delay(500 * attempt);
			}
		}
	};
	const rpc = async (method, args = {}) => {
		const v = await call(method, args);
		// uhttpd encodes a successful empty ubus table as just status 0.
		if ((v === 0 || v == null) && (method === 'groups' || method === 'latencies')) return {};
		if (!v || v.ok === false || (v.error && !('saved' in v || 'stage' in v)))
			throw new Error(v?.error || t('路由器未返回结果'));
		return v;
	};
	// The banner under the page's head says what happened. An error of a dialog's own action goes to
	// the warning bar at the top of that dialog instead, with 重试 when the press that failed can run
	// again; what happens in the background stays on the page.
	const notify = (message, tone = 'error', retry = null, within = null) => {
		if (disconnected) return;
		const target = (tone === 'error' && within?.open && within.querySelector('.ow-modal-status')) || alert;
		if (target !== alert && retry) target.replaceChildren(h('span', { class: 'ow-banner-text' }, String(message)), button(t('重试'), retry));
		else target.textContent = String(message);
		target.hidden = false;
		if (target !== alert) return;
		alert.dataset.tone = tone === 'done' ? 'info' : tone;
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => {
			alert.hidden = true;
		}, linger);
	};
	// A light toast for an outcome that needs no place on the page.
	function toast(title, text = '') {
		if (disconnected) return;
		const close = h('button', { type: 'button', 'aria-label': t('关闭') }, icon('x', 14, 2));
		const item = h('div', { class: 'ow-toast' }, h('span', { class: 'ow-toast-icon' }, icon('check', 14, 2.4)),
			h('div', {}, h('strong', {}, title), text && h('span', {}, text)), close);
		const remove = () => item.remove();
		close.addEventListener('click', remove);
		toasts.append(item);
		setTimeout(remove, 2000);
	}
	// What a keyed line shows outlives a re-render of its page, such as the overview's after the
	// service changed phase, for as long as the alert would show it: the line registered under the
	// same key takes it over, unless a retry or a newer outcome replaced it before.
	const told = new Map();
	function keep(line, text, tone) {
		for (const [key, held] of keyed) if (held === line) told.set(key, { line, text, tone, until: Date.now() + linger });
	}
	function retell() {
		for (const [key, note] of told) {
			const line = keyed.get(key);
			if (note.until < Date.now() || note.line.textContent !== note.text) told.delete(key);
			else if (line && line !== note.line) {
				say(line, note.text, { tone: note.tone });
				note.line = line;
			}
		}
	}
	// An action's error goes to the line of the row or card its control sits in; the alert at the
	// top keeps what has no such place. An error the page already wrote beside its control (shown
	// names the element) is not repeated while that element is on screen: still on the page, and
	// in the control's dialog when there is one, as the page behind a dialog is out of view.
	// The router's error codes read in the plugin's language, as the service's problem does under the power button.
	function report(control, error) {
		const shown = error?.shown,
			open = control?.closest('dialog[open]');
		if (shown?.isConnected && (!open || open.contains(shown))) return;
		const message = diagnosticMessage(error?.message ?? String(error)),
			line = control && feedbackFor(control);
		if (line?.isConnected) {
			say(line, message, { control });
			keep(line, message, 'error');
		} else notify(message, 'error', open && control.isConnected && !control.closest('.ow-modal-head') ? () => control.isConnected && control.click() : null, open);
	}
	// After an action re-rendered the page, its outcome goes to the line now registered under the
	// first key the page has; a key registered as covered means the page already shows it.
	function tell(keys, text, tone = 'error') {
		for (const key of [keys].flat()) {
			if (!keyed.has(key)) continue;
			const line = keyed.get(key);
			if (!line) return;
			if (line.isConnected) {
				say(line, text, { tone });
				return keep(line, text, tone);
			}
		}
		notify(text, tone);
	}
	function button(text, handler, cls = '') {
		const el = h('button', { type: 'button', class: cls }, text);
		el.addEventListener('click', async (ev) => {
			// A control the view marks aria-disabled stays focusable and ignores presses, as it
			// does while its own action runs.
			if (el.disabled || el.hasAttribute('aria-busy') || el.getAttribute('aria-disabled') === 'true' || held(el)) {
				ev.preventDefault();
				return;
			}
			// A new attempt clears what the last one reported. A line about a blocking condition
			// is cleared by the page once it actually retries; a dialog's status line is cleared by
			// any of its buttons.
			const line = feedbackFor(el);
			if (line && !line.contains(el) && !line.classList.contains('ow-blocking')) hush(line);
			const status = el.closest('dialog')?.querySelector('.ow-modal-status');
			if (status) {
				status.hidden = true;
				status.textContent = '';
			}
			// Keep the trigger focusable so native dialogs can restore focus after
			// an asynchronous action. The view owns the actual disabled state.
			el.setAttribute('aria-busy', 'true');
			el.setAttribute('aria-disabled', 'true');
			try {
				await handler(ev);
			} catch (e) {
				if (e.name !== 'AbortError') report(el, e);
			} finally {
				el.removeAttribute('aria-busy');
				el.removeAttribute('aria-disabled');
			}
		});
		return el;
	}
	// A redraw drops the focused control with the content it replaces. The control drawn in its
	// place under the same data-focus-key takes the focus back, unless focus moved on meanwhile.
	function refocus(scope, key) {
		const active = document.activeElement;
		if (!key || (active && active !== document.body) || root.querySelector('dialog[open]')) return;
		scope.querySelector('[data-focus-key="' + CSS.escape(key) + '"]')?.focus({ preventScroll: true });
	}
	// While a dialog's main button runs, the dialog stays: its other buttons, Esc and the backdrop wait.
	const held = (el) => {
		const d = el.closest('dialog.ow-modal');
		return !!d && el.closest('.ow-modal-foot, .ow-modal-head') !== null && !!d.querySelector('.ow-modal-foot [aria-busy="true"]') && !el.hasAttribute('aria-busy');
	};
	let saying = 0;
	// A dialog's head: the back arrow of a flow's later steps, the title, a line under it or the flow's
	// steps, and × unless the dialog asks a question.
	function dialogHead(d, { title, description = '', steps = null, back = null, question = false }) {
		// What a question says it will do is read with its title.
		const said = description && h('p', { id: 'ow-said-' + ++saying }, description);
		if (said) d.setAttribute('aria-describedby', said.id);
		else d.removeAttribute('aria-describedby');
		const text = h('div', {}, h('h2', { tabindex: '-1' }, title),
			steps && h('div', { class: 'ow-steps' },
				h('span', { 'aria-hidden': 'true' }, ...Array.from({ length: steps.of }, (_, i) => h('i', { class: i < steps.at ? 'on' : null }))),
				h('span', {}, t('第 {at} 步，共 {total} 步', { at: steps.at, total: steps.of }) + (steps.name ? ' · ' + steps.name : ''))),
			said);
		const head = h('div', { class: 'ow-modal-head' });
		if (back) {
			const b = button('', back, 'ow-back');
			b.append(icon('back', 16, 2));
			b.setAttribute('aria-label', t('返回'));
			head.append(b);
		}
		head.append(text);
		if (!question) {
			const close = button('', () => d.close(), 'ow-close');
			close.append(icon('x', 16, 2));
			close.setAttribute('aria-label', t('关闭'));
			head.append(close);
		}
		d.setAttribute('aria-label', title);
		return head;
	}
	// A dialog: size is 's' (400px, a question), '' (480px, a form) or 'l' (600px, a list or a flow).
	// Its errors show in the warning bar at the top of its body. d.head() redraws the head for the
	// next step of a flow; on a phone the dialog is a sheet that a drag down closes.
	function dialog(title, body, { description = '', size = '', steps = null, back = null, question = false } = {}) {
		// Closed, a dialog returns focus to the control that opened it, or, when a redraw meanwhile
		// replaced that control, to the one drawn in its place.
		const opener = document.activeElement,
			openerKey = opener?.dataset?.focusKey;
		const d = h('dialog', { class: 'ow-modal' + (size ? ' ow-' + size : '') });
		const grip = h('div', { class: 'ow-sheet-grip', 'aria-hidden': 'true' });
		let head = dialogHead(d, { title, description, steps, back, question });
		d.append(grip, head, watchBody(h('div', { class: 'ow-modal-body' }, h('p', { class: 'ow-modal-status', role: 'alert', hidden: true }), body)));
		d.grip = grip;
		// A new head for the next step; the focus it held moves to the dialog, or to the new 返回.
		// A new head for the next step; the focus it held moves to the new 返回, and focus the step's
		// change dropped, with the button that was pressed, goes to the new step's title.
		d.head = (options) => {
			const held = head.contains(document.activeElement);
			const next = dialogHead(d, { title, ...options });
			head.replaceWith(next);
			head = next;
			if (held) (next.querySelector('.ow-back') || next.querySelector('h2')).focus();
			requestAnimationFrame(() => {
				const at = document.activeElement;
				if (d.open && (!at || at === document.body || !d.contains(at))) next.querySelector('h2')?.focus();
			});
		};
		// Opened, the dialog itself takes the focus: Tab goes on to its controls.
		d.setAttribute('autofocus', '');
		d.tabIndex = -1;
		root.append(d);
		const busy = () => !!d.querySelector('.ow-modal-foot [aria-busy="true"]');
		d.addEventListener('cancel', (e) => {
			if (busy()) e.preventDefault();
		});
		d.addEventListener('close', () => {
			d.remove();
			if (openerKey && !opener.isConnected) refocus(main, openerKey);
		}, { once: true });
		d.showModal();
		d.focus();
		// A press on the backdrop closes the dialog: one that starts and ends outside it, not a
		// selection dragged out of it, and not the second click of a double click that opened it.
		const opened = performance.now(),
			outside = (e) => {
				if (e.target !== d) return false;
				const r = d.getBoundingClientRect();
				return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
			};
		let pressed = false;
		d.addEventListener('pointerdown', (e) => {
			pressed = outside(e) && performance.now() - opened > 400;
		});
		d.addEventListener('click', (e) => {
			if (pressed && outside(e) && !busy()) d.dispatchEvent(new Event('cancel', { cancelable: true })) && d.close();
			pressed = false;
		});
		grip.addEventListener('pointerdown', (e) => {
			const from = e.clientY;
			grip.setPointerCapture(e.pointerId);
			const move = (m) => {
				d.style.translate = '0 ' + Math.max(0, m.clientY - from) + 'px';
			};
			const end = (u) => {
				grip.removeEventListener('pointermove', move);
				grip.removeEventListener('pointerup', end);
				grip.removeEventListener('pointercancel', end);
				d.style.translate = '';
				if (u.type === 'pointerup' && u.clientY - from > 80 && !busy() && d.dispatchEvent(new Event('cancel', { cancelable: true }))) d.close();
			};
			grip.addEventListener('pointermove', move);
			grip.addEventListener('pointerup', end);
			grip.addEventListener('pointercancel', end);
		});
		return d;
	}
	// A dialog's body says when more of it lies below, so its foot fades only then.
	function watchBody(body) {
		const look = () => {
			const more = body.scrollTop + body.clientHeight < body.scrollHeight - 1;
			if (more !== body.hasAttribute('data-more')) body.toggleAttribute('data-more', more);
		};
		body.addEventListener('scroll', look, { passive: true });
		new ResizeObserver(look).observe(body);
		new MutationObserver(look).observe(body, { childList: true, subtree: true });
		look();
		return body;
	}
	// The buttons at a dialog's foot: 取消 and the main one on the right, a text button on the left.
	const foot = (...buttons) => h('div', { class: 'ow-modal-foot' }, ...buttons);
	// Another view takes a dialog's place, at its width: a question asked from inside it, or what an
	// action found. back(value) brings the dialog back, as Esc does, and settles ended with value.
	function swap(within, { title, description = '', question = false, content }) {
		const kept = [...within.childNodes],
			asker = document.activeElement,
			named = within.getAttribute('aria-label'),
			described = within.getAttribute('aria-describedby');
		let settle;
		const ended = new Promise((resolve) => (settle = resolve));
		const back = (value = false) => {
			within.replaceChildren(...kept);
			within.removeAttribute('data-asking');
			within.setAttribute('aria-label', named);
			if (described) within.setAttribute('aria-describedby', described);
			else within.removeAttribute('aria-describedby');
			within.removeEventListener('cancel', esc);
			(asker?.isConnected ? asker : within).focus();
			settle(value);
		};
		const esc = (e) => {
			e.preventDefault();
			if (!within.querySelector('.ow-modal-foot [aria-busy="true"]')) back();
		};
		within.addEventListener('cancel', esc);
		within.toggleAttribute('data-asking', question);
		within.replaceChildren(
			within.grip || h('div', { class: 'ow-sheet-grip', 'aria-hidden': 'true' }),
			dialogHead(within, { title, description, question }),
			watchBody(h('div', { class: 'ow-modal-body' }, h('p', { class: 'ow-modal-status', role: 'alert', hidden: true }), ...content(back))),
		);
		within.focus();
		return { back, ended, settle };
	}
	// What deletes something or replaces the configuration asks first: by default the question in a
	// 400px dialog without ×, 取消 and the action sharing the width; red only for what cannot be had
	// back. Asked from inside a dialog, the question takes that dialog's place, still without ×, and
	// 取消 or Esc go back to it; once the action ran the dialog closes, or with stay comes back. later
	// names the way out, such as 稍后; detail is shown above the foot. Resolves whether the action ran.
	function confirm(title, text, label, handler, { tone = 'danger', detail = null, later = t('取消'), size = 's', question = true, stay = false, within = null } = {}) {
		let accepted = false;
		const act = (done) => button(label, async () => {
			accepted = (await handler()) !== false;
			done();
		}, tone === 'danger' ? 'ow-danger' : 'ow-primary');
		if (within) {
			const view = swap(within, { title, description: text, question: true, content: (back) => [detail, foot(button(later, () => back()), act(() => (stay ? view.back(accepted) : within.close())))] });
			within.addEventListener('close', () => view.settle(accepted), { once: true });
			return view.ended;
		}
		const body = h('div', { class: 'ow-stack' });
		const d = dialog(title, body, { description: text, size, question });
		body.append(...[detail, foot(button(later, () => d.close()), act(() => d.close()))].filter(Boolean));
		return new Promise((resolve) => d.addEventListener('close', () => resolve(accepted), { once: true }));
	}
	const openMenus = new Set();
	// The rarer actions of a row or a card behind a button, ⋯ unless trigger says otherwise. items
	// (or a function giving them when it opens) are [label, handler, { danger, disabled, checked,
	// note }] or '-' for a line. An action's error is reported against the trigger.
	function menu(label, items, { trigger = null } = {}) {
		const t = trigger || h('button', { type: 'button', class: 'ow-more' }, icon('more', 16, 2.6));
		if (!trigger) t.setAttribute('aria-label', label);
		t.setAttribute('aria-haspopup', 'menu');
		t.setAttribute('aria-expanded', 'false');
		let list = null;
		const close = (refocus = true) => {
			if (!list) return;
			openMenus.delete(close);
			list.remove();
			list = null;
			t.setAttribute('aria-expanded', 'false');
			document.removeEventListener('pointerdown', away, true);
			window.removeEventListener('scroll', drop, true);
			window.removeEventListener('resize', drop);
			if (refocus) t.focus({ preventScroll: true });
		};
		const away = (e) => {
			if (list && !list.contains(e.target) && !t.contains(e.target)) close(false);
		};
		// The menu follows its button as the page scrolls, and goes once the button is out of view.
		const place = () => {
			if (!list) return;
			const r = t.getBoundingClientRect(),
				m = list.getBoundingClientRect();
			if (r.bottom < 0 || r.top > innerHeight) return close(false);
			const below = r.bottom + 6 + m.height <= innerHeight - 8;
			list.style.top = (below ? r.bottom + 6 : Math.max(8, r.top - 6 - m.height)) + 'px';
			list.style.left = Math.max(8, Math.min(r.right - m.width, innerWidth - 8 - m.width)) + 'px';
		};
		const drop = (e) => {
			if (!list?.contains(e?.target)) place();
		};
		t.addEventListener('click', () => {
			if (list) return close();
			if (t.getAttribute('aria-disabled') === 'true' || t.disabled) return;
			list = h('div', { class: 'ow-menu', role: 'menu', 'aria-label': label });
			for (const item of typeof items === 'function' ? items() : items) {
				if (!item) continue;
				if (item === '-') {
					list.append(h('hr'));
					continue;
				}
				const [text, run, opts = {}] = item;
				const b = h('button', { type: 'button', role: opts.checked == null ? 'menuitem' : 'menuitemradio', class: opts.danger ? 'ow-quiet-danger' : null, tabIndex: -1 }, text);
				if (opts.checked != null) {
					b.setAttribute('aria-checked', String(!!opts.checked));
					if (opts.checked) b.append(icon('check', 16, 2));
				}
				if (opts.note) b.append(h('small', {}, opts.note));
				if (opts.disabled) b.setAttribute('aria-disabled', 'true');
				b.addEventListener('click', async () => {
					if (opts.disabled) return;
					close();
					try {
						await run();
					} catch (e) {
						if (e.name !== 'AbortError') report(t, e);
					}
				});
				list.append(b);
			}
			list.addEventListener('keydown', (e) => {
				const enabled = [...list.querySelectorAll('button:not([aria-disabled="true"])')];
				const at = enabled.indexOf(document.activeElement);
				const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: enabled.length - 1 }[e.key];
				if (to != null) {
					e.preventDefault();
					enabled[(to + enabled.length) % enabled.length]?.focus();
				} else if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					close();
				} else if (e.key === 'Tab') {
					// Back on its button, the Tab goes on from there.
					close();
				}
			});
			(t.closest('dialog[open]') || root).append(list);
			openMenus.add(close);
			place();
			// A redraw that replaced the button takes its menu with it.
			const alive = () => {
				if (!list) return;
				if (!t.isConnected) return close(false);
				requestAnimationFrame(alive);
			};
			requestAnimationFrame(alive);
			t.setAttribute('aria-expanded', 'true');
			document.addEventListener('pointerdown', away, true);
			window.addEventListener('scroll', drop, true);
			window.addEventListener('resize', drop);
			list.querySelector('button:not([aria-disabled="true"])')?.focus({ preventScroll: true });
		});
		t.addEventListener('keydown', (e) => {
			if (e.key === 'ArrowDown' && !list) {
				e.preventDefault();
				t.click();
			}
		});
		return t;
	}
	function go(page, detail = '') {
		const dest = '#' + page + (detail ? '/' + encodeURIComponent(detail) : '');
		if (location.hash === dest) render();
		else location.hash = dest;
	}
	const storageKey = 'hyper.pending.' + location.pathname;
	function track(ids) {
		try {
			sessionStorage.setItem(storageKey, JSON.stringify(ids.slice(-32)));
		} catch (_) {}
	}
	function pending() {
		try {
			return JSON.parse(sessionStorage.getItem(storageKey)) || [];
		} catch (_) {
			return [];
		}
	}
	async function run(method, args = {}, onAccepted) {
		let accepted;
		try {
			accepted = await rpc(method, args);
		} catch (e) {
			// The router may already be applying the change when the connection drops; the
			// next status read shows what actually happened.
			if (!transient(e) || !['start', 'stop', 'mode'].includes(method)) throw e;
			await delay(1500);
			return {};
		}
		onAccepted?.();
		if (!accepted.task || accepted.task.startsWith('intent-')) return accepted;
		const id = accepted.task;
		track([...new Set([...pending(), id])]);
		// Installing the plugin restarts the service under this page: until the new version
		// answers for the task, a read that fails is no outcome.
		const restarts = method === 'plugin_update' ? Date.now() + 5 * 60000 : 0;
		for (let pause = 250; !disconnected; pause = Math.min(1600, pause + 150)) {
			await delay(pause);
			let info;
			try {
				info = await rpc('task', { task: id });
			} catch (e) {
				if (Date.now() < restarts) continue;
				throw e;
			}
			if (info.stage === 'running') continue;
			track(pending().filter((x) => x !== id));
			if (info.stage !== 'done') {
				const failure = new Error(info.result?.error || info.error || t('任务未完成'));
				if (method === 'subscription_write') {
					failure.provider = info.result?.provider;
					failure.tls = info.result?.tls;
				}
				throw failure;
			}
			return info.result?.ok === true ? info.result.data : info.result;
		}
		throw new DOMException(t('已离开页面'), 'AbortError');
	}
	async function render() {
		scope?.abort();
		for (const close of [...openMenus]) close(false);
		const controller = new AbortController();
		scope = controller;
		const { page, detail } = route();
		paintScheme();
		const lit = Object.hasOwn(toolPages, page) ? 'toolbox' : page;
		for (const a of items.querySelectorAll('a')) {
			if (a.dataset.page === lit) a.setAttribute('aria-current', 'page');
			else a.removeAttribute('aria-current');
		}
		main.setAttribute('aria-busy', 'true');
		// Another page shows a bar while it loads, over the old one, which takes no more presses.
		const moving = drawn !== page;
		if (moving && nav.scrollWidth > nav.clientWidth) {
			const active = items.querySelector('[aria-current="page"]');
			const item = active.getBoundingClientRect(), frame = nav.getBoundingClientRect();
			if (item.left < frame.left || item.right > frame.right) nav.scrollLeft += (item.left + item.right - frame.left - frame.right) / 2;
		}
		if (moving && main.firstChild) main.inert = true;
		const slow = setTimeout(() => {
			if (controller.signal.aborted || !moving) return;
			pane.setAttribute('data-loading', '');
			if (!main.firstChild) main.replaceChildren(h('div', { class: 'ow-page-loading' }, h('span', { class: 'ow-spinner', 'aria-hidden': 'true' }), t('正在加载…')));
		}, 300);
		try {
			const [status, sourceList, signedIn] = await Promise.all([
				rpc('status'),
				rpc('subscription_read', { action: 'list', args: {} }),
				rpc('subscription_read', { action: 'account', args: {} }).then((r) => r.data || r).catch(() => ({ signed_in: false })),
			]);
			if (controller.signal.aborted) return;
			status.intent = status.saved;
			const sources = sourceList.data || [];
			account.signIn(signedIn);
			const lines = new Map();
			const ui = {
				h,
				rpc,
				run,
				go,
				dialog,
				foot,
				confirm,
				swap,
				menu,
				toast,
				notify,
				report,
				tell,
				// A feedback line for the controls inside scope, optionally under a key for tell().
				// An assertive line reports a blocking condition: its control's next press leaves
				// it to the page, which clears it once it actually retries.
				feedback: (scope, key, { assertive = false, covered = false } = {}) => {
					const line = feedback(scope, assertive);
					if (assertive) line.classList.add('ow-blocking');
					if (key) lines.set(key, covered ? null : line);
					return line;
				},
				name,
				button,
				memory,
				page,
				detail,
				status,
				sources,
				signal: controller.signal,
				refresh: render,
				// The Hyper account: whether this router is signed in, the profile and membership read
				// from the service (cached; account.reload() reads them again), and its dialogs.
				account,
				scheme: () => root.dataset.scheme,
				signIn: () => signInDialog(ui),
				invite: () => inviteDialog(ui),
				openSettings: (tab) => settingsDialog(ui, tab),
				countUnread,
				write,
				// A change to the saved policy, made by edit(policy) on the policy the router has now.
				savePolicy: (edit) => write((saved) => run('policy', { revision: saved.revision, policy: edit(saved.policy || {}) })),
			};
			let kernelState;
			ui.kernelStatus = () => kernelState ||= rpc('kernel_read', { action: 'status' });
			ui.catalog = async () => {
				const source = status.intent.source || (account.signedIn ? HYPER : '');
				const selectedKernel = (await ui.kernelStatus()).selected || '';
				const key = JSON.stringify([
					selectedKernel, source,
					sources.map((x) => [x.source, x.generation, x.epoch, x.ready, x.revoked]),
					status.intent.policy?.groups,
				]);
				if (catalogKey !== key) {
					catalogKey = key;
					names = new Map();
					const primary = sources.find((s) => s.source === source && s.ready && !s.revoked);
					catalogRequest = Promise.all(
						primary ? [pages({ rpc }, source, 'nodes'), pages({ rpc }, source, 'groups')] : [[], []],
					)
						.then(([nodes, groups]) => {
							const local = (status.intent.policy?.groups || []).map((g) => ({
								...g,
								kind: g.kind || 'selector',
								members: g.members.map((m) => m.node),
							}));
							const g = [...groups, ...local];
							if (primary?.local)
								g.unshift({
									id: '@default',
									name: t('默认代理'),
									kind: 'selector',
									members: nodes.map((n) => n.id),
								});
							if (catalogKey === key) names = new Map([...nodes, ...g].map((x) => [x.id, x.name]));
							return { nodes, groups: g, primary };
						})
						.catch((e) => {
							if (catalogKey === key) catalogKey = '';
							throw e;
						});
				}
				return catalogRequest;
			};
			ui.poll = (callback, interval = 3500) => {
				let timer;
				const tick = async () => {
					if (controller.signal.aborted) return;
					if (!document.hidden) {
						try {
							await callback();
						} catch (e) {
							if (!controller.signal.aborted) notify(diagnosticMessage(e.message));
						}
					}
					if (!controller.signal.aborted) timer = setTimeout(tick, interval);
				};
				timer = setTimeout(tick, interval);
				controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
			};
			// The router's state, read every few seconds: a new phase, saved settings or repairs redraw
			// the page, unless a dialog is open over it. each(st) sees every read, steady(st) the reads
			// that change none of these.
			// A node picked, here, elsewhere or by failover, changes the revision and the choices but no
			// setting: the page follows it in place.
			const settings = (saved) => JSON.stringify({ ...saved, revision: 0, choices: null });
			ui.watch = ({ each, steady } = {}, interval = 2500) => ui.poll(async () => {
				const st = await rpc('status');
				if (controller.signal.aborted) return;
				each?.(st);
				if (st.phase !== status.phase || settings(st.saved) !== settings(status.saved) || String(st.repair || '') !== String(status.repair || '')) {
					if (!root.querySelector('dialog[open]')) await render();
					return;
				}
				status.saved.revision = st.saved.revision;
				status.saved.choices = st.saved.choices;
				await steady?.(st);
			}, interval);
			const content = await views[page][1](ui);
			if (controller.signal.aborted) return;
			const focused = document.activeElement,
				focusKey = drawn === page && main.contains(focused) ? focused.dataset.focusKey : '';
			// Kept outcomes are in their new lines before these are shown: they are not news, so a
			// screen reader does not read them out again at every redraw.
			keyed = lines;
			retell();
			pane.dataset.view = page;
			main.replaceChildren(content);
			drawFoot(ui);
			placeAlert(content);
			drawn = page;
			refocus(content, focusKey);
			ui.afterRender?.();
		} catch (e) {
			if (!controller.signal.aborted) {
				keyed = new Map();
				drawn = '';
				// The page cannot load: what the router said stays, for the log.
				main.replaceChildren(emptyState({ icon: 'alert', title: t('无法加载页面'), text: diagnosticMessage(e.message), action: button(t('重试'), render, 'ow-primary') }));
				placeAlert(main);
			}
		} finally {
			clearTimeout(slow);
			if (!controller.signal.aborted) {
				main.setAttribute('aria-busy', 'false');
				main.inert = false;
				pane.removeAttribute('data-loading');
			}
		}
	}
	// The page's notice sits under its head, or above the page when it has none, as 首页.
	function placeAlert(content) {
		const head = content.querySelector('.ow-page-head');
		if (head) head.after(alert);
		else main.before(alert);
	}
	// Changes to the saved settings go one after another, each on the settings as the router has
	// them then: a second change made before the page redrew keeps the first and names the latest
	// revision. change(saved) makes the write.
	let writing = Promise.resolve();
	function write(change) {
		const next = writing.then(async () => change((await rpc('status')).saved));
		writing = next.catch(() => {});
		return next;
	}
	const account = accountState({ rpc: (m, a) => rpc(m, a), run: (m, a) => run(m, a), changed: () => lastUi && drawFoot(lastUi) });
	let lastUi = null;
	// The sidebar's foot: the membership, 偏好设置 and the account, or 登录或注册 while signed out.
	function drawFoot(ui) {
		lastUi = ui;
		sideFoot.replaceChildren(...sidebarFoot(ui));
		expiredNotice(ui);
	}
	inviteItem.addEventListener('click', () => (lastUi && (account.signedIn ? inviteDialog(lastUi) : signInDialog(lastUi))));
	function changePage() {
		for (const d of root.querySelectorAll('dialog[open]')) d.close();
		render();
	}
	window.addEventListener('hashchange', changePage);
	const observer = new MutationObserver(() => {
		if (root.isConnected && !onceMounted) {
			onceMounted = true;
			fit();
			render();
		}
		else if (!root.isConnected && onceMounted) dispose();
	});
	observer.observe(document.documentElement, { childList: true, subtree: true });
	function dispose() {
		disconnected = true;
		scope?.abort();
		clearTimeout(noticeTimer);
		observer.disconnect();
		themeWatch.disconnect();
		fitWatch.disconnect();
		window.removeEventListener('resize', fit);
		systemDark.removeEventListener('change', paintScheme);
		window.removeEventListener('hashchange', changePage);
	}
	if (onceMounted) {
		fit();
		render();
	}
	async function restoreTasks() {
		for (const id of pending()) {
			try {
				const task = await rpc('task', { task: id });
				if (task.stage !== 'running') {
					track(pending().filter((x) => x !== id));
					if (task.stage !== 'done') notify(diagnosticMessage(task.error) || t('上次任务未完成'));
					else render();
				}
			} catch (_) {
				track(pending().filter((x) => x !== id));
			}
		}
		if (!disconnected && pending().length) setTimeout(restoreTasks, 2000);
	}
	if (pending().length) restoreTasks();
	return dispose;
}
