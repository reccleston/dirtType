// Offline check of js/net.js (time limits, leaving a failing service alone) and js/store.js keep() (full storage).
import { createServer } from 'node:http';
let online = null;
globalThis.addEventListener = (ev, fn) => { if (ev === 'online') online = fn; };
const { fetchIn, resting } = await import('../js/net.js');
const { keep } = await import('../js/store.js');

let bad = 0;
const check = (what, ok) => { console.log(ok ? '✓' : '✗', what); if (!ok) bad++; };
const fails = (p) => p.then(() => null, (e) => e.name);

const srv = createServer((q, r) => {
  if (q.url === '/ok') r.end('hello');
  if (q.url === '/stall') { r.write('hel'); } // headers and a bit of the body, then silence
  // '/silent' is never answered
}).listen(0);
await new Promise((r) => srv.once('listening', r));
const at = `http://127.0.0.1:${srv.address().port}`;

check('an answer in time comes through', await (await fetchIn(2000, at + '/ok')).text() === 'hello');
check('a silent service gives up as a timeout', await fails(fetchIn(150, at + '/silent')) === 'TimeoutError');
check('an answer that stalls halfway gives up too', await fails(fetchIn(150, at + '/stall').then((r) => r.text())) === 'TimeoutError');
const ctl = new AbortController(); setTimeout(() => ctl.abort(), 50);
check('cancelling is still an AbortError', await fails(fetchIn(2000, at + '/silent', { signal: ctl.signal })) === 'AbortError');
srv.closeAllConnections(); srv.close();

const t = 1e6, r = resting({ key: 1000, fails: 3, rest: 5000, max: 15000 });
r.fail('a', null, t);
check('one failure: only the same thing waits', r.is('a', t + 999) && !r.is('a', t + 1001) && !r.is('b', t));
r.fail('b', null, t); r.fail('c', null, t);
check('three in a row: the whole service rests', r.is('new', t + 4999) && !r.is('new', t + 5001));
r.fail('d', new DOMException('', 'TimeoutError'), t + 6000);
check('one silent request rests it at once, for twice as long', r.is('new', t + 15999) && !r.is('new', t + 16001));
r.fail('e', new DOMException('', 'TimeoutError'), t + 20000);
check('...but never longer than the limit', r.is('new', t + 34999) && !r.is('new', t + 35001));
online();
check('the signal coming back ends every rest', !r.is('new', t + 20001) && !r.is('e', t + 20001));
r.fail('a', null, t); r.fail('b', null, t); r.ok('b'); r.fail('c', null, t);
check('an answer in between starts the count over', !r.is('new', t));

// A phone storage with room for 10 characters
const box = {};
Object.defineProperties(box, {
  setItem: { value(k, v) { const n = Object.entries(box).reduce((s, [a, b]) => s + (a === k ? 0 : b.length), 0); if (n + v.length > 10) throw new DOMException('', 'QuotaExceededError'); box[k] = v; } },
  removeItem: { value(k) { delete box[k]; } },
});
globalThis.localStorage = box;
keep('soil:1', '12345678');
check('full storage: soil makes room for a report', keep('dirttype:reports', '12345') && !box['soil:1'] && box['dirttype:reports'] === '12345');
check('...and a report is never thrown out for soil', !keep('soil:2', '1234567') && box['dirttype:reports'] === '12345');
check('too big for everything: says so, and keeps the old copy', !keep('dirttype:reports', '12345678901') && box['dirttype:reports'] === '12345');

console.log(bad ? `\n${bad} failed` : '\nAll good');
process.exit(bad ? 1 : 0);
