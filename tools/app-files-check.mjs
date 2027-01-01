// Offline check of what a release needs: the same version in js/app.js and sw.js, and every file the app uses in the
// service worker's list (a missing one breaks the app without signal) and in index.html's preload list.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
const ROOT = new URL('../', import.meta.url).pathname;
const read = (f) => readFileSync(ROOT + f, 'utf8');
let bad = 0;
const check = (what, wrong) => { console.log(wrong.length ? '✗' : '✓', what + (wrong.length ? ': ' + wrong.join(', ') : '')); if (wrong.length) bad++; };

const sw = read('sw.js'), html = read('index.html');
const v = [read('js/app.js').match(/APP_VERSION = '(v\d+)/)?.[1], sw.match(/VERSION = 'dirttype-(v\d+)/)?.[1]];
check(`one version everywhere (${v[0]})`, v[0] && v[0] === v[1] ? [] : v);
const shell = [...sw.match(/const SHELL = \[(.*?)\];/s)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
check('every listed file exists', shell.filter((f) => f !== './' && !existsSync(ROOT + f)));
check('no file is listed twice', shell.filter((f, i) => shell.indexOf(f) !== i)); // the browser refuses the whole list

// Follow the imports from js/app.js
const used = new Set();
(function walk(f) {
  if (used.has(f)) return;
  used.add(f);
  const src = read(f);
  for (const [, to] of src.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) walk(new URL(to, 'http://x/' + f).pathname.slice(1));
})('js/app.js');
check('every module is kept for no signal', [...used].filter((f) => !shell.includes(f)));
const pre = [...html.matchAll(/modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
check('every module is preloaded', [...used].filter((f) => !pre.includes(f)));
check('nothing unused is listed', [...new Set([...shell.filter((f) => f.endsWith('.js') && !f.startsWith('vendor/')), ...pre])].filter((f) => !used.has(f)));
check('every module in js/ is used', readdirSync(ROOT + 'js').filter((f) => f.endsWith('.js') && !used.has('js/' + f)));
process.exit(bad ? 1 : 0);
