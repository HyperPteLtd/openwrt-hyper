// Names a checkout of upstream (openweir/openwrt) the way this repository names it: every
// openweir becomes hyper, its module and repository ours, while the core (openweir/mihomo) and
// subconv keep upstream's names. Paths are renamed with their content.
// Usage: node scripts/upstream/rename.mjs <directory>
import fs from 'node:fs';
import path from 'node:path';

const keep = ['"openweir/mihomo"', 'CORE_REPO=openweir/mihomo', 'CORE_LINE=openweir', 'github.com/openweir/subconv', 'github.com/openweir/mihomo'];
function rename(s) {
	keep.forEach((k, i) => (s = s.replaceAll(k, `\0${i}\0`)));
	s = s.replaceAll('github.com/openweir/openwrt', 'github.com/HyperPteLtd/openwrt-hyper').replaceAll('openweir/openwrt', 'HyperPteLtd/openwrt-hyper');
	s = s.replaceAll('openweird', 'hyperd').replaceAll('openweir', 'hyper').replaceAll('OpenWeir', 'Hyper').replaceAll('OPENWEIR', 'HYPER');
	keep.forEach((k, i) => (s = s.replaceAll(`\0${i}\0`, k)));
	return s;
}
function walk(dir) {
	for (const name of fs.readdirSync(dir)) {
		if (name === '.git') continue;
		const file = path.join(dir, name);
		const st = fs.lstatSync(file);
		if (st.isSymbolicLink()) continue;
		if (st.isDirectory()) walk(file);
		else {
			const buf = fs.readFileSync(file);
			const text = new TextDecoder('utf-8', { fatal: true });
			try {
				const s = text.decode(buf);
				const n = rename(s);
				if (n !== s) fs.writeFileSync(file, n);
			} catch {}
		}
		if (rename(name) !== name) fs.renameSync(file, path.join(dir, rename(name)));
	}
}
walk(path.resolve(process.argv[2] ?? '.'));
