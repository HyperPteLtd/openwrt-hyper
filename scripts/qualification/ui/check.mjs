// Every page of the plugin in a browser, without a router: the fixture plays it (fixture.js).
// Each page in Chinese and English, dark and light, signed in and out, must render without errors,
// keep Chinese off the English pages and never name the core's release line; the account's
// dialogs open and close, and signing in by email code goes through. Screenshots go to
// HYPER_UI_OUTPUT (build/ui-check).
// Usage: HYPER_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node scripts/qualification/ui/check.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixture.js';
import { assetPath, luci18 } from './luci18.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)),
	root = path.resolve(here, '../../..'),
	assets = path.join(root, 'files/www/luci-static/resources/hyper');
const { chromium } = await import(process.env.HYPER_PLAYWRIGHT || 'playwright');
const output = process.env.HYPER_UI_OUTPUT || path.join(root, 'build/ui-check');
await fs.mkdir(output, { recursive: true });

// LuCI writes its language on the page, and Bootstrap its dark mode; the fixture plays the router.
const page = (q) =>
	`<!doctype html><html lang="${q.get('lang') || 'zh-cn'}" data-darkmode="${!q.has('light')}"><meta charset="utf-8">` +
	'<meta name="viewport" content="width=device-width,initial-scale=1"><title>Hyper VPN · LuCI</title>' +
	`<style>body{margin:0;background:${q.has('light') ? '#fff' : '#1e1e1e'}}</style><link rel="stylesheet" href="/style.css"><div id="app"></div>` +
	`<script type="module">import {mount} from "/app.js";import {fixture} from "/fixture.js";const f=fixture({signedOut:${q.has('signedout')}});` +
	'window.model=f;mount(document.querySelector("#app"),async(m,r)=>structuredClone(await f.rpc(m,r)));</script>';
