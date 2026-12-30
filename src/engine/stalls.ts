/** Stalls: each stretch in which one culprit held a thread while others were ready to run on it. They are the loop part of blame(),
 *  cut by time in place of by victim. */
import type { Id, Us } from '../recording.ts';
import { DUST, offCpu, runAfter, spot, where, frameText, type Graph } from './graph.ts';
import type { Ledger } from './ledger.ts';

export type Stall = {
  thread: Id;
  /** The request that held the thread. -1: code of no request, or (with `node` -1) nothing recorded ran. */
  root: Id;
  /** The node of the culprit that others waited behind for longest. */
  node: Id;
  /** The culprit's runs that others waited behind, where they follow each other with no other code between: from the start of the
   *  first to the end of the last. Garbage collection inside a run does not cut it. */
  t0: Us; t1: Us;
  /** The function that, with what it calls, is at least half of the stretch by samples: the most specific such one. '' when no
   *  function is: then the request is the name, and `parts` says what the time was. With no samples at all: where the node was made. */
  site: string;
  /** What the stretch was, largest first: the user's functions (each sample goes to one), 'garbage collection', 'runtime and
   *  libraries', and 'no sample' for time that no sample covers. */
  parts: { text: string; us: Us; frame?: Id }[];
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

type Fn = { frame: Id; text: string; us: Us };
const index = new WeakMap<Graph, Int32Array>();
/** The user's functions that samples show on a thread in the windows (they must not overlap), by time, largest first. */
export const fnsIn = (g: Graph, th: Id, wins: readonly (readonly [Us, Us])[]): Fn[] => th < 0 || !g.rec.samples.length ? [] : mix(g, th, wins).fns;

type Runs = { by: Map<Id, Int32Array>; first: Int32Array; last: Int32Array };
const runIndex = new WeakMap<Graph, Runs>();
/** The runs of each root (-1: code of no request), and for each run the first and the last run of its chain: runs of one root that
 *  follow each other on a thread with under 50 us between. */
function runsOf(g: Graph): Runs {
  let x = runIndex.get(g);
  if (x) return x;
  const { runs, nodes } = g.rec, M = runs.length, lists = new Map<Id, number[]>(), first = new Int32Array(M), last = new Int32Array(M);
  for (let r = 0; r < M; r++) {
    const root = nodes[runs[r].node].root, l = lists.get(root);
    if (l) l.push(r); else lists.set(root, [r]);
    first[r] = r > 0 && runs[r - 1].thread === runs[r].thread && nodes[runs[r - 1].node].root === root && runs[r].t0 - runs[r - 1].t1 < DUST ? first[r - 1] : r;
  }
  for (let r = M - 1; r >= 0; r--) last[r] = r + 1 < M && first[r + 1] === first[r] ? last[r + 1] : r;
  runIndex.set(g, x = { by: new Map([...lists].map(([k, v]) => [k, Int32Array.from(v)])), first, last });
  return x;
}
/** The runs of a root on a thread that lie in a..b, each cut to a..b. */
/** `chain` is the same for runs of the root that follow each other with no other code between. */
export function ranIn(g: Graph, th: Id, root: Id, a: Us, b: Us): { run: Id; chain: Id; t0: Us; t1: Us }[] {
  const { runs } = g.rec, ix = runsOf(g), list = ix.by.get(root), out: { run: Id; chain: Id; t0: Us; t1: Us }[] = [];
  if (!list) return out;
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1, r = runs[list[m]]; if (r.thread < th || (r.thread === th && r.t1 <= a)) lo = m + 1; else hi = m; }
  for (; lo < list.length; lo++) { const r = runs[list[lo]]; if (r.thread !== th || r.t0 >= b) break; out.push({ run: list[lo], chain: ix.first[list[lo]], t0: Math.max(r.t0, a), t1: Math.min(r.t1, b) }); }
  return out;
}
/** What a thread did in the windows (they must not overlap), by samples and by the pauses of the runtime.
 *  - A collection that the runtime reports is its own part, exactly.
 *  - A sample stands for its whole interval. If its instant lies in a window, it is a vote for the windows: over many small
 *    windows the votes give each function its share with no bias, where a cut of each sample to its window would lose most of it.
 *  - The time that samples cover is divided by the votes (by overlap, if no instant lies in a window). Time that no sample covers,
 *    or where the thread was off the CPU, is "no sample". So the parts add up to the windows at most.
 *  - Time in which perfly held the thread is in no part and not in the total.
 *  `votes`: how many samples the shares rest on. `name`: the most specific function that, with what it calls, is at least half of
 *  the sampled time; undefined when none is. */
