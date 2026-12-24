/** Stalls: each stretch in which one culprit held a thread while others were ready to run on it. They are the loop part of blame(),
 *  cut by time in place of by victim. */
import type { Id, Us } from '../recording.ts';
import { offCpu, runHolding, runAfter, spot, where, type Graph } from './graph.ts';
import type { Ledger } from './ledger.ts';

export type Stall = {
  thread: Id;
  /** The request that held the thread. -1: code of no request, or (with `node` -1) nothing recorded ran. */
  root: Id;
  /** The node of the culprit that others waited behind for longest. */
  node: Id;
  /** From the start of the culprit's run in which the first victim became ready, to the end of the last wait behind it. */
  t0: Us; t1: Us;
  /** The function that samples show most in the stretch; with no samples, where the node was made. '' when not known. */
  site: string;
  /** Sum over victims. A victim can be the culprit's own request: its other code was ready (`self` in the ledger). */
  waited: Us;
  victims: { root: Id; us: Us }[];
  /** When the thread next had nothing to run: the queue that the stall left was empty. -1: not known. */
  drained: Us;
  /** Waiting in t1..drained that would not be there without the stall. By a queue argument, not by replay: with the culprit gone,
   *  each later run of this busy stretch starts sooner by the length of the stall, but not before it was ready. An estimate, and
   *  high when the later runs came from the culprit's own work. -1: not computed
   *  (only the 500 largest stalls get it). */
  after: Us;
};

const DUST = 50;
type Fn = { frame: Id; text: string; us: Us };
const index = new WeakMap<Graph, Int32Array>();
/** The user's functions that samples show on a thread in the windows, by time, largest first. Each sample goes to one function, as `spot` names it. */
export function fnsIn(g: Graph, th: Id, wins: [Us, Us][]): Fn[] {
  const rec = g.rec, { samples } = rec;
  if (th < 0 || !samples.length) return [];
  let at = index.get(g);
  if (!at) { at = new Int32Array(rec.threads.length + 1); for (const s of samples) at[s.thread + 1]++; for (let i = 0; i < rec.threads.length; i++) at[i + 1] += at[i]; index.set(g, at); }
  const sum = new Map<Id, Fn>();
  for (const [t0, t1] of wins) {
    let lo = at[th], hi = at[th + 1];
    while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].t <= t0) lo = m + 1; else hi = m; }
    for (; lo < at[th + 1] && samples[lo].t - samples[lo].us < t1; lo++) {
      const f = offCpu(rec, samples[lo].stack) ? undefined : spot(g, samples[lo].stack), us = Math.min(samples[lo].t, t1) - Math.max(samples[lo].t - samples[lo].us, t0);
      if (f) { const x = sum.get(f.frame); if (x) x.us += us; else sum.set(f.frame, { ...f, us }); }
    }
  }
  return [...sum.values()].sort((a, b) => b.us - a.us);
}

export function stalls(g: Graph, ledgers: Ledger[]): Stall[] {
  const { runs } = g.rec, T = g.rec.threads.length;
  type Piece = { th: Id; t0: Us; t1: Us; root: Id; node: Id; victim: Id };
  /** One unbroken wait of a victim in a thread's queue, and the time of it behind each culprit request. */
  type Wait = { root: Id; a: Us; b: Us; by: [Id, Us][] };
  const ps: Piece[] = [], waits: Wait[][] = Array.from({ length: T }, () => []);
  for (const L of ledgers) {
    let w: Wait | undefined, th = -1;
    for (const s of L.segs) {
      if (s.via || (s.cause !== 'queued' && s.cause !== 'self') || s.thread < 0) { w = undefined; continue; }
      ps.push({ th: s.thread, t0: s.t0, t1: s.t1, root: s.by.node < 0 ? -1 : s.by.root, node: s.by.node, victim: L.root });
      if (w && th === s.thread && w.b === s.t0) w.b = s.t1; else waits[th = s.thread].push(w = { root: L.root, a: s.t0, b: s.t1, by: [] });
      const c = s.by.node < 0 ? -2 : s.by.root, e = w.by.find(y => y[0] === c);
      if (e) e[1] += s.t1 - s.t0; else w.by.push([c, s.t1 - s.t0]);
    }
  }
  ps.sort((a, b) => a.th - b.th || a.t0 - b.t0);
  type Open = Stall & { per: Map<Id, Us>; nodes: Map<Id, Us> };
  const out: Open[] = [], last = new Map<string, Open>();
  for (const p of ps) {
    const k = `${p.th}|${p.root}|${p.node < 0 ? 'x' : ''}`, d = p.t1 - p.t0;
    let x = last.get(k);
    if (!x || p.t0 > x.t1 + DUST) {
      const r = p.node >= 0 ? runHolding(g, p.node, p.t0 + 1) : -1;
      x = { thread: p.th, root: p.root, node: p.node, t0: r >= 0 ? Math.min(runs[r].t0, p.t0) : p.t0, t1: p.t1, site: '', waited: 0, victims: [], drained: -1, after: -1, per: new Map(), nodes: new Map() };
      out.push(x); last.set(k, x);
    }
    x.t1 = Math.max(x.t1, p.t1); x.waited += d;
    x.per.set(p.victim, (x.per.get(p.victim) ?? 0) + d); x.nodes.set(p.node, (x.nodes.get(p.node) ?? 0) + d);
  }
  // When each thread next has nothing to run: the first gap of 50 us or more after a run. One pass over each thread, from its end.
  const idle = new Float64Array(runs.length);
  for (let th = 0; th < T; th++) for (let i = g.trAt[th + 1] - 1; i >= g.trAt[th]; i--) idle[i] = i + 1 < g.trAt[th + 1] && runs[i + 1].t0 - runs[i].t1 < DUST ? idle[i + 1] : runs[i].t1;
  for (const w of waits) w.sort((a, b) => a.b - b.b);
  out.sort((a, b) => b.waited - a.waited);
  out.forEach((x, k) => {
    x.victims = [...x.per].map(([root, us]) => ({ root, us })).sort((a, b) => b.us - a.us);
    let top = 0;
    for (const [n, us] of x.nodes) if (us > top) { top = us; x.node = n; }
    x.site = x.node < 0 ? '' : fnsIn(g, x.thread, [[x.t0, x.t1]])[0]?.text ?? where(g, x.node);
    const i = runAfter(g, x.thread, x.t1 - 1);
    if (x.node >= 0 && i < g.trAt[x.thread + 1] && runs[i].t0 < x.t1 + DUST) x.drained = Math.max(idle[i], x.t1);
    if (k >= 500 || x.drained < 0) return;
    const w = waits[x.thread], len = x.t1 - x.t0;
    let lo = 0, hi = w.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (w[m].b <= x.t1) lo = m + 1; else hi = m; }
    x.after = 0;
    // A wait that ends in t1..drained began in this busy stretch. Without the stall, the work ahead of it starts sooner by the stall's
    // length, so the wait is shorter by that, at most by all of itself. The part inside the stall is in `waited` already. Time behind
    // later code of the culprit's own request does not count: that code would not be sooner, it goes with the culprit.
    for (; lo < w.length && w[lo].b <= x.drained; lo++) {
      const y = w[lo], inside = Math.max(0, Math.min(y.b, x.t1) - Math.max(y.a, x.t0));
      let q = 0;
      for (const [c, us] of y.by) if (c !== x.root || c < 0) q += us;
      x.after += Math.max(0, Math.min(len - inside, q, y.b - x.t1));
    }
  });
  return out.map(({ per: _, nodes: __, ...x }) => x);
}
