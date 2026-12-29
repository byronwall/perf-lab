/* Runs in a page before its own scripts. Chrome's trace says what caused what (src/steps.ts). This file adds only what the trace cannot say:
   what a person clicked, which request went to a recorded server, and the few steps that Chrome does not link (message channels, images).
   It keeps no times. Each note is a stamp in the trace, `perfly <doc> <what>`, on the exact clock of the trace and on the thread that did it. */
(() => {
  if (window.__perfly) return;
  const doc = Math.random().toString(36).slice(2, 10), stamp = (f => s => f(`perfly ${doc} ${s}`))(console.timeStamp.bind(console));
  let count = 0;
  /** A step was made here. The code that makes it is found by the time of the stamp. */
  const made = o => { stamp(`+${++count} ${JSON.stringify(o)}`); return count; };
  /** The step runs, from here to the end of the callback, or to `back`. */
  const into = id => stamp(`>${id}`), back = () => stamp('<');
  const patch = (o, k, make) => { const f = o?.[k]; if (typeof f !== 'function') return; const w = make(f); try { Object.defineProperty(w, 'name', { value: f.name }); w.toString = () => Function.prototype.toString.call(f); o[k] = w; } catch {} };

  // A delay before the answer, such as for a search box: perfly waits for it. A timer that a timer set can go on for ever, so it does not count.
  const soon = new Set(); let inTimer = false, heard = 0;
  patch(window, 'setTimeout', f => function setTimeout(cb, ms, ...a) {
    if (inTimer || ms > 1000) return f.call(this, cb, ms, ...a);
    const id = f.call(this, function (...x) { soon.delete(id); inTimer = true; try { typeof cb === 'function' ? cb.apply(this, x) : (0, eval)(cb); } finally { inTimer = false; } }, ms, ...a);
    soon.add(id); return id;
  });
  patch(window, 'clearTimeout', f => function clearTimeout(id) { soon.delete(id); return f.call(this, id); });

  // A server on this machine can be recorded too. The header links its request to the code that asked.
  const local = u => u.origin === location.origin && /^(localhost|127\.|\[::1\]|.*\.localhost$)/.test(u.hostname), ref = () => `page-${doc}:r${made({ type: 'ref' })}`;
  patch(window, 'fetch', f => function fetch(input, init) {
    try { if (local(new URL(input?.url ?? input, location.href))) { const h = new Headers(init?.headers ?? input?.headers); h.set('x-perfly-root', ref()); init = { ...init, headers: h }; } } catch {}
    return f.call(this, input, init);
  });
  const urls = new WeakMap(), X = XMLHttpRequest.prototype;
  patch(X, 'open', f => function open(m, u, ...a) { try { urls.set(this, new URL(u, location.href)); } catch {} return f.call(this, m, u, ...a); });
  patch(X, 'send', f => function send(b) { const u = urls.get(this); if (u && local(u)) this.setRequestHeader('x-perfly-root', ref()); return f.call(this, b); });

  // React's scheduler uses a channel. A message is answered in the order it was sent.
  const peer = new WeakMap(), sent = new WeakMap(), MC = window.MessageChannel;
  window.MessageChannel = class MessageChannel extends MC { constructor() { super(); const { port1: a, port2: b } = this; for (const [x, y] of [[a, b], [b, a]]) { const q = []; sent.set(x, q); peer.set(x, y); y.addEventListener('message', () => { const n = q.shift(); if (n) into(n); }); } } };
  patch(MessagePort.prototype, 'postMessage', f => function postMessage(...a) { sent.get(this)?.push(made({ kind: 'tick', type: 'MessageChannel' })); return f.apply(this, a); });

  // An image that a script makes and waits for. Its listener comes before those of the program, so their code belongs to this step.
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'), asked = new WeakMap(), look = i => { asked.set(i, 0); for (const t of ['load', 'error']) i.addEventListener(t, () => { const n = asked.get(i); if (n) into(n); }); return i; };
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) { if (asked.has(this)) asked.set(this, made({ kind: 'io', type: 'image', io: 'net', detail: `image ${/^(data|blob):/.test(v) ? 'made in the page' : String(v).split('?')[0].split('/').at(-1)}` })); src.set.call(this, v); } });
  const I = window.Image; window.Image = function Image(...a) { return look(new I(...a)); }; window.Image.prototype = I.prototype; // so that every image is still an `instanceof Image`
  patch(Document.prototype, 'createElement', f => function createElement(t, ...a) { const e = f.call(this, t, ...a); return e instanceof HTMLImageElement ? look(e) : e; });

  // A worker can come from text that the page holds. Its address says nothing, so keep how the text starts and which source map it names.
  const texts = {};
  patch(URL, 'createObjectURL', f => function createObjectURL(b) { const u = f.call(this, b); if (/javascript/.test(b?.type)) b.text().then(t => { texts[u] = { size: b.size, head: t.slice(0, 300), map: [...t.matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1] }; }); return u; });
  if (window.Worker) { const W = window.Worker; window.Worker = class Worker extends W { constructor(u, o) { super(u, o); this.addEventListener('message', () => { heard++; }); } }; }

  // What a person does. One press of the button or of a key is one action, with all the events that follow it at once.
  // The text of an editor is what a person typed, and that is not saved, also not as a part of the box round it.
  const typed = t => t?.isContentEditable || t?.querySelector?.('[contenteditable]:not([contenteditable=false])');
  const name = e => { const t = e.target?.isContentEditable ? e.target : e.target?.closest?.('button,a,[role=button],[role=tab],[role=option],[role=row],input,select,textarea,label,tr,li') ?? e.target, s = t?.getAttribute?.('aria-label') || t?.id && '#' + t.id || t?.name || (typed(t) ? '' : t?.innerText ?? '').trim().split('\n')[0].slice(0, 40) || t?.tagName?.toLowerCase() || 'page'; return `${e.type === 'keydown' ? 'key ' + (e.key.length === 1 ? 'press' : e.key) + ' in' : e.type === 'pointerdown' ? 'press' : e.type} ${s}`; };
  let last = -Infinity;
  for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick', 'keydown', 'keyup', 'input', 'change', 'drop']) window.addEventListener(type, e => {
    if (!e.isTrusted) return;
    const join = !/^(pointerdown|keydown|drop)$/.test(type) && e.timeStamp - last < 250; if (!join && /^(pointerup|keyup)$/.test(type)) return;
    last = e.timeStamp; stamp(`!${++count} ${JSON.stringify({ type, name: name(e), t: e.timeStamp, join })}`);
  }, true);

  // The SDK's names work in a page too. A number stands for the step that called: src/steps.ts finds its root.
  const store = { v: -1, getStore() { return this.v; }, run(v, f) { const o = this.v; this.v = v; try { return f(); } finally { this.v = o; } } };
  window[Symbol.for('perfly')] = { inSpan: store, inRoot: { getStore: () => made({ kind: 'immediate', type: 'handoff' }), run: (_, f) => f() },
    openSpan(name, attrs) { stamp(`[${++count} ${JSON.stringify({ name, attrs })}`); return count; }, closeSpan(s, attrs) { stamp(`]${s} ${JSON.stringify({ attrs })}`); },
    openRoot: (_, name, attrs) => made({ kind: 'immediate', type: 'job', name, attrs }), closeRoot(r) { stamp(`x${r}`); }, enterRoot(_, r) { into(r); }, leave: back,
    note(attrs) { stamp(`# ${JSON.stringify(attrs)}`); }, usable() { stamp('x'); }, handoff: () => 0, resource: () => 0, ask: () => 0, grant() {}, release() {} };

  const sync = () => { performance.mark(`perfly-sync-${doc}`); return performance.now(); };
  window.__perfly = { texts,
    take: () => ({ doc, origin: performance.timeOrigin, sync: sync(), end: performance.now(), loaded: performance.getEntriesByType('navigation')[0]?.loadEventEnd || performance.now(), url: location.href, title: document.title, texts }),
    /** perfly asks if the thread is free. The task of the question counts for nobody. The answer: how many messages came, and is a short timer still to come. */
    ping: () => { stamp('?'); return [heard, soon.size]; } };
  // A link can replace the whole document. Its stamps are in the trace, and the rest goes out before that. At `pagehide` Chrome no longer listens.
  if (window === window.top) addEventListener('beforeunload', () => window.__perflyLeft?.(JSON.stringify(window.__perfly.take())));
})();