export function mix(g: Graph, th: Id, wins: readonly (readonly [Us, Us])[]): { total: Us; fns: Fn[]; gc: Us; none: Us; votes: number; name?: Fn; parts: { text: string; us: Us; frame?: Id }[] } {
  const rec = g.rec, { samples, pauses } = rec;
  // Weights by vote (v) and by overlap (o), for each function, for the runtime, the collector's own frames and time off the CPU.
  type W = { v: number; o: number };
  const own = new Map<Id, W & { f: Fn }>(), incl = new Map<Id, W>(), lib: W = { v: 0, o: 0 }, col: W = { v: 0, o: 0 }, off: W = { v: 0, o: 0 }, all: W = { v: 0, o: 0 };
  let total = 0, gc = 0, covered = 0, votes = 0;
  let at = index.get(g);
  if (!at) { at = new Int32Array(rec.threads.length + 1); for (const s of samples) at[s.thread + 1]++; for (let i = 0; i < rec.threads.length; i++) at[i + 1] += at[i]; index.set(g, at); }
  const part = (t0: Us, t1: Us) => {
    let lo = at![th], hi = at![th + 1];
    while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].t <= t0) lo = m + 1; else hi = m; }
    for (let from = t0; lo < at![th + 1] && samples[lo].t - samples[lo].us < t1; lo++) {
      const sm = samples[lo], o = Math.min(sm.t, t1) - Math.max(sm.t - sm.us, from), v = sm.t <= t1 ? sm.us : 0;
      from = Math.max(from, Math.min(sm.t, t1));
      if (o <= 0 && !v) continue;
      covered += Math.max(0, o); if (v) votes++;
      const add = (w: W) => { w.v += v; w.o += Math.max(0, o); };
      add(all);
      if (offCpu(rec, sm.stack)) { add(off); continue; }
      const f = spot(g, sm.stack), st = rec.stacks[sm.stack] ?? [], had = new Set<Id>();
      if (!f && st.length && /garbage collect/i.test(rec.frames[st[st.length - 1]].name)) { add(col); continue; }
      if (f) { let x = own.get(f.frame); if (!x) own.set(f.frame, x = { v: 0, o: 0, f: { ...f, us: 0 } }); add(x); } else add(lib);
      for (const fr of st) { const c = g.fn[fr]; if (rec.frames[fr].kind === 'own' && !had.has(c)) { had.add(c); let x = incl.get(c); if (!x) incl.set(c, x = { v: 0, o: 0 }); add(x); } }
    }
  };
  if (th >= 0) for (const [a, b] of wins) {
    if (b <= a) continue;
    total += b - a;
    let x = a, p = g.tpAt[th];
    const end = g.tpAt[th + 1];
    if (end - p > 8) { let lo = p, hi = end; while (lo < hi) { const m = (lo + hi) >> 1; if (pauses[m].t1 <= a) lo = m + 1; else hi = m; } p = lo; }
    for (; p < end && pauses[p].t0 < b; p++) {
      if (pauses[p].kind !== 'gc' || pauses[p].t1 <= x) continue;
      const c = Math.max(pauses[p].t0, x), d = Math.min(pauses[p].t1, b);
      if (samples.length && c > x) part(x, c);
      if (pauses[p].ours) total -= d - c; else gc += d - c;
      x = d;
    }
    if (samples.length && x < b) part(x, b);
  }
  // The covered time, divided by the votes; by overlap when no sample's instant is in a window.
  const byVote = all.v > 0, k = byVote ? covered / all.v : 1, us = (w: W) => (byVote ? w.v : w.o) * k;
  gc += us(col);
  const fns = [...own.values()].map(x => ({ ...x.f, us: us(x) })).filter(f => f.us > 0).sort((a, b) => b.us - a.us), none = Math.max(0, total - gc - us(lib) - fns.reduce((v, f) => v + f.us, 0));
  let name: Fn | undefined;
  // A function with a name before one with none (a callback written in place): its caller says more. On a tie, the deeper one.
  const anon = (f: Id) => +/^\(?anonymous\)?$|^$|<.*>/.test(rec.frames[f].name);
  // Half of the time that samples speak for. Where a callback with no name is all that is half, the function with the most time
  // of its own says more, if it has a name and a third of the sampled time of the user's code.
  // No name when samples speak for half of the time or less: the rest can be anything.
  const seen = total - none - gc > 0.5 * (total - gc) ? total - none - gc : 0, ownSum = fns.reduce((v, f) => v + f.us, 0);
  for (const [frame, w] of incl) { const u = us(w); if (seen > 0 && u >= 0.5 * seen && (!name || anon(frame) < anon(name.frame) || (anon(frame) === anon(name.frame) && u <= name.us))) name = { frame, text: frameText(rec, frame), us: u }; }
  if (seen > 0 && (!name || anon(name.frame)) && fns.length && !anon(fns[0].frame) && fns[0].us >= ownSum / 3 && ownSum >= 0.25 * seen) name = fns[0];
  const R = Math.round, parts = [...fns.slice(0, 5).map(f => ({ text: f.text, us: R(f.us), frame: f.frame })), { text: 'garbage collection', us: R(gc) }, { text: 'runtime and libraries', us: R(us(lib)) }, { text: 'no sample', us: samples.length ? R(none) : 0 }].filter(x => x.us > 0).sort((a, b) => b.us - a.us);
  // Whole numbers: the sum stays at most the windows.
  for (let over = parts.reduce((v, p) => v + p.us, 0) - total, i = 0; over > 0 && i < parts.length; i++) { const d = Math.min(over, parts[i].us); parts[i].us -= d; over -= d; }
  return { total, fns, gc, none, votes, name, parts: parts.filter(x => x.us > 0) };
}

