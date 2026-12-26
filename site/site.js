// The tabs above the demo drive the real page through its URL. The chosen tab is in the URL of this page.
const frame = document.querySelector('iframe'), panel = document.getElementById('live'), tabs = [...document.querySelectorAll('[role=tab]')];
const mark = t => {
  for (const x of tabs) { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; }
  panel.setAttribute('aria-labelledby', t.id);
};
const pick = (t, focus) => {
  mark(t); if (focus) t.focus();
  const u = new URL(location); if (t.dataset.view) u.searchParams.set('view', t.dataset.view); else u.searchParams.delete('view'); history.replaceState(null, '', u);
  // A plain change of the hash scrolls this page to the frame.
  const w = frame.contentWindow; w.history.replaceState(null, '', '#' + t.dataset.hash); w.dispatchEvent(new w.HashChangeEvent('hashchange'));
};
const first = tabs.find(t => t.dataset.view && t.dataset.view === new URLSearchParams(location.search).get('view')); if (first) { mark(first); frame.src = `demo/#${first.dataset.hash}`; }
tabs.forEach((t, i) => {
  t.addEventListener('click', () => pick(t));
  t.addEventListener('keydown', e => { const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]; if (n === undefined) return; e.preventDefault(); pick(tabs[(n + tabs.length) % tabs.length], true); });
});
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', async () => {
  await navigator.clipboard.writeText(b.previousElementSibling.textContent);
  b.textContent = 'Copied'; clearTimeout(b.t); b.t = setTimeout(() => { b.textContent = 'Copy'; }, 1600);
});
const table = document.getElementById('results'), more = document.querySelector('.more'), all = more.textContent;
table.classList.add('capped'); more.hidden = false;
more.addEventListener('click', () => { const capped = table.classList.toggle('capped'); more.setAttribute('aria-expanded', !capped); more.textContent = capped ? all : 'Show fewer results'; });
