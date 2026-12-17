// The plugin's pages on this machine, without a router: the fixture plays it. For looking at the
// pages while working on them: node scripts/qualification/ui/serve.mjs [port], then open
// http://127.0.0.1:<port>/ with ?lang=en, ?signedout, ?light, ?bootstrap (a kernel downloading).
// /luci18 is LuCI 18.06's page instead (luci18.mjs).
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixture.js';
import { assetPath, luci18 } from './luci18.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.resolve(here, '../../../files/www/luci-static/resources/hyper');
const luci18Model = fixture();
const port = Number(process.argv[2] || process.env.PORT || 4173);
const types = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png' };
// LuCI's own page around the plugin: Bootstrap's header and footer, light or dark.
const page = (q) => {
	const light = q.has('light');
	return `<!doctype html><html lang="${q.get('lang') || 'zh-cn'}" data-darkmode="${!light}"><meta charset="utf-8">` +
		'<meta name="viewport" content="width=device-width,initial-scale=1"><title>Hyper VPN · LuCI</title>' +
		`<style>body{margin:0;font-family:sans-serif;background:${light ? '#fff' : '#1e1e1e'}}header{height:56px;display:flex;align-items:center;gap:28px;padding:0 24px;background:#2d2d2d;color:#ddd}` +
		'header b{font-size:22px;font-weight:300;color:#fff}#maincontent{max-width:1400px;margin:24px auto;padding:0 16px}footer{padding:16px 24px;color:#888;font-size:13px}</style>' +
		'<header><b>OpenWrt</b><span>状态</span><span>系统</span><span>服务</span><span>网络</span><span>退出</span></header>' +
		'<div id="maincontent"><div id="app"></div></div><footer>Powered by LuCI</footer>' +
		'<link rel="stylesheet" href="/style.css"><script type="module">import {mount} from "/app.js";import {fixture} from "/fixture.js";' +
		`const f=fixture({signedOut:${q.has('signedout')},preparing:${q.has('bootstrap')}});window.model=f;` +
		'mount(document.querySelector("#app"),async(m,r)=>{await new Promise((z)=>setTimeout(z,120));return structuredClone(await f.rpc(m,r))});</script>';
};
http.createServer(async (req, res) => {
	try {
		const url = new URL(req.url, 'http://127.0.0.1');
		if (url.pathname === '/favicon.ico') {
			res.writeHead(204);
			return res.end();
		}
		if (url.pathname === '/') {
			res.setHeader('Content-Type', 'text/html;charset=utf-8');
			return res.end(page(url.searchParams));
		}
		if (await luci18(req, res, url, luci18Model, 120)) return;
		const file = url.pathname === '/fixture.js' ? path.join(here, 'fixture.js') : path.resolve(assets, '.' + assetPath(url.pathname));
		if (url.pathname !== '/fixture.js' && !file.startsWith(assets + path.sep)) throw Error('path');
		const data = await fs.readFile(file);
		res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
		res.setHeader('Cache-Control', 'no-store');
		res.end(data);
	} catch {
		res.writeHead(404);
		res.end();
	}
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
