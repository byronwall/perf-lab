/** CPU samples as time of functions, and who waited while they ran. */
import { a, data, isOwn, later, S } from './data.ts';
import type { Id } from '../../src/recording.ts';

export type Weight = { /** All CPU. */ all: number; /** On the path of the request that ran it. */ own: number; /** While nothing says what a request waited for. */ dark: number; /** While another request was ready and waited. */ other: number; /** How long the others waited in that time, all of them added up. */ cost: number };
type Win = [number, number][];
const joined = (w: Win): Win => { w.sort((x, y) => x[0] - y[0]); const out: Win = []; for (const x of w) { const l = out[out.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push([x[0], x[1]]); } return out; };
/** For each sample: how much of it was on the path of its own request, and how much of it made another request wait. */
const delaying = later(() => {
  const { samples, threads } = data.rec, own: Win[] = threads.map(() => []), other: Win[] = threads.map(() => []), edges: [number, number][][] = threads.map(() => []);
  for (const i of S.scope().ids) for (const s of a.ledger(i).segs) if (s.thread >= 0 && s.by.node >= 0) { if (s.cause === 'queued') { other[s.thread].push([s.t0, s.t1]); edges[s.thread].push([s.t0, 1], [s.t1, -1]); } else if (s.cause === 'run' || s.cause === 'self' || s.doing === 'run') own[s.thread].push([s.t0, s.t1]); }
  const D = joined(S.scope().ids.flatMap(i => a.ledger(i).segs.flatMap((s): Win => s.cause === 'unknown' ? [[s.span?.[0] ?? s.t0, s.span?.[1] ?? s.t1]] : [])));
  const O = own.map(joined), X = other.map(joined), U = threads.map(() => D), out = { own: new Float64Array(samples.length), dark: new Float64Array(samples.length), other: new Float64Array(samples.length), cost: new Float64Array(samples.length) };
  // The waiting time up to each instant: the number of those that wait, added up over time.
  const upTo = edges.map(l => { l.sort((x, y) => x[0] - y[0]); const t = new Float64Array(l.length), sum = new Float64Array(l.length), n = new Int32Array(l.length); let d = 0, s = 0; l.forEach(([at, by], i) => { if (i) s += d * (at - l[i - 1][0]); d += by; t[i] = at; sum[i] = s; n[i] = d; }); return (at: number) => { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= at) lo = m + 1; else hi = m; } return lo ? sum[lo - 1] + n[lo - 1] * (at - t[lo - 1]) : 0; }; });
  const over = (w: Win, at: number[], th: number, t0: number, t1: number) => { while (at[th] < w.length && w[at[th]][1] <= t0) at[th]++; let o = 0; for (let k = at[th]; k < w.length && w[k][0] < t1; k++) o += Math.min(w[k][1], t1) - Math.max(w[k][0], t0); return o; };
  const p = threads.map(() => 0), q = threads.map(() => 0), u = threads.map(() => 0);
  samples.forEach((s, i) => { out.own[i] = over(O[s.thread], p, s.thread, s.t - s.us, s.t); out.other[i] = over(X[s.thread], q, s.thread, s.t - s.us, s.t); out.dark[i] = over(U[s.thread], u, s.thread, s.t - s.us, s.t); out.cost[i] = upTo[s.thread](s.t) - upTo[s.thread](s.t - s.us); });
  return out;
});
/** A sample of a thread that slept is not CPU. */
const offCpu = (stack: Id) => { const s = data.rec.stacks[stack]; return !!s?.length && data.rec.frames[s[s.length - 1]].name === '(off CPU)'; };
/** Weights by stack, for the samples in a window on some threads. */
export function weigh(win?: [number, number], thread?: Id): Map<Id, Weight> {
  const d = delaying(), out = new Map<Id, Weight>();
  data.rec.samples.forEach((s, i) => {
    if (offCpu(s.stack)) return;
    if (thread !== undefined && s.thread !== thread) return;
    const t0 = s.t - s.us, k = win ? Math.max(0, Math.min(s.t, win[1]) - Math.max(t0, win[0])) / (s.us || 1) : 1; if (!k) return;
    const w = out.get(s.stack) ?? { all: 0, own: 0, dark: 0, other: 0, cost: 0 }; w.all += s.us * k; w.own += d.own[i] * k; w.dark += d.dark[i] * k; w.other += d.other[i] * k; w.cost += d.cost[i] * k; out.set(s.stack, w);
  });
  return out;
}
export const fnKey = (f: Id) => { const x = data.rec.frames[f]; const n = data.names[f]; return n ? `${n}|${x.file}` : x.name === '(anonymous)' ? `${x.name}|${x.file}|${x.line}` : `${x.name}|${x.file}`; };
/** Time of each of the user's functions: its own code and the library code that it calls, but not the user's functions that it calls. */
export function functions(ws: Map<Id, Weight>): (Weight & { f: Id })[] {
  const by = new Map<string, Weight & { f: Id }>();
  for (const [s, w] of ws) { const f = (data.rec.stacks[s] ?? []).findLast(f => isOwn(data.rec.frames[f])); if (f !== undefined) { const k = fnKey(f), x = by.get(k); if (x) { x.all += w.all; x.own += w.own; x.dark += w.dark; x.other += w.other; x.cost += w.cost; } else by.set(k, { f, ...w }); } }
  return [...by.values()];
}
