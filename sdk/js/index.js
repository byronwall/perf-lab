// Looked up at each call: `perf-lab attach` can load the recorder long after this module.
const KEY = Symbol.for('perf-lab'), rec = () => globalThis[KEY];
export const recording = () => !!rec();

const args = (facts, fn) => typeof facts === 'function' ? [{}, facts] : [facts, fn];
const thenable = v => typeof v?.then === 'function';
/** Runs `fn`, and calls `end(failed)` when its result is there. */
function around(fn, end) {
  let v; try { v = fn(); } catch (e) { end(true); throw e; }
  if (!thenable(v)) { end(false); return v; }
  return v.then(x => { end(false); return x; }, e => { end(true); throw e; });
}

export function span(name, facts, fn) {
  [facts, fn] = args(facts, fn);
  const R = rec(); if (!R) return fn();
  const s = R.openSpan(name, facts);
  return around(() => R.inSpan.run(s, fn), failed => R.closeSpan(s, failed ? { failed: 1 } : undefined));
}

export function root(name, facts, fn) {
  [facts, fn] = args(facts, fn);
  const R = rec(); if (!R) return fn();
  const r = R.openRoot('job', name, facts), key = `root${r}`;
  R.enterRoot(key, r);
  try { return around(() => R.inRoot.run(r, () => R.inSpan.run(-1, fn)), failed => R.closeRoot(r, failed)); }
  finally { R.leave(key); }
}

export function note(facts) { rec()?.note(facts); }
export function usable() { rec()?.usable(); }

export function handoff() {
  const R = rec(); if (!R) return fn => fn();
  const r = R.inRoot.getStore() ?? -1, s = R.inSpan.getStore() ?? -1;
  let n = 0; const id = R.handoff();
  return fn => { const key = `handoff${id}.${n++}`; R.enterRoot(key, r); try { return R.inRoot.run(r, () => R.inSpan.run(s, fn)); } finally { R.leave(key); } };
}

export function resource(name, capacity = 1) {
  const waiting = []; let seen, res;
  let free = capacity;
  const ask = () => { const R = rec(); if (!R) return { got() {}, done() {} }; if (R !== seen) { seen = R; res = R.resource(name, capacity === 1 ? 'lock' : 'pool', capacity); } const h = R.ask(res); let state = 0; return { got() { if (state === 0) { state = 1; R.grant(h); } }, done() { if (state === 1) { state = 2; R.release(h); } } }; };
  return {
    ask,
    async hold(fn) {
      const h = ask();
      if (free > 0) free--; else await new Promise(r => waiting.push(r));
      h.got();
      try { return await fn(); } finally { h.done(); const next = waiting.shift(); if (next) next(); else free++; }
    },
  };
}
