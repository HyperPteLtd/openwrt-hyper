// Every Chinese text the plugin shows goes through t() or tc(), and en.js has its English, with the
// same {placeholders}. A table of data (place names a node's name is read for) sits between
// i18n-ignore-start and i18n-ignore-end comments.
import fs from 'node:fs/promises';
import path from 'node:path';

const dir = path.resolve(process.argv[2]);
const han = /[\u3400-\u9fff\uff00-\uffef\u3000-\u303f]/;
const skip = new Set(['world.js', 'en.js']);

// Splits a script into its string literals, each with where it starts and the code before it, skipping
// comments, regular expressions and template text outside ${…}.
function literals(src) {
	const out = [], templates = [];
	let i = 0, last = '', ignoring = false;
	const regexAfter = /(?:^|[=(,:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase|\bin|\bof)\s*$/;
	while (i < src.length) {
		const c = src[i], next = src[i + 1];
		if (c === '/' && next === '/') {
			const end = src.indexOf('\n', i);
			const text = src.slice(i, end < 0 ? src.length : end);
			if (/i18n-ignore-start/.test(text)) ignoring = true;
			if (/i18n-ignore-end/.test(text)) ignoring = false;
			i = end < 0 ? src.length : end;
			continue;
		}
		if (c === '/' && next === '*') {
			i = src.indexOf('*/', i + 2) + 2;
			continue;
		}
		if (c === '/' && regexAfter.test(src.slice(Math.max(0, i - 40), i))) {
			let j = i + 1, klass = false;
			while (j < src.length && (src[j] !== '/' || klass)) {
				if (src[j] === '\\') j++;
				else if (src[j] === '[') klass = true;
				else if (src[j] === ']') klass = false;
				j++;
			}
			i = j + 1;
			while (/[a-z]/.test(src[i])) i++;
			last = 'regex';
			continue;
		}
		if (c === "'" || c === '"') {
			let j = i + 1, text = '';
			while (src[j] !== c) {
				if (src[j] === '\\') {
					text += src[j + 1];
					j += 2;
				} else text += src[j++];
			}
			if (!ignoring) out.push({ at: i, text, before: src.slice(Math.max(0, i - 120), i), quote: c });
			i = j + 1;
			continue;
		}
		if (c === '`') {
			let j = i + 1, text = '';
			while (src[j] !== '`') {
				if (src[j] === '\\') j += 2;
				else if (src[j] === '$' && src[j + 1] === '{') {
					let depth = 1;
					j += 2;
					while (depth) {
						if (src[j] === '{') depth++;
						else if (src[j] === '}') depth--;
						j++;
					}
				} else text += src[j++];
			}
			if (!ignoring) templates.push({ at: i, text });
			i = j + 1;
			continue;
		}
		i++;
	}
	return { out, templates };
}
const lineOf = (src, at) => src.slice(0, at).split('\n').length;
const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

// node lint.mjs <dir> [--dict fragment.json] [--only a.js,pages/b.js]: a part of the scripts against
// a part of the English.
const flag = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
const en = flag('--dict') ? JSON.parse(await fs.readFile(flag('--dict'), 'utf8')) : (await import(path.join(dir, 'en.js'))).en;
const only = flag('--only') ? new Set(flag('--only').split(',')) : null;
const files = [...(await fs.readdir(dir)).map((f) => f), ...(await fs.readdir(path.join(dir, 'pages'))).map((f) => 'pages/' + f)].filter((f) => f.endsWith('.js') && !skip.has(path.basename(f)) && (!only || only.has(f)));
const problems = [], used = new Set();
for (const file of files) {
	const src = await fs.readFile(path.join(dir, file), 'utf8');
	const { out, templates } = literals(src);
	for (const tpl of templates) if (han.test(tpl.text)) problems.push(file + ':' + lineOf(src, tpl.at) + ' Chinese in a template literal: `' + tpl.text.slice(0, 40) + '`');
	for (const lit of out) {
		if (!han.test(lit.text)) continue;
		const plain = /\b(?:t|tn)\(\s*$/.test(lit.before);
		const ctx = /\btc\(\s*'([^']+)'\s*,\s*$/.exec(lit.before);
		if (!plain && !ctx) {
			problems.push(file + ':' + lineOf(src, lit.at) + ' Chinese outside t(): ' + JSON.stringify(lit.text.slice(0, 50)));
			continue;
		}
		const key = ctx ? ctx[1] + '|' + lit.text : lit.text;
		used.add(key);
		const english = en[key];
		if (english === undefined) {
			problems.push(file + ':' + lineOf(src, lit.at) + ' no English for ' + JSON.stringify(key));
			continue;
		}
		const forms = Array.isArray(english) ? english : [english];
		if (forms.length > 2 || forms.some((f) => typeof f !== 'string' || !f)) problems.push(file + ':' + lineOf(src, lit.at) + ' English for ' + JSON.stringify(key) + ' must be a string or [one, other]');
		for (const f of forms) {
			if (han.test(f)) problems.push(file + ':' + lineOf(src, lit.at) + ' English for ' + JSON.stringify(key) + ' has Chinese: ' + JSON.stringify(f));
			if (holes(f) !== holes(lit.text)) problems.push(file + ':' + lineOf(src, lit.at) + ' English for ' + JSON.stringify(key) + ' fills {' + holes(f) + '}, the Chinese {' + holes(lit.text) + '}');
		}
		if (Array.isArray(english) && !holes(lit.text).split(',').includes('n')) problems.push(file + ':' + lineOf(src, lit.at) + ' plural English for ' + JSON.stringify(key) + ' needs {n}');
	}
}
for (const key of Object.keys(en)) if (!used.has(key)) problems.push('en.js: unused ' + JSON.stringify(key));
if (problems.length) {
	console.error(problems.join('\n'));
	console.error(problems.length + ' problems');
	process.exit(1);
}
console.log(used.size + ' Chinese texts, each with its English');
