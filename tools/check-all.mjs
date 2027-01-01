// Runs every offline check at once (nothing is asked from any server) and shows only what failed.
// Also run by GitHub on every pull request (.github/workflows/checks.yml).
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
const DIR = new URL('./', import.meta.url).pathname;
const ONLINE = ['rwis-check.mjs', 'soil-check.mjs']; // these download weather and sensor data: run them by hand, rarely
const list = readdirSync(DIR).filter((f) => /-check\.mjs$/.test(f) && !ONLINE.includes(f)).sort();
const done = await Promise.all(list.map((f) => new Promise((res) => {
  execFile(process.execPath, [DIR + f], { timeout: 110e3, maxBuffer: 1 << 26 }, (err, out, errOut) => res({ f, err, out: out + errOut }));
})));
for (const { f, err, out } of done) console.log(err ? `✗ ${f}\n${out.trim().replace(/^/gm, '    ')}` : `✓ ${f}`);
const bad = done.filter((d) => d.err).length;
console.log(bad ? `\n${bad} of ${list.length} failed` : `\nAll ${list.length} passed`);
process.exit(bad ? 1 : 0);
