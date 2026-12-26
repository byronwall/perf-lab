// The steps above the demo drive the real page through its URL. The site has no other state.
const frame = document.querySelector('iframe'), panel = document.getElementById('live'), tabs = [...document.querySelectorAll('[role=tab]')];
const pick = (t, focus) => {
  for (const x of tabs) { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; }
  panel.setAttribute('aria-labelledby', t.id); if (focus) t.focus();
  // A plain change of the hash scrolls this page to the frame.
  const w = frame.contentWindow; w.history.replaceState(null, '', '#' + t.dataset.hash); w.dispatchEvent(new w.HashChangeEvent('hashchange'));
};
tabs.forEach((t, i) => {
  t.addEventListener('click', () => pick(t));
  t.addEventListener('keydown', e => { const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]; if (n === undefined) return; e.preventDefault(); pick(tabs[(n + tabs.length) % tabs.length], true); });
});
for (const b of document.querySelectorAll('[data-copy], [data-copy-block]')) b.addEventListener('click', async () => {
  await navigator.clipboard.writeText(b.dataset.copy ?? b.closest('.block').querySelector('pre').textContent);
  b.textContent = 'Copied'; clearTimeout(b.t); b.t = setTimeout(() => { b.textContent = 'Copy'; }, 1600);
});
const top_ = document.querySelector('.top'), line = () => top_.classList.toggle('line', scrollY > 4); addEventListener('scroll', line, { passive: true }); line();
