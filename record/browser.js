/* Runs in a page and in each of its workers, before their own scripts. Chrome has no hook for promises, so this names the steps a page takes between tasks
   (timers, fetch, XHR, frames, messages, events). Code after an `await` runs in the task that settled the promise, so it belongs to
   the step that this file saw start there. The task limits, and which message ran where, come from Chrome's trace (src/browser.ts). */
(() => {
  const page = typeof document !== 'undefined', window = globalThis; // a worker has no window
  if (window.__perfly) return;
  const S = window.__perfly = { doc: Math.random().toString(36).slice(2, 10), nodes: [], enters: [], roots: [], spans: [], marks: [], cur: -1, rootOf: [], soon: new Set(), heard: 0 };
  const now = () => performance.now(), native = { setTimeout, raf: window.requestAnimationFrame };
  const where = below => { const o = {}, l = Error.stackTraceLimit; Error.stackTraceLimit = 12; Error.captureStackTrace(o, below); Error.stackTraceLimit = l; return o; };
  const live = () => S.cur < 0 ? -1 : S.rootOf[S.cur];
  function node(kind, type, below, more) { const id = S.nodes.push({ kind, type, init: now(), after: S.enters.length, at: where(below), ...more }) - 1; S.rootOf[id] = live(); return id; }
  // The clock of a page is rounded to 0.1 ms, and a task can be shorter. The stamp has the exact time in Chrome's trace, in the order of `enters`.
  const stamp = console.timeStamp.bind(console, `perfly-${S.doc}`), began = id => { S.enters.push([id, now()]); stamp(); };
  function enter(id) { S.cur = id; began(id); }
  const patch = (o, k, make) => { const f = o?.[k]; if (typeof f !== 'function') return; const w = make(f); try { Object.defineProperty(w, 'name', { value: f.name }); w.toString = () => Function.prototype.toString.call(f); o[k] = w; } catch {} };
  const call = (f, self, a) => typeof f === 'function' ? f.apply(self, a) : (0, eval)(f);

  patch(window, 'setTimeout', f => function setTimeout(cb, ms = 0, ...a) {
    const n = node('timer', 'setTimeout', setTimeout, { delay: Math.max(0, +ms || 0) }), first = S.cur < 0 || S.nodes[S.cur].kind !== 'timer';
    const id = f.call(this, function (...x) { S.soon.delete(id); enter(n); call(cb, this, x); }, ms, ...a);
    if (first && !(ms > 1000)) S.soon.add(id); // a delay before the answer, such as for a search box. A timer that a timer set can go on for ever.
    return id;
  });
  patch(window, 'clearTimeout', f => function clearTimeout(id) { S.soon.delete(id); return f.call(this, id); });
  patch(window, 'setInterval', f => function setInterval(cb, ms = 0, ...a) { let n = node('timer', 'setInterval', setInterval, { delay: Math.max(0, +ms || 0) }); return f.call(this, function (...x) { enter(n); n = node('timer', 'setInterval', setInterval, { delay: Math.max(0, +ms || 0) }); call(cb, this, x); }, ms, ...a); });
  patch(window, 'requestAnimationFrame', f => function requestAnimationFrame(cb) { const n = node('io', 'requestAnimationFrame', requestAnimationFrame, { io: 'other', detail: 'next frame' }); return f.call(this, t => { enter(n); cb(t); }); });
  patch(window, 'requestIdleCallback', f => function requestIdleCallback(cb, o) { const n = node('io', 'requestIdleCallback', requestIdleCallback, { io: 'other', detail: 'idle time' }); return f.call(this, d => { enter(n); cb(d); }, o); });

  const local = u => u.origin === location.origin && /^(localhost|127\.|\[::1\]|.*\.localhost$)/.test(u.hostname);
  patch(window, 'fetch', f => function fetch(input, init) {
    let u, method = (init?.method ?? input?.method ?? 'GET').toUpperCase(); try { u = new URL(input?.url ?? input, location.href); } catch { return f.call(this, input, init); }
    const n = node('io', 'fetch', fetch, { io: 'net', detail: `${method} ${u.origin === location.origin ? '' : u.origin}${u.pathname}`, url: u.href });
    if (local(u)) { const h = new Headers(init?.headers ?? input?.headers); h.set('x-perfly-root', `page-${S.doc}:${live() + 1}`); init = { ...init, headers: h }; }
    return f.call(this, input, init).then(r => { enter(n); bodies.set(r, n); return r; }, e => { enter(n); throw e; });
  });
  const bodies = new WeakMap();
  for (const m of ['json', 'text', 'arrayBuffer', 'blob', 'formData']) patch(Response.prototype, m, f => function (...a) { const h = bodies.get(this); if (h === undefined) return f.apply(this, a); const n = node('io', 'body', f, { io: 'net', detail: `${S.nodes[h].detail} body`, url: S.nodes[h].url, body: true }); return f.apply(this, a).then(v => { enter(n); return v; }, e => { enter(n); throw e; }); });
  const X = XMLHttpRequest.prototype;
  patch(X, 'open', f => function open(m, u, ...a) { this.__pf = { m, u: new URL(u, location.href) }; if (!this.__pf2) { this.__pf2 = true; for (const t of ['readystatechange', 'load', 'error', 'timeout']) this.addEventListener(t, () => { if (this.__pf.n !== undefined && this.readyState === 4) enter(this.__pf.n); }); } return f.call(this, m, u, ...a); });
  patch(X, 'send', f => function send(b) { const p = this.__pf; if (p) { p.n = node('io', 'XMLHttpRequest', send, { io: 'net', detail: `${p.m} ${p.u.pathname}`, url: p.u.href }); if (local(p.u)) this.setRequestHeader('x-perfly-root', `page-${S.doc}:${live() + 1}`); } return f.call(this, b); });

  // Work of the browser that a promise or an event ends.
  const ends = (o, k) => patch(o, k, f => function (...a) { const n = node('io', k, f, { io: 'other', detail: k }); return f.apply(this, a).then(v => { enter(n); return v; }, e => { enter(n); throw e; }); });
  ends(window, 'createImageBitmap'); ends(window.OffscreenCanvas?.prototype, 'convertToBlob'); ends(window.HTMLImageElement?.prototype, 'decode');
  for (const k of ['text', 'arrayBuffer']) ends(Blob.prototype, k); // a file that a person gave
  patch(window.HTMLCanvasElement?.prototype, 'toBlob', f => function toBlob(cb, ...a) { const n = node('io', 'toBlob', toBlob, { io: 'other', detail: 'toBlob' }); return f.call(this, b => { enter(n); cb(b); }, ...a); });
  if (page) {
    // An image that a script makes and waits for. Its listener comes before those of the program, so their code belongs to this step.
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'), asked = new WeakMap(), look = i => { asked.set(i, -1); for (const t of ['load', 'error']) i.addEventListener(t, () => { const n = asked.get(i); if (n >= 0) enter(n); }); return i; };
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) { if (asked.has(this)) asked.set(this, node('io', 'image', Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src').set, { io: 'net', detail: `image ${String(v).startsWith('data:') ? 'data' : String(v).split('?')[0].split('/').at(-1)}` })); src.set.call(this, v); } });
    const I = window.Image; window.Image = class Image extends I { constructor(...a) { super(...a); look(this); } };
    patch(Document.prototype, 'createElement', f => function createElement(t, ...a) { const e = f.call(this, t, ...a); return e instanceof HTMLImageElement ? look(e) : e; });
  }

  // Messages: React's scheduler and workers use them. A message is answered in the order it was sent.
  const peer = new WeakMap(), sent = new WeakMap();
  const queue = p => { let q = sent.get(p); if (!q) sent.set(p, q = []); return q; };
  const watch = (target, from, one) => target.addEventListener('message', () => { const q = queue(from), n = one ? q.at(-1) : q.shift(); if (n !== undefined) enter(n); });
  const MC = window.MessageChannel; window.MessageChannel = class MessageChannel extends MC { constructor() { super(); peer.set(this.port1, this.port2); peer.set(this.port2, this.port1); watch(this.port1, this.port1); watch(this.port2, this.port2); } };
  patch(MessagePort.prototype, 'postMessage', f => function postMessage(...a) { const p = peer.get(this); if (p) queue(p).push(node('tick', 'MessageChannel', postMessage)); return f.apply(this, a); });
  // A worker can come from text that the page holds. Its address says nothing, so keep how the text starts and which source map it names.
  S.texts = {}; patch(window.URL, 'createObjectURL', f => function createObjectURL(b) { const u = f.call(this, b); if (/javascript/.test(b?.type)) b.text().then(t => { S.texts[u] = { size: b.size, head: t.slice(0, 300), map: [...t.matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1] }; }); return u; });
  if (window.Worker) { const W = window.Worker; window.Worker = class Worker extends W { constructor(u, o) { super(u, o); this.__name = /^(blob|data):/.test(u) ? 'made from text' : String(u).split('/').at(-1).split('?')[0]; watch(this, this, true); this.addEventListener('message', () => { S.heard++; }); } postMessage(...a) { queue(this).push(node('io', 'Worker', this.postMessage, { io: 'other', detail: `worker ${this.__name}` })); return super.postMessage(...a); } }; }

  // What a person does. One root for each action; the time starts when the input arrived, not when the page noticed.
  const name = e => { const t = e.target?.closest?.('button,a,[role=button],[role=tab],[role=option],[role=row],input,select,textarea,label,tr,li') ?? e.target, s = t?.getAttribute?.('aria-label') || t?.id && '#' + t.id || t?.name || (t?.innerText ?? '').trim().split('\n')[0].slice(0, 40) || t?.tagName?.toLowerCase() || 'page'; return `${e.type === 'keydown' ? 'key ' + (e.key.length === 1 ? 'press' : e.key) + ' in' : e.type} ${s}`; };
  if (page) for (const t of ['click', 'keydown', 'change', 'drop']) window.addEventListener(t, e => {
    if (!e.isTrusted) return;
    const n = node('immediate', t, node); S.nodes[n].init = e.timeStamp; S.nodes[n].input = true;
    const r = S.roots.push({ name: name(e), t0: e.timeStamp, first: n }) - 1; S.rootOf[n] = r; enter(n);
  }, true);

  // The SDK's names work in a page too.
  const store = { v: -1, getStore() { return this.v; }, run(v, f) { const o = this.v; this.v = v; try { return f(); } finally { this.v = o; } } };
  window[Symbol.for('perfly')] = { inSpan: store, inRoot: { getStore: live, run: (_, f) => f() },
    openSpan(n, attrs) { return S.spans.push({ name: n, attrs, node: S.cur, t0: now(), t1: -1 }) - 1; }, closeSpan(s, a) { S.spans[s].t1 = now(); Object.assign(S.spans[s].attrs, a); },
    openRoot(kind, n, attrs) { const id = node('immediate', 'job', node), r = S.roots.push({ name: n, t0: now(), first: id, attrs, job: true }) - 1; S.rootOf[id] = r; return r; }, closeRoot(r) { S.roots[r].t1 = now(); S.roots[r].last = S.cur; },
    enterRoot(k, r) { this[k] = S.cur; if (r >= 0) enter(S.roots[r].first); }, leave(k) { enter(this[k]); delete this[k]; },
    note(f) { const r = live(); if (r >= 0) S.roots[r].attrs = { ...S.roots[r].attrs, ...f }; }, usable() { const r = live(); if (r >= 0) this.closeRoot(r); }, handoff: () => 0, resource: () => 0, ask: () => 0, grant() {}, release() {} };
  S.sync = () => { performance.mark(`perfly-sync-${S.doc}`); return now(); };
  S.take = () => ({ doc: S.doc, origin: performance.timeOrigin, sync: S.sync(), end: now(), loaded: performance.getEntriesByType('navigation')[0]?.loadEventEnd || now(), url: location.href, title: page ? document.title : '', roots: S.roots, enters: S.enters, spans: S.spans, rootOf: S.rootOf, nodes: S.nodes.map(n => ({ ...n, at: n.at.stack })) });
  /** perfly asks if the thread is free. Its own task counts for nobody. The answer: how many messages came, and is a short timer still to come. */
  S.ping = () => { began(-2); return [S.heard, S.soon.size]; };
  // A worker can be stopped at any time, most often after its answer. So it hands over what is new with its messages.
  if (!page) {
    const sync = S.sync(); window.addEventListener('message', () => { S.heard++; }); let n = 0, k = 0, last = -Infinity, set = false; const nodes = S.nodes, enters = S.enters;
    S.flush = () => { set = false; last = now(); const part = { doc: S.doc, sync, nodes: nodes.slice(n).map(x => ({ ...x, at: x.at.stack })), enters: enters.slice(k) }; n = nodes.length; k = enters.length; window.__perflyLeft?.(JSON.stringify(part)); };
    patch(window, 'postMessage', f => function postMessage(...a) { const r = f.apply(this, a); if (now() - last > 20) S.flush(); else if (!set) { set = true; native.setTimeout.call(window, () => { S.ping(); S.flush(); }, 20); } return r; });
    return;
  }
  // A link can replace the whole document. What it recorded is handed over before it goes. At `pagehide` Chrome no longer listens.
  if (window === window.top) window.addEventListener('beforeunload', () => window.__perflyLeft?.(JSON.stringify(S.take())));
})();