export function stalls(g: Graph, ledgers: Ledger[]): Stall[] {
  const { runs } = g.rec, T = g.rec.threads.length, idx = runsOf(g);
  /** One unbroken wait of a victim in a thread's queue, and the time of it behind each culprit request. */
  type Wait = { root: Id; a: Us; b: Us; by: [Id, Us][] };
  type Open = Stall & { per: Map<Id, Us>; nodes: Map<Id, Us> };
  const waits: Wait[][] = Array.from({ length: T }, () => []), out: Open[] = [], chains = new Map<Id, Open>(), last = new Map<string, Open>();
  const fresh = (thread: Id, root: Id, node: Id, t0: Us, t1: Us): Open => { const x: Open = { thread, root, node, t0, t1, site: '', parts: [], waited: 0, victims: [], drained: -1, after: -1, per: new Map(), nodes: new Map() }; out.push(x); return x; };
  const add = (x: Open, victim: Id, node: Id, d: Us) => { x.waited += d; x.per.set(victim, (x.per.get(victim) ?? 0) + d); x.nodes.set(node, (x.nodes.get(node) ?? 0) + d); };
  for (const L of ledgers) {
    let w: Wait | undefined, th = -1;
    for (const s of L.segs) {
      if (s.cause === 'recorder' && w && th === s.thread && w.b === s.t0) { w.b = s.t1; continue; } // a part of the same wait
      if (s.via || (s.cause !== 'queued' && s.cause !== 'self') || s.thread < 0) { w = undefined; continue; }
      if (w && th === s.thread && w.b === s.t0) w.b = s.t1; else waits[th = s.thread].push(w = { root: L.root, a: s.t0, b: s.t1, by: [] });
      const c = s.by.node < 0 ? -2 : s.by.root, e = w.by.find(y => y[0] === c), d = s.t1 - s.t0;
      if (e) e[1] += d; else w.by.push([c, d]);
      // The time goes to the culprit's runs that the segment stands for, by their length. Each chain of runs is one stall.
      const ran = s.by.node < 0 ? [] : ranIn(g, s.thread, s.by.root, s.span?.[0] ?? s.t0, s.span?.[1] ?? s.t1), all = ran.reduce((a, y) => a + y.t1 - y.t0, 0);
      if (all > 0) for (const y of ran) {
        const f = idx.first[y.run];
        let x = chains.get(f);
        const r = runs[y.run];
        if (!x) chains.set(f, x = fresh(s.thread, s.by.root, r.node, r.t0, r.t1));
        x.t0 = Math.min(x.t0, r.t0); x.t1 = Math.max(x.t1, r.t1); add(x, L.root, r.node, d * (y.t1 - y.t0) / all);
      } else {
        // No recorded run in it: pieces that touch are one stall.
        const k = `${s.thread}|${c}`;
        let x = last.get(k);
        if (!x || s.t0 > x.t1 + DUST || s.t1 < x.t0 - DUST) last.set(k, x = fresh(s.thread, s.by.node < 0 ? -1 : s.by.root, s.by.node, s.t0, s.t1));
        x.t0 = Math.min(x.t0, s.t0); x.t1 = Math.max(x.t1, s.t1); add(x, L.root, s.by.node, d);
      }
    }
  }
  // When each thread next has nothing to run: the first gap of 50 us or more after a run. One pass over each thread, from its end.
  const idle = new Float64Array(runs.length);
  for (let th = 0; th < T; th++) for (let i = g.trAt[th + 1] - 1; i >= g.trAt[th]; i--) idle[i] = i + 1 < g.trAt[th + 1] && runs[i + 1].t0 - runs[i].t1 < DUST ? idle[i + 1] : runs[i].t1;
  for (const w of waits) w.sort((a, b) => a.b - b.b);
  out.sort((a, b) => b.waited - a.waited);
  out.forEach((x, k) => {
    x.waited = Math.round(x.waited);
    x.victims = [...x.per].map(([root, us]) => ({ root, us: Math.round(us) })).sort((a, b) => b.us - a.us);
    let top = 0;
    for (const [n, us] of x.nodes) if (us > top) { top = us; x.node = n; }
    if (x.node >= 0) {
      if (!g.rec.samples.length) x.site = where(g, x.node);
      else if (k < 2000 || x.t1 - x.t0 >= 1000) { const m = mix(g, x.thread, [[x.t0, x.t1]]); x.site = m.name?.text ?? ''; x.parts = m.parts; }
    }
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