const luci18Model = fixture();
const types = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
	try {
		const url = new URL(req.url, 'http://127.0.0.1');
		if (url.pathname === '/favicon.ico') {
			res.writeHead(204);
			return res.end();
		}
		if (url.pathname === '/') {
			res.setHeader('Content-Type', 'text/html;charset=utf-8');
			res.end(page(url.searchParams));
			return;
		}
		// LuCI 18.06's page (luci18.mjs): one router for all its tabs.
		if (await luci18(req, res, url, luci18Model)) return;
		const file = url.pathname === '/fixture.js' ? path.join(here, 'fixture.js') : path.resolve(assets, '.' + assetPath(url.pathname));
		if (url.pathname !== '/fixture.js' && !file.startsWith(assets + path.sep)) throw Error('path');
		const data = await fs.readFile(file);
		res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
		res.end(data);
	} catch {
		res.writeHead(404);
		res.end();
	}
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const views = ['connect', 'lines', 'plans', 'toolbox', 'rules', 'diagnostics', 'devices', 'connections', 'logs', 'router', 'messages', 'checkin'];
// The core reads as its version alone, never by its release line (scripts/core.lock).
const coreLine = /^CORE_LINE=([a-z][a-z0-9]*)$/m.exec(await fs.readFile(path.join(root, 'scripts/core.lock'), 'utf8'))[1];
const lineName = new RegExp('\\b' + coreLine + '\\b', 'i');
const han = /[　-〿㐀-鿿＀-￯]/;
// Names of lines and devices are the fixture's data, in Chinese either way.
const data = /日本|东京|中国香港|新加坡|韩国|首尔|美国|洛杉矶|德国|法兰克福|客厅电视|工作电脑|工作网站|流媒体|游戏|广告拦截|简体中文|香港/g;
// HYPER_BROWSER_CHANNEL=chrome runs the installed Chrome instead of Playwright's own browser.
const browser = await chromium.launch(process.env.HYPER_BROWSER_CHANNEL ? { channel: process.env.HYPER_BROWSER_CHANNEL } : {});
const failures = [];
async function open(query, view, viewport = { width: 1280, height: 860 }, at = '/') {
	const tab = await browser.newPage({ viewport });
	const errors = [];
	tab.on('pageerror', (e) => errors.push(e.message));
	tab.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text());
	});
	await tab.goto(`${base}${at}?${query}#${view}`);
	await tab.locator('.ow-main > *').first().waitFor();
	// The page's own reads and its first poll settle.
	await tab.waitForTimeout(1200);
	return { tab, errors };
}
function look(name, text, english) {
	if (/无法加载页面|Can't load the page/.test(text)) failures.push(`${name}: the page failed to load: ${text.split('\n').slice(0, 12).join(' ¦ ')}`);
	if (/\bnull\b|\bundefined\b|\[object /.test(text)) failures.push(`${name}: a value reads as null, undefined or an object`);
	if (lineName.test(text)) failures.push(`${name}: names the core's release line`);
	if (english) {
		const lines = text.replace(data, '').split('\n').filter((l) => han.test(l));
		if (lines.length) failures.push(`${name}: Chinese on the English page: ${lines.slice(0, 8).join(' ¦ ')}`);
	} else if (!han.test(text)) failures.push(`${name}: no Chinese on the Chinese page`);
}
try {
	for (const [lang, english] of [['zh-cn', false], ['en', true]]) {
		for (const scheme of ['', '&light']) {
			for (const signedOut of [false, true]) {
				for (const view of views) {
					if (signedOut && !['connect', 'lines', 'plans', 'messages', 'checkin', 'toolbox'].includes(view)) continue;
					const name = `${english ? 'en' : 'zh'}${scheme ? '-light' : ''}-${view}${signedOut ? '-signed-out' : ''}`;
					const { tab, errors } = await open(`lang=${lang}${scheme}${signedOut ? '&signedout' : ''}`, view);
					if (errors.length) failures.push(`${name}: ${errors.join(' | ')}`);
					const text = await tab.evaluate(() => document.body.innerText);
					assert.ok(text.trim().length > 20, `${name}: an empty page`);
					look(name, text, english);
					if (!scheme || view === 'connect') await tab.screenshot({ path: path.join(output, name + '.png') });
					await tab.close();
				}
			}
		}
	}
	// Login created a source, but its initial delivery failed. A retry must
	// replace even a cached empty catalog with the newly available lines.
	{
		const { tab, errors } = await open('lang=zh-cn', 'connect');
		await tab.evaluate(() => {
			Object.assign(window.model.sources[0], { ready: false, last_failure: 'subscription_token_missing' });
			location.hash = 'lines';
		});
		await tab.getByText('未收到订阅令牌，请重新登录 Hyper 账户').waitFor();
		await tab.getByRole('button', { name: '重新登录', exact: true }).click();
		const email = tab.locator('dialog[open] input[type="email"]');
		assert.ok(await email.inputValue());
		assert.equal(await email.isEditable(), false);
		await tab.keyboard.press('Escape');
		await tab.locator('dialog[open]').waitFor({ state: 'detached' });
		await tab.getByRole('button', { name: '同步线路', exact: true }).click();
		await tab.locator('.hv-line-row').first().waitFor();
		assert.equal(await tab.evaluate(() => window.model.refreshes.at(-1).source), 'hyper');
		if (errors.length) failures.push('retry: ' + errors.join(' | '));
		await tab.close();
	}
	{
		const { tab, errors } = await open('lang=zh-cn', 'dns', { width: 390, height: 844 });
		const switches = tab.locator('.hv-dns-switches [role="switch"]');
		await switches.nth(1).click();
		await tab.waitForFunction(() => window.model.controls.network?.dns_only === true);
		await switches.nth(0).click();
		await tab.waitForFunction(() => window.model.controls.network?.dns === false);
		assert.deepEqual(await tab.evaluate(() => window.model.controls.network), { dns: false, dns_only: false });
		await tab.waitForFunction(() => document.querySelectorAll('.hv-dns-switches [aria-checked="false"]').length === 2);
		await tab.locator('.hv-side-foot .hv-nav-item').click();
		const dialog = tab.locator('dialog[open]');
		for (const name of ['prefs', 'devices', 'about', 'profile']) {
			await dialog.locator('[data-tab="' + name + '"]').click();
			await dialog.locator('.hv-tab-panel > :not(.ow-page-loading)').first().waitFor();
		}
		if (errors.length) failures.push('phone settings: ' + errors.join(' | '));
		await tab.close();
	}
	// The account's dialogs: the five settings tabs, the invite, and the account menu.
	for (const [lang, english] of [['zh-cn', false], ['en', true]]) {
		const { tab, errors } = await open(`lang=${lang}`, 'connect');
		await tab.setViewportSize({ width: 1660, height: 900 });
		const prefix = english ? 'en' : 'zh';
		await tab.locator('.hv-side-foot .hv-nav-item').click();
		const dialog = tab.locator('dialog[open]');
		for (const [i, tabName] of ['profile', 'prefs', 'devices', 'help', 'about'].entries()) {
			await dialog.locator('.hv-tabs > button').nth(i).click();
			await dialog.locator('.hv-tab-panel > :not(.ow-page-loading)').first().waitFor();
			await tab.waitForTimeout(300);
			assert.ok(await dialog.evaluate((d) => d.clientWidth - d.querySelector('.hv-tabs').clientWidth <= 50), 'full-width settings');
			look(`${prefix} settings ${tabName}`, await dialog.innerText(), english);
			await tab.screenshot({ path: path.join(output, `${prefix}-settings-${tabName}.png`) });
		}
		await tab.keyboard.press('Escape');
		await dialog.waitFor({ state: 'detached' });
		await tab.locator('[data-action="invite"]').click();
		await dialog.locator('.hv-invite-value').waitFor();
		look(`${prefix} invite`, await dialog.innerText(), english);
		assert.match(await dialog.innerText(), /ASTRA345/);
		await tab.screenshot({ path: path.join(output, `${prefix}-invite.png`) });
		await tab.keyboard.press('Escape');
		await dialog.waitFor({ state: 'detached' });
		await tab.locator('.hv-account').click();
		const menu = tab.locator('.ow-menu');
		await menu.waitFor();
		assert.equal(await menu.locator('button').count(), 5, 'the account menu has its five items');
		await tab.keyboard.press('Escape');
		if (errors.length) failures.push(`${prefix} dialogs: ${errors.join(' | ')}`);
		await tab.close();
	}
	// The plugin's update: 关于 Hyper's check waits for the router's answer, and the router page
	// installs it through the service's restart, which interrupts the task.
	{
		const { tab, errors } = await open('lang=zh-cn', 'connect');
		await tab.locator('.hv-side-foot .hv-nav-item').click();
		const dialog = tab.locator('dialog[open]');
		await dialog.locator('.hv-tabs > button').nth(4).click();
		await dialog.locator('.hv-row-button', { hasText: '检查更新' }).click();
		await dialog.getByText('新版本 1.2.1', { exact: true }).waitFor();
		await tab.keyboard.press('Escape');
		await dialog.waitFor({ state: 'detached' });
		await tab.goto(`${base}/?lang=zh-cn#router`);
		const row = tab.locator('.ow-kv', { hasText: 'Hyper 插件' });
		await row.getByRole('button', { name: '检查更新', exact: true }).click();
		await row.getByText('当前 v1.2.0 · 新版 v1.2.1', { exact: true }).waitFor();
		await row.getByRole('button', { name: '更新到 v1.2.1…', exact: true }).click();
		await tab.locator('dialog[open]').getByRole('button', { name: '更新并重启', exact: true }).click();
		await row.getByText('已安装 v1.2.1，刷新页面后生效', { exact: true }).waitFor({ timeout: 20000 });
		if (errors.length) failures.push(`plugin update: ${errors.join(' | ')}`);
		await tab.close();
	}
	// Signing in: the email, the code, then the account in the sidebar.
	{
		const { tab, errors } = await open('lang=zh-cn&signedout', 'connect');
		await tab.locator('.hv-account').click();
		const dialog = tab.locator('dialog[open]');
		await dialog.getByPlaceholder('输入邮箱地址').fill('someone@example.com');
		await dialog.getByRole('button', { name: '下一步', exact: true }).click();
		await dialog.getByPlaceholder('邮件里的验证码').fill('123456');
		await dialog.getByRole('button', { name: '登录', exact: true }).click();
		await dialog.waitFor({ state: 'detached' });
		await tab.locator('.hv-account-text', { hasText: 'Astra345' }).waitFor();
		if (errors.length) failures.push(`sign-in: ${errors.join(' | ')}`);
		await tab.close();
	}
	// 每日签到 checks in once, and the button says so.
	{
		const { tab, errors } = await open('lang=zh-cn', 'checkin');
		await tab.getByRole('button', { name: '立即签到', exact: true }).click();
		await tab.getByRole('button', { name: '今日已签到', exact: true }).waitFor();
		if (errors.length) failures.push(`check-in: ${errors.join(' | ')}`);
		await tab.close();
	}
	// LuCI 18.06: the package's template around the pages, each call over HTTP to the Lua bridge's
	// frame; a theme that names no language takes LuCI's, and a refused call reads as LuCI's.
	for (const [query, english] of [['lang=zh-cn', false], ['lang=en&nolang', true]]) {
		for (const view of views) {
			const name = `luci18-${english ? 'en' : 'zh'}-${view}`;
			const { tab, errors } = await open(query, view, undefined, '/luci18');
			if (errors.length) failures.push(`${name}: ${errors.join(' | ')}`);
			const text = await tab.evaluate(() => document.querySelector('#hyper-root').innerText);
			assert.ok(text.trim().length > 20, `${name}: an empty page`);
			look(name, text, english);
			if (view === 'connect') await tab.screenshot({ path: path.join(output, name + '.png') });
			await tab.close();
		}
	}
	{
		const { tab } = await open('lang=zh-cn&badtoken', 'connect', undefined, '/luci18');
		await tab.getByText('没有权限，请重新登录 LuCI 后重试').waitFor();
		await tab.close();
	}
	// A phone: the sidebar becomes a row of pages.
	for (const view of ['connect', 'lines', 'plans', 'dns', 'rules', 'diagnostics', 'devices', 'connections', 'logs', 'router']) {
		const { tab, errors } = await open('lang=zh-cn', view, { width: 390, height: 844 });
		if (errors.length) failures.push(`phone ${view}: ${errors.join(' | ')}`);
		const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
		if (overflow > 1) failures.push(`phone ${view}: the page is ${overflow}px wider than the screen`);
		await tab.screenshot({ path: path.join(output, `phone-${view}.png`) });
		await tab.close();
	}
} finally {
	await browser.close();
	server.close();
}
if (failures.length) {
	console.error(failures.join('\n'));
	process.exit(1);
}
console.log(`Every page renders in Chinese and English, dark and light; screenshots in ${output}`);
