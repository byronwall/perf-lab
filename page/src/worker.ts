/** Replays off the main thread. It holds its own copy of the recording and runs the same engine. */
import { analyze, graph, ledger, without, CAUSE_TEXT, ms, type Analysis, type Change, type Cause, type Limit } from '../../src/engine/index.ts';
import { unpack } from './bytes.ts';
import { lost } from './lost.ts';

export type Ask = { id: number; changes: Change[]; /** Roots to say the next limit of. */ limits?: number[]; /** The root whose changed ledger to send. */ after?: number; /** The root whose code the change moves off its thread. */ code?: number };
type After = { totals: Partial<Record<Cause, number>>; total: number; /** Own code that did not hold its thread. */ away: number };
export type Answer = {
  id: number; invalid?: string;
  /** For each root. */
  now: Float64Array; low: Float64Array; verdict: Uint8Array; why: Uint8Array; whys: string[];
  limits: Record<number, { cause: Cause; text: string }>;
  after?: After; code?: After;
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
    if (o.verdict !== 'invalid' && lost(o)) o = { ...o, now: o.was, low: o.was, verdict: 'invalid', why: 'The replay loses this request: also with no change it does not give back its time.' };
    const text = o.why.replace(/is \d+% off its/, 'is over 1% off its'); let w = whys.indexOf(text); if (w < 0) w = whys.push(text) - 1;
    out.now[i] = o.now; out.low[i] = o.low; out.verdict[i] = VERDICTS.indexOf(o.verdict); out.why[i] = w;
  }
  if (!r.invalid) {
    for (const i of q.limits ?? []) { const l = r.limit(i); if (l && l.now > 0) out.limits[i] = { cause: l.cause, text: words(a, l) }; }
    const say = (i?: number): After | undefined => {
      if (i === undefined || out.verdict[i] === 2) return undefined;
      // The ledger gives code that was moved off its thread no thread.
      const rec = r.recording(), L = without(graph(rec), ledger(rec, i)); return { totals: L.totals, total: L.t1 - L.t0, away: L.segs.reduce((s, x) => s + (x.cause === 'run' && x.thread < 0 ? x.t1 - x.t0 : 0), 0) };
    };
    out.after = say(q.after); out.code = say(q.code);
  }
  postMessage(out, { transfer: [out.now.buffer, out.low.buffer, out.verdict.buffer, out.why.buffer] });
};
