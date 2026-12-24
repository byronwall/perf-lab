/** Replays off the main thread. It holds its own copy of the recording and runs the same engine. */
import { analyze, ledger, CAUSE_TEXT, ms, type Analysis, type Change, type Cause, type Limit } from '../../src/engine/index.ts';
import { unpack } from './bytes.ts';

export type Ask = { id: number; changes: Change[]; /** Roots to say the next limit of. */ limits?: number[]; /** The root whose changed ledger to send. */ after?: number };
export type Answer = {
  id: number; invalid?: string;
  /** For each root. */
  now: Float64Array; low: Float64Array; verdict: Uint8Array; why: Uint8Array; whys: string[];
  limits: Record<number, { cause: Cause; text: string }>;
  after?: { totals: Partial<Record<Cause, number>>; total: number };
};
export const VERDICTS = ['replay', 'bound', 'invalid'] as const;

let ready: Promise<Analysis> | undefined;
const words = (a: Analysis, l: Limit) => {
  const who = l.resource >= 0 ? a.resources[l.resource].name : l.root >= 0 ? a.rec.roots[l.root].name : '';
  return `${CAUSE_TEXT[l.cause]}${who ? ` (${who})` : ''}, ${ms(l.now)}`;
};
onmessage = async (e: MessageEvent<Uint8Array<ArrayBuffer> | Ask>) => {
  if (e.data instanceof Uint8Array) { ready = unpack(e.data).then(d => analyze(d.rec)); return; }
  const a = await ready!, q = e.data, r = a.replay(q.changes), n = a.rec.roots.length, whys = [''];
  const out: Answer = { id: q.id, invalid: r.invalid, now: new Float64Array(n), low: new Float64Array(n), verdict: new Uint8Array(n), why: new Uint8Array(n), whys, limits: {} };
  for (let i = 0; i < n; i++) {
    let o = r.of(i);
    // The replay lost this request: even with no change it does not give back its time, and now nothing is left of it. That is no saving.
    if (o.verdict === 'bound' && o.now < o.was * 0.02 && o.why.startsWith('The unchanged replay')) o = { ...o, now: o.was, low: o.was, verdict: 'invalid', why: 'The replay loses this request: also with no change it does not give back its time.' };
    let w = whys.indexOf(o.why); if (w < 0) w = whys.push(o.why) - 1;
    out.now[i] = o.now; out.low[i] = o.low; out.verdict[i] = VERDICTS.indexOf(o.verdict); out.why[i] = w;
  }
  if (!r.invalid) {
    for (const i of q.limits ?? []) { const l = r.limit(i); if (l && l.now > 0) out.limits[i] = { cause: l.cause, text: words(a, l) }; }
    if (q.after !== undefined && out.verdict[q.after] !== 2) { const L = ledger(r.recording(), q.after); out.after = { totals: L.totals, total: L.t1 - L.t0 }; }
  }
  postMessage(out, { transfer: [out.now.buffer, out.low.buffer, out.verdict.buffer, out.why.buffer] });
};
