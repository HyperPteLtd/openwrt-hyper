// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Hyper Pte. Ltd.
//
// The account's picture in a circle, as the Hyper clients show it (hyper-desktop Avatar.qml): the
// picture the profile keeps (a data URL, or a public https link), else the default face, the
// "beam" of Boring Avatars computed from the account's seed (hyper-desktop models/account/beam.py).
// One account has one face in every app: the seed is the account's id in decimal, else its email
// in lower case, never the nickname; the palette is the apps' own.
//
// The beam is ported from boring-avatars 2.0.4 (https://github.com/boringdesigners/boring-avatars,
// src/lib/utilities.ts and src/lib/components/avatar-beam.tsx), MIT License, Copyright (c) 2021
// boringdesigners. Its numbers equal the library's for every seed.
import { h } from './dom.js';

const SIZE = 36;
// i18n-ignore-start
const COLORS = ['#257355', '#8EB6A3', '#DBF3B1', '#B9F34A', '#17251D'];
const SVG = 'http://www.w3.org/2000/svg';
// i18n-ignore-end

// The library's hashCode: over UTF-16 code units, kept to a signed 32-bit integer, then its size.
function hashCode(name) {
	let hash = 0;
	for (let i = 0; i < name.length; i++) {
		hash = (hash << 5) - hash + name.charCodeAt(i);
		hash &= hash;
	}
	return Math.abs(hash);
}
const digit = (number, place) => Math.floor((number / Math.pow(10, place)) % 10);
const even = (number, place) => !(digit(number, place) % 2);
const unit = (number, range, place) => {
	const value = number % range;
	return place && digit(number, place) % 2 === 0 ? -value : value;
};
// Black on a light colour, white on a dark one.
const contrast = (hex) => {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
	return (r * 299 + g * 587 + b * 114) / 1000 >= 128 ? '#000000' : '#FFFFFF';
};

// The library's generateData for <Avatar variant="beam" name={seed} />.
export function beam(seed) {
	const number = hashCode(seed);
	const count = COLORS.length;
	const wrapperColor = COLORS[number % count];
	const preX = unit(number, 10, 1);
	const preY = unit(number, 10, 2);
	const x = preX < 5 ? preX + SIZE / 9 : preX;
	const y = preY < 5 ? preY + SIZE / 9 : preY;
	return {
		background: COLORS[(number + 13) % count],
		wrapperColor,
		x,
		y,
		wrapperRotate: unit(number, 360),
		wrapperScale: 1 + unit(number, SIZE / 12) / 10,
		circle: even(number, 1),
		faceColor: contrast(wrapperColor),
		faceX: x > SIZE / 6 ? x / 2 : unit(number, 8, 1),
		faceY: y > SIZE / 6 ? y / 2 : unit(number, 7, 2),
		faceRotate: unit(number, 10, 3),
		mouthOpen: even(number, 2),
		mouthSpread: unit(number, 3),
		eyeSpread: unit(number, 5),
	};
}

const svg = (name, attrs, ...children) => {
	const el = document.createElementNS(SVG, name);
	for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
	el.append(...children);
	return el;
};
// The face drawn as the library's SVG draws it; the circle is the box it sits in.
function face(seed) {
	const d = beam(seed);
	const line = 19 + d.mouthSpread;
	const mouth = d.mouthOpen
		? svg('path', { d: `M15 ${line}c2 1 4 1 6 0`, stroke: d.faceColor, fill: 'none', 'stroke-linecap': 'round' })
		: svg('path', { d: `M13,${line} a1,0.75 0 0,0 10,0`, fill: d.faceColor });
	return svg('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, fill: 'none', width: '100%', height: '100%', 'aria-hidden': 'true' },
		svg('rect', { width: SIZE, height: SIZE, fill: d.background }),
		svg('rect', { x: 0, y: 0, width: SIZE, height: SIZE, rx: d.circle ? SIZE : SIZE / 6, fill: d.wrapperColor,
			transform: `translate(${d.x} ${d.y}) rotate(${d.wrapperRotate} ${SIZE / 2} ${SIZE / 2}) scale(${d.wrapperScale})` }),
		svg('g', { transform: `translate(${d.faceX} ${d.faceY}) rotate(${d.faceRotate} ${SIZE / 2} ${SIZE / 2})` },
			mouth,
			svg('rect', { x: 14 - d.eyeSpread, y: 14, width: 1.5, height: 2, rx: 1, stroke: 'none', fill: d.faceColor }),
			svg('rect', { x: 20 + d.eyeSpread, y: 14, width: 1.5, height: 2, rx: 1, stroke: 'none', fill: d.faceColor })));
}

// The default face's seed: the account's id, else its email in lower case; '' for none.
export function avatarSeed(user, email) {
	const id = Number(user?.id);
	if (Number.isSafeInteger(id) && id > 0) return String(id);
	return String(email || '').trim().toLowerCase();
}
// The profile's avatar as a picture to show: a data URL of an image, or an https or http link;
// '' for none.
export function avatarPicture(value) {
	const v = String(value || '').trim();
	if (/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(v)) return v;
	try {
		const url = new URL(v);
		return /^https?:$/.test(url.protocol) && url.hostname ? url.href : '';
	} catch (_) {
		return '';
	}
}

// The picture, or the face until it loads (and instead, when it cannot).
export function avatar({ user, email } = {}, size = 32) {
	const seed = avatarSeed(user, email);
	const box = h('span', { class: 'hv-avatar', 'aria-hidden': 'true', style: { width: size + 'px', height: size + 'px' } }, seed ? face(seed) : null);
	const picture = avatarPicture(user?.avatar);
	if (picture) {
		const img = h('img', { src: picture, alt: '', width: size, height: size, decoding: 'async', referrerpolicy: 'no-referrer' });
		img.addEventListener('load', () => box.replaceChildren(img), { once: true });
	}
	return box;
}
