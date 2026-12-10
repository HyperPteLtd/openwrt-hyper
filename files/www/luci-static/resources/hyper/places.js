// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// Lines as the Hyper clients name and draw them (hyper-desktop viewmodels/places.py, FlagIcon.qml):
// a line is a country, named in the UI language by the clients' tables (中国香港, 中国澳门 and
// 中国台湾 in the apps' own forms) with its city when the service names one (日本 · 东京), drawn
// by the client's flag in a circle, and spread over the country's nodes. A node's country is the
// code the service gave it (JP, DEU), else the code its name starts with (DEU 01), else the place
// its name says (regions.js). The service's line without a country (ZZ) is 其他地区; any other
// node without one is a line of its own, under its own name and the globe.
import { h, glyph } from './dom.js';
import { countries } from './countries.js';
import { cities } from './cities.js';
import { regionOf } from './regions.js';
import { locale, t } from './i18n.js';

const byAlpha3 = new Map(Object.entries(countries).map(([a2, [a3]]) => [a3, a2]));

// The alpha-2 code of a code the service writes (DE, DEU, and UK for GB); '' for none.
export function alpha2(code) {
	const c = String(code || '').trim().toUpperCase();
	if (c.length === 2 && countries[c]) return c;
	if (c.length === 3 && byAlpha3.has(c)) return byAlpha3.get(c);
	return c === 'UK' ? 'GB' : '';
}
export const alpha3 = (code) => countries[alpha2(code)]?.[0] || '';

// A node's country, as alpha-2; '' when nothing names one. A code at the start of the name counts
// in capitals only, so that a name like "My node" is not Malaysia.
export function countryOf(node) {
	const own = alpha2(node?.country);
	if (own) return own;
	const name = String(node?.name || '');
	const code = /^\s*([A-Z]{2,3})(?=$|[\s\d_|·.-])/.exec(name)?.[1];
	return alpha2(code) || alpha2(regionOf(name)?.code);
}

// A country's name in the UI language; 其他地区 for none.
export function countryName(code) {
	const row = countries[alpha2(code)];
	if (!row) return t('其他地区');
	return locale === 'zh-CN' ? row[1] : row[2];
}

// A city in the UI language, by the service's spelling (Tokyo), or as the service writes it.
export function cityName(code, city) {
	const text = String(city || '').trim();
	const names = cities[alpha2(code)]?.[text.split(/\s+/).join(' ').toLowerCase()];
	return names ? (locale === 'zh-CN' ? names[0] : names[1]) : text;
}

// 日本 · 东京; the country alone for no city, or for a city that is the country (新加坡, and
// 香港 in 中国香港).
export function placeName(code, city) {
	const nation = countryName(code);
	const town = cityName(code, city);
	return !town || town === nation || nation.endsWith(town) ? nation : nation + ' · ' + town;
}

// The service's line of the nodes without a country.
const other = (node) => String(node?.country || '').trim().toUpperCase() === 'ZZ';

// The flag of a country in a circle, the globe without one (or when its picture cannot load).
export function flagIcon(code, size = 40) {
	const a2 = alpha2(code);
	const globe = () => glyph('lines', Math.round(size * 0.5));
	const box = h('span', { class: 'hv-flag' + (a2 ? '' : ' hv-flag-none'), 'aria-hidden': 'true', style: { width: size + 'px', height: size + 'px' } });
	if (!a2) {
		box.append(globe());
		return box;
	}
	const img = h('img', { src: new URL('./img/flags/' + a2.toLowerCase() + '.png', import.meta.url).href, alt: '', width: size, height: size, decoding: 'async' });
	img.addEventListener('error', () => {
		box.classList.add('hv-flag-none');
		box.replaceChildren(globe());
	}, { once: true });
	box.append(img);
	return box;
}

// How many nodes a line spreads its connections over, as the clients say it.
export const nodeCount = (n) => t('{n} 个节点', { n });

// The lines of a list of nodes, in the nodes' order: one a country, holding its nodes; a node
// without a country is a line of its own. key: c:DE or n:<node id>.
export function linesOf(nodes) {
	const lines = new Map();
	for (const node of nodes) {
		const code = countryOf(node);
		const key = code ? 'c:' + code : other(node) ? 'c:ZZ' : 'n:' + node.id;
		if (!lines.has(key)) lines.set(key, { key, code, city: node.city || '', name: code ? placeName(code, node.city) : other(node) ? t('其他地区') : node.name, nodes: [] });
		lines.get(key).nodes.push(node);
	}
	return [...lines.values()];
}

// The line a node belongs to, alone: its name and detail as the current line shows them.
export function lineOf(node, nodes = [node]) {
	if (!node) return { code: '', name: '', detail: '' };
	const line = linesOf(nodes.includes(node) ? nodes : [node]).find((l) => l.nodes.includes(node));
	if (!line) return { code: '', name: '', detail: '' };
	return { code: line.code, name: line.name, detail: line.key.startsWith('c:') ? nodeCount(line.nodes.length) : t('高速线路') };
}

// What a search for a line matches: its country's names and codes, in both languages, and its
// nodes' names.
export function lineWords(line) {
	const row = countries[line.code];
	const town = cities[line.code]?.[line.city.split(/\s+/).join(' ').toLowerCase()] || [];
	return [line.name, ...(row ? [line.code, ...row] : []), line.city, ...town, ...line.nodes.map((n) => n.name)].join(' ').toLowerCase();
}
