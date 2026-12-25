/** How many waited, over time. */
import { a, data } from './data.ts';
import { loose } from './request.ts';
import type { Id } from '../../src/recording.ts';

export const usedThreads = () => data.rec.threads.map((_, i) => i).filter(i => a.graph.trAt[i] < a.graph.trAt[i + 1]);
/** How many roots were ready and could not run, over time, for each thread or for one resource. `n`: the mean count. `up`: the most that
 *  it can be. They differ where the ledger adds up many short waits: their time is spread evenly over the span in which they lay. */
export type Steps = { t: Float64Array; n: Float64Array; up: Int32Array; max: number };
export function queue(is: (s: ReturnType<typeof a.ledger>['segs'][number]) => boolean, ids?: Iterable<Id>): Steps {
  const ev: [number, number, number][] = [], put = (x: number, y: number, w: number, k: number) => { if (y > x) ev.push([x, w, k], [y, -w, -k]); };
  for (const L of ids ? Array.from(ids, i => a.ledger(i)) : a.ledgers()) {
    // One root counts once at a time: its waits joined, in `wide`. Those of a span weigh as much as they last.
    const wide: (readonly [number, number])[] = []; let t0 = -1, t1 = -1, w: readonly [number, number] | undefined, us = 0;
    for (const s of L.segs) {
      if (!is(s)) continue;
      if (loose(s)) { wide.push(s.span!); if (w && w[0] === s.span![0] && w[1] === s.span![1]) us += s.t1 - s.t0; else { if (w) put(w[0], w[1], Math.min(1, us / (w[1] - w[0])), 0); w = s.span; us = s.t1 - s.t0; } }
      else if (t1 >= 0 && s.t0 - t1 <= 20) t1 = s.t1; else { if (t1 > t0) { put(t0, t1, 1, 0); wide.push([t0, t1]); } t0 = s.t0; t1 = s.t1; }
    }
    if (w) put(w[0], w[1], Math.min(1, us / (w[1] - w[0])), 0); if (t1 > t0) { put(t0, t1, 1, 0); wide.push([t0, t1]); }
    let a0 = -1, a1 = -1; for (const [x, y] of wide.sort((p, q) => p[0] - q[0])) if (x <= a1) a1 = Math.max(a1, y); else { put(a0, a1, 0, 1); a0 = x; a1 = y; } put(a0, a1, 0, 1);
  }
  ev.sort((x, y) => x[0] - y[0] || x[2] - y[2]);
  const t = new Float64Array(ev.length), n = new Float64Array(ev.length), up = new Int32Array(ev.length); let c = 0, k = 0, max = 0;
  ev.forEach((e, i) => { t[i] = e[0]; c += e[1]; up[i] = k += e[2]; n[i] = Math.max(0, Math.min(k, c)); max = Math.max(max, k); });
  return { t, n, up, max };
}
