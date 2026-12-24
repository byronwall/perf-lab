const R = globalThis[Symbol.for('perf-lab')];
export const recording = !!R;

// `perf-lab confirm` slows one span by a known amount, to test what the replay predicts.
const env = globalThis.process?.env?.PERF_LAB_SLOW, [slowName, slowMs] = env ? [env.slice(0, env.lastIndexOf('=')), +env.slice(env.lastIndexOf('=') + 1)] : [];

const args = (facts, fn) => typeof facts === 'function' ? [{}, facts] : [facts, fn];
const thenable = v => typeof v?.then === 'function';
/** Runs `fn`, and calls `end(failed)` when its result is there. */
function around(fn, end) {
  let v; try { v = fn(); } catch (e) { end(true); throw e; }
  if (!thenable(v)) { end(false); return v; }
  return v.then(x => { end(false); return x; }, e => { end(true); throw e; });
}
function slowed(fn) {
  const v = fn(); if (thenable(v)) return v.then(x => new Promise(r => setTimeout(() => r(x), slowMs)));
  const t = performance.now(); while (performance.now() - t < slowMs); return v;
}

export function span(name, facts, fn) {
  [facts, fn] = args(facts, fn);
  if (name === slowName) { const f = fn; fn = () => slowed(f); }
  if (!R) return fn();
  const s = R.openSpan(name, facts);
  return around(() => R.inSpan.run(s, fn), failed => R.closeSpan(s, failed ? { failed: 1 } : undefined));
}

export function root(name, facts, fn) {
  [facts, fn] = args(facts, fn);
  if (!R) return fn();
  const r = R.openRoot('job', name, facts), key = `root${r}`;
  R.enterRoot(key, r);
  try { return around(() => R.inRoot.run(r, () => R.inSpan.run(-1, fn)), failed => R.closeRoot(r, failed)); }
  finally { R.leave(key); }
}

export function note(facts) { R?.note(facts); }
export function usable() { R?.usable(); }

export function handoff() {
  if (!R) return fn => fn();
  const r = R.inRoot.getStore() ?? -1, s = R.inSpan.getStore() ?? -1;
  let n = 0; const id = R.handoff();
  return fn => { const key = `handoff${id}.${n++}`; R.enterRoot(key, r); try { return R.inRoot.run(r, () => R.inSpan.run(s, fn)); } finally { R.leave(key); } };
}

export function resource(name, capacity = 1) {
  const res = R?.resource(name, capacity === 1 ? 'lock' : 'pool', capacity), waiting = [];
  let free = capacity;
  const ask = () => { if (!R) return { got() {}, done() {} }; const h = R.ask(res); let state = 0; return { got() { if (state === 0) { state = 1; R.grant(h); } }, done() { if (state === 1) { state = 2; R.release(h); } } }; };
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
