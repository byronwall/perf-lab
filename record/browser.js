/* Runs in a page before its own scripts. Chrome has no hook for promises, so this names the steps a page takes between tasks
   (timers, fetch, XHR, frames, messages, events). Code after an `await` runs in the task that settled the promise, so it belongs to
   the step that this file saw start there. The task limits come from Chrome's trace (src/browser.ts). */
(() => {
  if (window.__perfLab) return;
  const S = window.__perfLab = { doc: Math.random().toString(36).slice(2, 10), nodes: [], enters: [], roots: [], spans: [], marks: [], cur: -1, rootOf: [] };
  const now = () => performance.now(), native = { setTimeout, raf: window.requestAnimationFrame };
  const where = below => { const o = {}, l = Error.stackTraceLimit; Error.stackTraceLimit = 12; Error.captureStackTrace(o, below); Error.stackTraceLimit = l; return o; };
  const live = () => S.cur < 0 ? -1 : S.rootOf[S.cur];
  function node(kind, type, below, more) { const id = S.nodes.push({ kind, type, init: now(), at: where(below), ...more }) - 1; S.rootOf[id] = live(); return id; }
  function enter(id) { S.cur = id; S.enters.push([id, now()]); }
  const patch = (o, k, make) => { const f = o?.[k]; if (typeof f !== 'function') return; const w = make(f); try { Object.defineProperty(w, 'name', { value: f.name }); w.toString = () => Function.prototype.toString.call(f); o[k] = w; } catch {} };
  const call = (f, self, a) => typeof f === 'function' ? f.apply(self, a) : (0, eval)(f);

  patch(window, 'setTimeout', f => function setTimeout(cb, ms = 0, ...a) { const n = node('timer', 'setTimeout', setTimeout, { delay: Math.max(0, +ms || 0) }); return f.call(this, function (...x) { enter(n); call(cb, this, x); }, ms, ...a); });
  patch(window, 'setInterval', f => function setInterval(cb, ms = 0, ...a) { let n = node('timer', 'setInterval', setInterval, { delay: Math.max(0, +ms || 0) }); return f.call(this, function (...x) { enter(n); n = node('timer', 'setInterval', setInterval, { delay: Math.max(0, +ms || 0) }); call(cb, this, x); }, ms, ...a); });
  patch(window, 'requestAnimationFrame', f => function requestAnimationFrame(cb) { const n = node('io', 'requestAnimationFrame', requestAnimationFrame, { io: 'other', detail: 'next frame' }); return f.call(this, t => { enter(n); cb(t); }); });
  patch(window, 'requestIdleCallback', f => function requestIdleCallback(cb, o) { const n = node('io', 'requestIdleCallback', requestIdleCallback, { io: 'other', detail: 'idle time' }); return f.call(this, d => { enter(n); cb(d); }, o); });

  const local = u => u.origin === location.origin && /^(localhost|127\.|\[::1\]|.*\.localhost$)/.test(u.hostname);
  patch(window, 'fetch', f => function fetch(input, init) {
    let u, method = (init?.method ?? input?.method ?? 'GET').toUpperCase(); try { u = new URL(input?.url ?? input, location.href); } catch { return f.call(this, input, init); }
    const n = node('io', 'fetch', fetch, { io: 'net', detail: `${method} ${u.origin === location.origin ? '' : u.origin}${u.pathname}`, url: u.href });
    if (local(u)) { const h = new Headers(init?.headers ?? input?.headers); h.set('x-perf-lab-root', `page-${S.doc}:${live() + 1}`); init = { ...init, headers: h }; }
    return f.call(this, input, init).then(r => { enter(n); bodies.set(r, n); return r; }, e => { enter(n); throw e; });
  });
  const bodies = new WeakMap();
  for (const m of ['json', 'text', 'arrayBuffer', 'blob', 'formData']) patch(Response.prototype, m, f => function (...a) { const h = bodies.get(this); if (h === undefined) return f.apply(this, a); const n = node('io', 'body', f, { io: 'net', detail: `${S.nodes[h].detail} body`, url: S.nodes[h].url, body: true }); return f.apply(this, a).then(v => { enter(n); return v; }, e => { enter(n); throw e; }); });
  const X = XMLHttpRequest.prototype;
  patch(X, 'open', f => function open(m, u, ...a) { this.__pl = { m, u: new URL(u, location.href) }; if (!this.__pl2) { this.__pl2 = true; for (const t of ['readystatechange', 'load', 'error', 'timeout']) this.addEventListener(t, () => { if (this.__pl.n !== undefined && this.readyState === 4) enter(this.__pl.n); }); } return f.call(this, m, u, ...a); });
  patch(X, 'send', f => function send(b) { const p = this.__pl; if (p) { p.n = node('io', 'XMLHttpRequest', send, { io: 'net', detail: `${p.m} ${p.u.pathname}`, url: p.u.href }); if (local(p.u)) this.setRequestHeader('x-perf-lab-root', `page-${S.doc}:${live() + 1}`); } return f.call(this, b); });

  // Messages: React's scheduler and workers use them. A message is answered in the order it was sent.
  const peer = new WeakMap(), sent = new WeakMap();
  const queue = p => { let q = sent.get(p); if (!q) sent.set(p, q = []); return q; };
  const watch = (target, from, one) => target.addEventListener('message', () => { const q = queue(from), n = one ? q.at(-1) : q.shift(); if (n !== undefined) enter(n); });
  const MC = window.MessageChannel; window.MessageChannel = class MessageChannel extends MC { constructor() { super(); peer.set(this.port1, this.port2); peer.set(this.port2, this.port1); watch(this.port1, this.port1); watch(this.port2, this.port2); } };
  patch(MessagePort.prototype, 'postMessage', f => function postMessage(...a) { const p = peer.get(this); if (p) queue(p).push(node('tick', 'MessageChannel', postMessage)); return f.apply(this, a); });
  if (window.Worker) { const W = window.Worker; window.Worker = class Worker extends W { constructor(u, o) { super(u, o); this.__name = String(u).split('/').at(-1).split('?')[0]; watch(this, this, true); } postMessage(...a) { queue(this).push(node('io', 'Worker', this.postMessage, { io: 'other', detail: `worker ${this.__name}` })); return super.postMessage(...a); } }; }

  // What a person does. One root for each action; the time starts when the input arrived, not when the page noticed.
  const name = e => { const t = e.target?.closest?.('button,a,[role=button],[role=tab],[role=option],[role=row],input,select,textarea,label,tr,li') ?? e.target, s = t?.getAttribute?.('aria-label') || t?.id && '#' + t.id || t?.name || (t?.innerText ?? '').trim().split('\n')[0].slice(0, 40) || t?.tagName?.toLowerCase() || 'page'; return `${e.type === 'keydown' ? 'key ' + (e.key.length === 1 ? 'press' : e.key) + ' in' : e.type} ${s}`; };
  for (const t of ['click', 'keydown', 'change', 'drop']) window.addEventListener(t, e => {
    if (!e.isTrusted) return;
    const n = node('immediate', t, node); S.nodes[n].init = e.timeStamp; S.nodes[n].input = true;
    const r = S.roots.push({ name: name(e), t0: e.timeStamp, first: n }) - 1; S.rootOf[n] = r; enter(n);
  }, true);

  // The SDK's names work in a page too.
  const store = { v: -1, getStore() { return this.v; }, run(v, f) { const o = this.v; this.v = v; try { return f(); } finally { this.v = o; } } };
  window[Symbol.for('perf-lab')] = { inSpan: store, inRoot: { getStore: live, run: (_, f) => f() },
    openSpan(n, attrs) { return S.spans.push({ name: n, attrs, node: S.cur, t0: now(), t1: -1 }) - 1; }, closeSpan(s, a) { S.spans[s].t1 = now(); Object.assign(S.spans[s].attrs, a); },
    openRoot(kind, n, attrs) { const id = node('immediate', 'job', node), r = S.roots.push({ name: n, t0: now(), first: id, attrs, job: true }) - 1; S.rootOf[id] = r; return r; }, closeRoot(r) { S.roots[r].t1 = now(); S.roots[r].last = S.cur; },
    enterRoot(k, r) { this[k] = S.cur; if (r >= 0) enter(S.roots[r].first); }, leave(k) { enter(this[k]); delete this[k]; },
    note(f) { const r = live(); if (r >= 0) S.roots[r].attrs = { ...S.roots[r].attrs, ...f }; }, usable() { const r = live(); if (r >= 0) this.closeRoot(r); }, handoff: () => 0, resource: () => 0, ask: () => 0, grant() {}, release() {} };
  S.sync = () => { performance.mark(`perf-lab-sync-${S.doc}`); return now(); };
  S.take = () => ({ doc: S.doc, origin: performance.timeOrigin, sync: S.sync(), end: now(), loaded: performance.getEntriesByType('navigation')[0]?.loadEventEnd || now(), url: location.href, title: document.title, roots: S.roots, enters: S.enters, spans: S.spans, rootOf: S.rootOf, nodes: S.nodes.map(n => ({ ...n, at: n.at.stack })) });
  // A link can replace the whole document. What it recorded is handed over before it goes. At `pagehide` Chrome no longer listens.
  if (window === window.top) window.addEventListener('beforeunload', () => window.__perfLabLeft?.(JSON.stringify(S.take())));
})();
