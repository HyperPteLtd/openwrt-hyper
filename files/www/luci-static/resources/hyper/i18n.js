import { en } from './en.js';

// The plugin reads in LuCI's language: Chinese when LuCI shows Chinese, English otherwise. The
// Chinese is the source text and en.js holds its English, keyed by it. {name} marks a value filled
// in; an English [one, other] pair agrees with {n}; tc() keys an English that differs by context.
export const lang = /^zh/i.test(document.documentElement.lang) ? 'zh' : 'en';
// zh-CN or en-US, for dates and numbers and the Hyper service's own text.
export const locale = lang === 'zh' ? 'zh-CN' : 'en-US';
const plural = new Intl.PluralRules('en');
const english = (key, text, values) => {
	const found = en[key] ?? text;
	return Array.isArray(found) ? found[plural.select(Number(values.n)) === 'one' ? 0 : 1] : found;
};
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (hole, name) => (name in values ? String(values[name]) : hole));
export const t = (text, values = {}) => fill(lang === 'zh' ? text : english(text, text, values), values);
export const tc = (context, text, values = {}) => fill(lang === 'zh' ? text : english(context + '|' + text, text, values), values);
// A text with nodes among its values, as the parts to put in an element.
export function tn(text, values) {
	const source = lang === 'zh' ? text : english(text, text, values);
	return source.split(/(\{\w+\})/).filter(Boolean).map((part) => {
		const name = /^\{(\w+)\}$/.exec(part)?.[1];
		return name && name in values ? values[name] : part;
	});
}
