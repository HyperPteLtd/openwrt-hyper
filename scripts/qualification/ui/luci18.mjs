// LuCI 18.06's page for serve.mjs and check.mjs: the package's template (usr/share/hyper/luci-lua/
// router.htm) rendered as LuCI does, around an Argon-like page, and controller/hyper.lua's rpc()
// played by the fixture: its token check and its JSON-RPC frame, over HTTP.
// /luci18?lang=en; ?nolang, a theme that names no language; ?badtoken, a token the call refuses.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const template = path.resolve(here, '../../../files/usr/share/hyper/luci-lua/router.htm');
const rpcPath = '/cgi-bin/luci/admin/services/hyper/rpc';
const token = '0123456789abcdef0123456789abcdef';

async function page(q) {
	const lang = q.get('lang') || 'zh-cn';
	const values = {
		'luci.dispatcher.build_url("admin", "services", "hyper", "rpc")': rpcPath,
		'luci.dispatcher.context.authtoken': q.has('badtoken') ? 'stale' : token,
		resource: '/luci-static/resources',
		'luci.i18n.context.lang': lang,
	};
	const header = `<!DOCTYPE html><html${q.has('nolang') ? '' : ` lang="${lang}"`}><head><meta charset="utf-8">` +
		'<meta name="viewport" content="width=device-width,initial-scale=1"><title>OpenWrt - Hyper VPN - LuCI</title>' +
		'<style>body{margin:0;font-family:sans-serif;background:#f4f5f7}.main{display:flex;min-height:100vh}' +
		'.main-left{width:220px;background:#2c3e50;color:#cfd8dc;padding:16px}.main-left li{list-style:none;padding:6px 0}' +
		'.main-right{flex:1;min-width:0;display:flex;flex-direction:column}header{height:56px;background:#5e72e4}#maincontent{padding:16px;flex:1}' +
		'footer{padding:12px 16px;color:#888;font-size:12px}</style><script src="/luci-static/resources/xhr.js"></script></head>' +
		'<body><div class="main"><div class="main-left"><ul><li>状态</li><li>系统</li><li>服务<ul><li>OpenClash</li><li>Hyper VPN</li></ul></li></ul></div>' +
		'<div class="main-right"><header></header><div id="maincontent" class="container">';
	const footer = '</div><footer>Powered by LuCI Master (git-24.135.14813-d4e0cbd) / ArgonTheme</footer></div></div></body></html>';
	return (await fs.readFile(template, 'utf8'))
		.replace(/^<%#[\s\S]*?-%>\n/, '')
		.replace('<%+header%>', header)
		.replace('<%+footer%>', footer)
		.replace(/<%=(.*?)%>/g, (_, expr) => {
			if (!(expr in values)) throw Error('template expression ' + expr);
			return values[expr];
		});
}

async function call(req, res, model, wait) {
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	const frame = (body) => {
		res.setHeader('Content-Type', 'application/json');
		res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }));
	};
	let request;
	try {
		request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
	} catch {
		return frame({ error: { code: -32700, message: 'Parse error' } });
	}
	if (request.token !== token) return frame({ error: { code: -32002, message: 'Access denied' } });
	if (!/^[a-z_]+$/.test(request.method) || typeof request.params !== 'string' || !/^\s*\{/.test(request.params))
		return frame({ error: { code: -32602, message: 'Invalid params' } });
	if (wait) await new Promise((z) => setTimeout(z, wait));
	const data = await model.rpc(request.method, JSON.parse(request.params));
	frame({ result: data == null ? [0] : [0, data] });
}

// Serves the page, its call and LuCI 18.06's xhr.js; true when the request was one of them.
export async function luci18(req, res, url, model, wait = 0) {
	if (url.pathname === '/luci18') {
		res.setHeader('Content-Type', 'text/html;charset=utf-8');
		res.end(await page(url.searchParams));
		return true;
	}
	if (url.pathname === rpcPath && req.method === 'POST') {
		await call(req, res, model, wait);
		return true;
	}
	if (url.pathname === '/luci-static/resources/xhr.js') {
		res.setHeader('Content-Type', 'text/javascript');
		res.end('/* LuCI 18.06 */');
		return true;
	}
	return false;
}

// The interface's files, as LuCI serves them under its resources.
export const assetPath = (pathname) => pathname.replace(/^\/luci-static\/resources\/hyper\//, '/');
