// Asking outside services without getting stuck on one. On a weak signal a request can hang for minutes, and a
// service can accept the connection and never answer. So every request has a time limit, and a service that keeps
// failing is left alone for a while: the app goes on without it instead of waiting for it again and again.

/**
 * fetch with a time limit that covers reading the answer too. opts.signal still cancels it.
 * When time runs out the error is a plain one (not an AbortError, which means "the user moved on").
 */
export function fetchIn(ms, url, opts = {}) {
  const ctl = new AbortController();
  const outer = opts.signal;
  if (outer?.aborted) ctl.abort(outer.reason);
  outer?.addEventListener('abort', () => ctl.abort(outer.reason), { once: true });
  // Not cleared when the headers arrive: the body can stall as well. Aborting a finished request does nothing.
  setTimeout(() => ctl.abort(new DOMException('no answer in time', 'TimeoutError')), ms);
  return fetch(url, { ...opts, signal: ctl.signal }).catch((e) => {
    // Older Safari reports every abort as AbortError, whatever the reason
    if (e.name === 'AbortError' && !outer?.aborted) throw new DOMException('no answer in time', 'TimeoutError');
    throw e;
  });
}

const all = new Set();

/**
 * Remembers which requests to a service failed lately.
 * One that didn't answer at all counts as enough by itself: each try costs the full time limit.
 * key: wait before asking for the same thing again · fails: this many failures in a row rest the whole service ·
 * rest: for how long, doubling each time up to max.
 */
export function resting({ key = 60e3, fails = 3, rest = 60e3, max = 15 * 60e3 } = {}) {
  const failed = new Map(); // what was asked -> when to try again
  let row = 0, until = 0, next = rest;
  const r = {
    /** True while it's better not to ask (for this, or at all) */
    is: (k, t = Date.now()) => t < until || t < (failed.get(k) ?? 0),
    ok(k) { failed.delete(k); row = 0; until = 0; next = rest; },
    fail(k, e = null, t = Date.now()) {
      if (failed.size > 500) failed.clear();
      failed.set(k, t + key);
      row += e?.name === 'TimeoutError' ? fails : 1;
      if (row >= fails && t >= until) { until = t + next; next = Math.min(max, next * 2); row = 0; }
    },
    clear() { failed.clear(); row = 0; until = 0; next = rest; },
  };
  all.add(r);
  return r;
}

// The signal came back: everything may work again, so nobody has to wait out a rest
globalThis.addEventListener?.('online', () => all.forEach((r) => r.clear()));
