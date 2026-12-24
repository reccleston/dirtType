// Looks for things that must never be published: keys and passwords, ride and location files, precise coordinates,
// email addresses, and folder names from someone's computer. Also checks that every server the app can contact is
// allowed in index.html and explained in privacy.html. Read-only and offline.
//
//   node tools/privacy-check.mjs             the files as they are now (tracked, plus new ones not ignored)
//   node tools/privacy-check.mjs --history   also every version ever committed, and who committed it
//
// It names the file and line but never prints what it found, because the results are public too.

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const git = (...a) => execFileSync('git', a, { cwd: ROOT, maxBuffer: 1 << 30 });
const lines = (b) => b.toString().split('\n').filter(Boolean);
const found = new Set();
const report = (where, what) => found.add(`${where}: ${what}`);

// Published on purpose. Anything added here is public for good, so ask the owner first.
const ALLOWED_FILES = /^samples\/(calmer-than\.gpx|replay-demo\/)/;
// Old versions looked at by hand and found harmless: the start of the version's git hash, and why.
const REVIEWED = {
  '2eb79ae7': 'a public bike park, the test trail of the first version',
};
const LOCATION_FILE = /\.(gpx|tcx|fit|kml|kmz|zip|csv)$|^routes\/|(^|\/)replay-cache\.json$/i;
const KEY_FILE = /\.(pem|der|key|p12|pfx|keystore)$|(^|\/)\.env/i;
const BINARY = /\.(png|jpe?g|ico|zip|fit|gif|woff2?)$/i;

