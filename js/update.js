// Switching to a new version. The service worker (sw.js) keeps the whole app on the phone and opens it from there,
// so it starts at once without signal. When there's a newer version it is downloaded in the background; then:
//  - just opened and nothing touched yet: the page reloads by itself, so you're on the new version right away
//  - otherwise a tap on the message reloads, and if you don't, the next opening has it. Nothing is interrupted.

const SOON = 15e3;
const CHECK = 3600e3;

/** busy(): true while a reload would lose something · offer(reload): show "new version ready" */
export function initUpdates({ busy, offer }) {
  const sw = navigator.serviceWorker;
  if (!sw || location.protocol === 'file:') return;
  const opened = Date.now();
  let touched = false, hadOne = !!sw.controller, checked = Date.now();
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { touched = true; }, { once: true, capture: true });

  sw.addEventListener('controllerchange', () => {
    if (!hadOne) { hadOne = true; return; } // the very first visit: this page is already the newest
    // Never twice in a row by itself, even if the server alternates between two versions for a while
    let last = 0;
    try { last = +sessionStorage.getItem('dirttype:reloaded') || 0; } catch { /* storage is off */ }
    if (!touched && !busy() && Date.now() - opened < SOON && Date.now() - last > 60e3) {
      try { sessionStorage.setItem('dirttype:reloaded', String(Date.now())); } catch { return offer(() => location.reload()); }
      location.reload();
    } else if (!busy()) offer(() => location.reload());
  });

  sw.register('sw.js').then((reg) => {
    // This page has all its files by now, so a new version that's ready may take over
    const take = () => { if (sw.controller) reg.waiting?.postMessage('switch'); };
    take();
    reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', take));
    // A home-screen app can stay open for days: look again when you come back to it
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - checked < CHECK) return;
      checked = Date.now();
      reg.update().catch(() => {});
    });
  }).catch(() => {});
}
