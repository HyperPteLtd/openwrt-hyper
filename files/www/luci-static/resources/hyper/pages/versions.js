import { h, diagnosticMessage } from '../dom.js';
import { t } from '../i18n.js';

// The kernel row: 检查更新, then 更新到 vX only when a newer stable release exists. The
// router picks a reachable download address on its own and checks every download against
// the original release's SHA-256. Its errors read in the plugin's language through
// diagnosticMessage, as in the log.
const noStable = 'publisher has no stable release';

// Hyper's own kernels are tagged hyper-vX.Y.Z; the version reads without the prefix.
export const kernelVersion = (tag) => tag.replace(/^hyper-/, '');

export function bootstrapState(status) {
	if (status.selected || !status.bootstrap) return '';
	switch (status.bootstrap.stage) {
	case 'running': return 'downloading';
	case 'failed':
	case 'interrupted': return 'failed';
	default: return '';
	}
}
const stateNames = { downloading: t('正在下载'), failed: t('下载失败') };

async function latestStable(ui) {
	const versions = (await ui.run('kernel_read', { action: 'versions' })) || [];
	return versions.find((v) => v.installable && !v.prerelease);
}

async function refresh(ui, updates) {
	const next = await ui.rpc('kernel_read', { action: 'status' });
	updates.dispatchEvent(new CustomEvent('change', { detail: next }));
	return next;
}

// While the router downloads its first kernel the page asks how it goes every few seconds; without
// a kernel and no download it asks every 30 seconds; with one installed it stops asking. Changes
// reach the page through updates, as kernel_read's status.
export function watchKernel(ui, status, updates) {
	let current = status, next = 0;
	updates.addEventListener('change', (event) => { current = event.detail; }, { signal: ui.signal });
	ui.poll(async () => {
		const downloading = current.bootstrap?.stage === 'running';
		if ((current.selected && !downloading) || Date.now() < next) return;
		const before = current;
		next = Date.now() + (downloading ? 3500 : 30000);
		const fresh = await ui.rpc('kernel_read', { action: 'status' });
		if (!ui.signal.aborted && before === current) updates.dispatchEvent(new CustomEvent('change', { detail: fresh }));
	}, 3500);
}
// Where the kernel lives: flash keeps the previous version for rollback, memory saves
// flash and downloads again after a reboot.
const storageModes = [['double', t('闪存')], ['tmp', t('内存')]];
const storageOf = (status) => (status?.mode === 'tmp' ? 'tmp' : 'double');

// Download and install the newest stable kernel; returns the new status. Without a kernel yet, it
// goes where the storage row was set to put it.
export async function installLatest(ui, updates, mode = ui.memory?.kernelMode || 'double') {
	const latest = await latestStable(ui);
	if (!latest) throw Error(noStable);
	await ui.run('kernel_write', { action: 'install-json', args: { tag: latest.tag, mode } });
	return refresh(ui, updates);
}

// The storage row: switching reinstalls the selected version in the other location.
export function kernelStorage(ui, status, updates, segment) {
	const note = h('small', { role: 'status' });
	const describe = (mode) => {
		note.textContent = mode === 'tmp'
			? t('内存：不占闪存，重启后重新下载')
			: t('闪存：重启保留，可回退上一版');
		delete note.dataset.tone;
	};
	// Without a kernel the choice waits for the first download.
	const shown = status.selected ? storageOf(status) : ui.memory.kernelMode || storageOf(status);
	describe(shown);
	const control = segment(ui, t('内核存储位置'), storageModes, shown, async (mode) => {
		if (!status.selected) {
			ui.memory.kernelMode = mode;
			describe(mode);
			note.textContent = t('{storage}；下载内核时生效', { storage: note.textContent });
			return;
		}
		note.textContent = t('正在切换…');
		delete note.dataset.tone;
		try {
			await ui.run('kernel_write', { action: 'install-json', args: { tag: status.selected, mode } });
			status = await refresh(ui, updates);
			describe(storageOf(status));
		} catch (error) {
			note.textContent = diagnosticMessage(error.message);
			note.dataset.tone = 'error';
			return false;
		}
	}, { size: 'sm' });
	updates.addEventListener('change', (e) => { status = e.detail; }, { signal: ui.signal });
	return [control, note];
}

export function kernelSummary(ui, status, updates, setup = false) {
	const label = h('span', { role: 'status' });
	const note = h('small', { role: 'status' });
	const action = ui.button('', () => {}, 'ow-sm');
	let latest = null, checked = false, busy = '';
	async function act(text, work) {
		busy = text;
		note.textContent = '';
		delete note.dataset.version;
		update(status);
		try {
			await work();
		} catch (error) {
			if (error.name !== 'AbortError') {
				note.textContent = diagnosticMessage(error.message);
				note.dataset.tone = 'error';
			}
		} finally {
			busy = '';
			update(status);
		}
	}
	action.addEventListener('click', () => {
		if (status.staged && status.staged !== status.selected)
			return act(t('正在切换…'), async () => {
				await ui.run('kernel_write', { action: 'select', args: { tag: status.staged } });
				status = await refresh(ui, updates);
			});
		if (!status.selected || latest)
			return act(status.selected ? t('正在更新…') : t('正在下载…'), async () => {
				status = await installLatest(ui, updates, status.selected ? storageOf(status) : undefined);
				latest = null;
				checked = true;
			});
		return act(t('正在检查…'), async () => {
			const found = await latestStable(ui);
			checked = true;
			latest = found && found.tag !== status.selected ? found : null;
		});
	});
	function update(next) {
		status = next;
		const state = bootstrapState(status);
		// Outside setup the row reads like the plugin row: a title, the version underneath.
		const current = (status.selected && kernelVersion(status.selected)) || stateNames[state] || t('未安装');
		const text = setup ? current : t('内核');
		if (label.textContent !== text) label.textContent = text;
		if (note.dataset.version && (status.pending || state === 'failed')) {
			note.textContent = '';
			delete note.dataset.version;
		}
		if (!note.textContent) delete note.dataset.tone;
		if (status.pending && !note.textContent) note.textContent = t('新内核正在确认运行正常');
		const failure = state === 'failed' && (status.bootstrap.result?.error || status.bootstrap.error);
		if (failure && !busy && !note.textContent) {
			note.textContent = diagnosticMessage(failure);
			note.dataset.tone = 'error';
		}
		if (!setup && (!note.textContent || note.dataset.version)) {
			note.textContent = status.selected ? t('当前 {version}', { version: kernelVersion(status.selected) }) : current;
			note.dataset.version = '1';
			delete note.dataset.tone;
		}
		let name = busy;
		if (!name) {
			if (status.staged && status.staged !== status.selected) name = t('使用 {version}', { version: kernelVersion(status.staged) });
			else if (!status.selected) name = state === 'downloading' ? '' : state ? t('重新下载') : t('下载内核');
			else if (latest) name = t('更新到 {version}', { version: kernelVersion(latest.tag) });
			else if (!setup) name = checked ? t('已是最新') : t('检查更新');
		}
		if (action.textContent !== name) action.textContent = name;
		action.hidden = !name;
		action.disabled = !!busy || name === t('已是最新');
		action.classList.toggle('ow-primary', !busy && (!!latest || !status.selected));
		// In the setup the label is the kernel's state as a badge.
		if (setup) {
			label.className = 'ow-badge';
			label.dataset.kind = status.selected ? 'success' : state === 'failed' ? 'error' : state ? 'info' : 'neutral';
		}
	}
	update(status);
	updates.addEventListener('change', (e) => update(e.detail), { signal: ui.signal });
	return [label, action, note];
}
