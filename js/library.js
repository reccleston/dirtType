// The Saved sheet: one place for what you keep in the app, one tab per kind (Routes, Activities).
// Each tab draws its own list; the tab bar shows only when there's more than one.

const $ = (id) => document.getElementById(id);

export function initLibrary() {
  const sheet = $('library');
  const tabs = []; // { id, label, render(el) }
  let current = null, drawing = null;

  /** Draw the open tab again (after a change in its list). */
  function refresh() {
    $('libTabs').classList.toggle('hidden', tabs.length < 2);
    $('libTabs').replaceChildren(...tabs.map((t) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = t.label;
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t === current));
      b.classList.toggle('on', t === current);
      b.onclick = () => show(t.id);
      return b;
    }));
    if (tabs.length === 1) $('libTitle').textContent = `Saved ${tabs[0].label.toLowerCase()}`;
    else $('libTitle').textContent = 'Saved';
    // Each drawing gets its own element, shown once it's ready: a slow list never lands on the other tab
    const el = document.createElement('div'), tab = current;
    drawing = el;
    Promise.resolve(tab?.render(el)).then(() => { if (drawing === el) $('libBody').replaceChildren(el); });
  }
  function show(id) {
    current = tabs.find((t) => t.id === id) || current || tabs[0];
    $('libBody').scrollTop = 0;
    $('libBody').replaceChildren();
    refresh();
  }
  function open(id) {
    show(id);
    if (!sheet.open) sheet.showModal();
  }
  const close = () => sheet.close();

  $('btnLibrary').onclick = () => open();
  $('libClose').onclick = close;
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); }); // a tap beside the sheet

  return { open, close, refresh, isOpen: () => sheet.open, addTab: (tab) => { tabs.push(tab); current ||= tab; } };
}
