// The steps above the demo drive the real page through its URL. The step is in this page's URL too, so a link can open one.
const frame = document.querySelector('iframe'), panel = document.getElementById('live'), tabs = [...document.querySelectorAll('[role=tab]')];
const pick = (t, focus) => {
  for (const x of tabs) { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; }
  panel.setAttribute('aria-labelledby', t.id); if (focus) t.focus();
  const u = new URL(location); if (t === tabs[0]) u.searchParams.delete('step'); else u.searchParams.set('step', t.dataset.step); history.replaceState(null, '', u);
  // A plain change of the hash scrolls this page to the frame.
  const w = frame.contentWindow; w.history.replaceState(null, '', '#' + t.dataset.hash); w.dispatchEvent(new w.HashChangeEvent('hashchange'));
};
tabs.forEach((t, i) => {
  t.addEventListener('click', () => pick(t));
  t.addEventListener('keydown', e => { const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]; if (n === undefined) return; e.preventDefault(); pick(tabs[(n + tabs.length) % tabs.length], true); });
});
for (const b of document.querySelectorAll('[data-copy-block]')) b.addEventListener('click', async () => {
  await navigator.clipboard.writeText(b.closest('.block').querySelector('pre').textContent);
  b.textContent = 'Copied'; clearTimeout(b.t); b.t = setTimeout(() => { b.textContent = 'Copy'; }, 1600);
});
const first = tabs.find(t => t.dataset.step === new URLSearchParams(location.search).get('step'));
if (first && first !== tabs[0]) { const go = () => pick(first); if (frame.contentDocument?.readyState === 'complete' && frame.contentWindow.location.pathname.endsWith('/demo/')) go(); else frame.addEventListener('load', go, { once: true }); }
const more = document.getElementById('more'), results = document.getElementById('results'), closed = more.textContent;
more.addEventListener('click', () => { const few = results.classList.toggle('few'); more.setAttribute('aria-expanded', !few); more.textContent = few ? closed : 'Show fewer results'; });
