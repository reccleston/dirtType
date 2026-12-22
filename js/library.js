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

// ---------- Rename and delete, folded away under each row (⋯). Both lists use it; only one row is open at a time. ----------
/** The ⋯ button and the fold for a row; the row itself carries data-id. what: 'route' or 'ride'; name: safe to put in HTML */
export const rowMenu = (what, name) =>
  `<button type="button" class="lib-more" data-x="more" aria-expanded="false" aria-label="Rename or delete ${name}">⋯</button>` +
  `<div class="lib-fold" inert><div><div class="lib-acts">${choices(what)}</div></div></div>`;
const choices = (what) =>
  `<button type="button" data-x="rename">Rename</button><button type="button" class="trash" data-x="delete" title="Delete this ${what}" aria-label="Delete this ${what}"></button>`;

/**
 * Handles taps on those buttons in el, and leaves the rest alone.
 * nameOf(id): the name to start from · rename(id, name) and remove(id): true once it's done · refresh(): draw the list again
 */
export function wireRowMenus(el, what, { nameOf, rename, remove, refresh }) {
  const acts = (row) => row.querySelector('.lib-acts');
  function fold(row, open) {
    row.querySelector('.lib-fold').inert = !open; // the styles do the moving
    row.querySelector('.lib-more').setAttribute('aria-expanded', String(open));
  }
  function toggle(row) {
    const open = row.querySelector('.lib-fold').inert;
    for (const other of el.querySelectorAll('[data-id]')) if (other !== row) fold(other, false);
    if (open) acts(row).innerHTML = choices(what); // it may have been left halfway through a rename
    fold(row, open);
    if (open) setTimeout(() => { if (row.isConnected) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 320); // the last row opens below the edge
  }
  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('.lib-more, .lib-fold [data-x]'), row = btn?.closest('[data-id]');
    if (!row) return;
    const id = row.dataset.id, x = btn.dataset.x;
    if (x === 'more') toggle(row);
    else if (x === 'rename') {
      acts(row).innerHTML = `<input maxlength="80" aria-label="Name of this ${what}"><button type="button" class="primary" data-x="renamed">OK</button>`;
      const input = acts(row).querySelector('input');
      input.value = nameOf(id); input.focus(); input.select();
      input.onkeydown = (k) => { if (k.key === 'Enter') acts(row).querySelector('button').click(); };
    } else if (x === 'renamed') {
      btn.disabled = true;
      const ok = await rename(id, acts(row).querySelector('input').value.trim());
      btn.disabled = false;
      if (!ok) return;
      fold(row, false);
      setTimeout(() => { if (!el.querySelector('.lib-fold:not([inert])')) refresh(); }, 320); // once it's closed, unless another was opened
    } else if (x === 'delete') { // asks in place
      acts(row).innerHTML = `<span>Delete this ${what}?</span><button type="button" data-x="keep">Keep</button><button type="button" class="trash danger" data-x="deleted" title="Yes, delete it" aria-label="Yes, delete it"></button>`;
    } else if (x === 'keep') fold(row, false);
    else if (x === 'deleted' && await remove(id)) refresh();
  });
}
