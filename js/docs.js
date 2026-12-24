// The privacy and terms pages, shown in a sheet inside the app. Following the link instead would leave the app, and
// from the home screen on an iPhone there's no way back and a ride being recorded would be cut off.
// They're plain pages too (privacy.html, terms.html), so they can be read, linked and found without the app.

const $ = (id) => document.getElementById(id);

export function initDocs() {
  const sheet = $('docSheet'), body = $('docBody');
  async function open(href) {
    let main = null;
    try {
      const page = new DOMParser().parseFromString(await (await fetch(href)).text(), 'text/html');
      main = page.querySelector('main');
    } catch { /* shown below */ }
    body.replaceChildren(main ? document.adoptNode(main) : "Couldn't open this page. Try again with a connection.");
    for (const a of body.querySelectorAll('a:not([data-doc])')) { a.target = '_blank'; a.rel = 'noopener'; }
    if (!sheet.open) sheet.showModal();
    body.scrollTop = 0;
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-doc]');
    if (!a) return;
    e.preventDefault();
    open(a.getAttribute('href'));
  });
  $('docClose').onclick = () => sheet.close();
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); }); // a tap beside the sheet
}