const RULES = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an access key or token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|sk-[\w-]{20,}|sk_live_\w{16,}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{15,}\.eyJ[\w-]{15,})/],
  ['a password or API key', /\b(api[_-]?key|secret|passw(or)?d|access[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  ["a folder on someone's computer", /(\/Users\/|\/home\/|C:\\Users\\)(?!you\b|user\b|name\b|<)[\w.-]+/],
];
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const OK_EMAIL = /@(users\.)?noreply\.github\.com$|^noreply@|@example\.(com|org)$|^git@github\.com$|@\d+(\.\d+)*$/i; // the last: leaflet@1.9.4
// Two numbers with 4+ decimals close together: a place to within about 10 m. Sums that merely look like one rarely pair up.
const COORDS = /(-?\d{1,2}\.\d{4,})["'\s,;:|]+(?:l(?:on|ng)(?:gitude)?["'\s:=]+)?(-?\d{1,3}\.\d{4,})/gi;
const MADE_UP = (lat, lon) => Math.abs(lat - 40) < 0.2 && Math.abs(lon + 100) < 0.2; // the empty field the tests use

function scan(name, text, where = name) {
  if (ALLOWED_FILES.test(name) || BINARY.test(name) || name.startsWith('vendor/')) return;
  text.split('\n').forEach((line, i) => {
    const at = `${where} line ${i + 1}`;
    for (const [what, re] of RULES) if (re.test(line)) report(at, what);
    for (const [m] of line.matchAll(EMAIL)) if (!OK_EMAIL.test(m)) report(at, 'an email address');
    for (const [, a, b] of line.matchAll(COORDS)) if (Math.abs(a) <= 90 && Math.abs(b) <= 180 && Math.abs(b) >= 5 && !MADE_UP(+a, +b)) report(at, 'precise coordinates');
  });
}
function scanName(name, where = name) {
  if (LOCATION_FILE.test(name) && !ALLOWED_FILES.test(name)) report(where, 'a ride or location file');
  if (KEY_FILE.test(name)) report(where, 'a key or settings file that is usually secret');
}

// ---- The files now ----
const files = lines(git('ls-files', '--cached', '--others', '--exclude-standard')).filter((f) => existsSync(ROOT + f));
for (const f of files) { scanName(f); if (!BINARY.test(f)) scan(f, readFileSync(ROOT + f, 'utf8')); }

// ---- The servers the app contacts, against index.html's allow list and privacy.html ----
const read = (f) => readFileSync(ROOT + f, 'utf8');
const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
const told = new Set([...read('privacy.html').matchAll(/data-hosts="([^"]*)"/g)].flatMap((m) => m[1].split(' ')).filter(Boolean));
const allowed = new Set([...csp.matchAll(/https:\/\/([\w.*-]+)/g)].map((m) => m[1].replace(/^\*\./, '')));
const LINKS = /^(www\.opengis\.net|www\.garmin\.com|www\.topografix\.com|reccleston\.github\.io|www\.w3\.org)$/; // names in file formats, never fetched
const contacted = new Set();
for (const f of files.filter((x) => /^js\/.*\.js$/.test(x))) {
  const src = read(f).replace(/<a href=\\?"https?:[^>]*>/g, '').replace(/^\s*\/\/.*$/gm, ''); // links you tap, and comments, aren't requests
  for (const [, h] of src.matchAll(/https?:\/\/((?:\{s\}\.)?[\w.-]+\.[a-z]{2,})/gi)) {
    const host = h.replace('{s}.', '').toLowerCase();
    if (!LINKS.test(host)) contacted.add(host);
  }
}
for (const h of contacted) {
  if (!allowed.has(h)) report(h, "contacted by the app but not allowed in index.html's Content-Security-Policy");
  if (!told.has(h)) report(h, "contacted by the app but not explained in privacy.html");
}
for (const h of allowed) if (!contacted.has(h)) report(h, 'allowed in index.html but no longer used');
for (const h of told) if (!contacted.has(h)) report(h, 'listed in privacy.html but no longer used');
for (const [, tag] of read('index.html').matchAll(/<((?:script|link|img|iframe)\b[^>]*https?:\/\/[^>]*)>/g)) report('index.html', `loads something from another site (${tag.split(' ')[0]})`);

// ---- Every version ever committed ----
let versions = 0, commits = 0;
if (process.argv.includes('--history')) {
  // A shortened clone would pass without having looked at everything
  if (git('rev-parse', '--is-shallow-repository').toString().trim() === 'true') report('history', 'this copy is missing old commits; run `git fetch --unshallow` first');
  const blobs = lines(git('rev-list', '--objects', '--all')).map((l) => [l.slice(0, 40), l.slice(41)]).filter(([, name]) => name);
  // All of them from one git process: "<hash> <type> <size>\n<content>\n", in the order asked
  const all = execFileSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: blobs.map(([h]) => h).join('\n') + '\n', maxBuffer: 1 << 30 });
  let at = 0;
  for (const [hash, name] of blobs) {
    const eol = all.indexOf(10, at), [, type, size] = all.toString('latin1', at, eol).split(' ');
    const start = eol + 1;
    at = start + +size + 1;
    if (type !== 'blob') continue;
    versions++;
    if (REVIEWED[hash.slice(0, 8)]) continue;
    const where = `${name} (old version ${hash.slice(0, 8)})`;
    scanName(name, where);
    if (!BINARY.test(name) && !ALLOWED_FILES.test(name)) scan(name, all.toString('utf8', start, at - 1), where);
  }
  for (const l of lines(git('log', '--all', '--format=%h %ae %ce'))) {
    commits++;
    const [h, ...mails] = l.split(' ');
    if (mails.some((m) => !OK_EMAIL.test(m))) report(`commit ${h}`, 'a personal email address as author');
  }
  for (const c of git('log', '--all', '--format=%h%x00%B%x01').toString().split('\x01')) {
    const [h, body] = c.trim().split('\0');
    if (body) scan('commit message', body, `message of commit ${h}`);
  }
}

console.log(`Checked ${files.length} files and ${contacted.size} servers${commits ? `, ${versions} old file versions and ${commits} commits` : ''}.`);
if (found.size) {
  console.log(`\n${found.size} to look at:\n` + [...found].map((f) => '  ✗ ' + f).join('\n'));
  console.log('\nBefore pushing: take it out of the commit too, not only the file, because old versions stay readable.');
  process.exit(1);
}
console.log('✓ Nothing private found.');
