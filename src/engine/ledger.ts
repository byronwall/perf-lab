/** The ledger of one root: segments that tile its elapsed time, each with one cause and one culprit.
 *  It walks back from the end of the root. At each instant the root waits for the one thing that, traced back from the end, came last.
 *  So the segments are also the critical path. */
import { GUESS, type Recording, type Id, type Us, type Known } from '../recording.ts';
import { inStep, inQueue, DUST, graph, ready, pieces, holders, recorderIn, runBefore, runHolding, runAfter, firstRun, spot, type Graph, type Cause } from './graph.ts';

export type Culprit = {
  /** The root whose run, hold or work it is. -1 when it has none. */ root: Id;
  node: Id;
  /** The node's stack; for a hold, the stack that asked for it. */ stack: Id;
  /** An index into `graph(rec).resources`. */ resource: Id;
};
export type Seg = {
  t0: Us; t1: Us;
  cause: Cause;
  /** In a wait for another root (lock, pool, shared, request): what that root did at this time. */
  doing?: Cause;
  /** On unknown time: the callback was ready and its thread ran nothing. The machine gave the thread no CPU, or the runtime ran code
   *  that the recorder does not see. */
  idle?: true;
  /** The walk came here through a guess (GUESS), so this may not be on the path, and other code of that time may be. */
  guess?: true;
  /** The node that ran or waited. */
  node: Id;
  /** The thread, for code that ran and for time in a queue. Else -1. */
  thread: Id;
  /** The root whose work this is. */
  root: Id;
  by: Culprit;
  /** A segment that is the sum of many short ones (a queue behind hundreds of runs): the time in which they lay. The segment's own
   *  place inside that time says nothing; its length is exact. */
  span?: readonly [Us, Us];
  /** In a wait for another root: the root that handed over at the end of the wait, and the stack of the node that did so. */
  via?: { root: Id; stack: Id };
  /** On code of the root: how long the recorder itself worked in it. That time is the segment of cause `recorder` after this one, so the code lasted from t0 to t1 + ours. */
  ours?: Us;
  known: Known | 'none';
  /** A wait whose end is known only as an interval: this much of it may be time in a busy loop's queue. */
  stall: Us;
  /** Time in a queue that is an estimate: the I/O had no recorded end. How the end is known: see `Graph.ioHow`. */
  est?: 1 | 2 | 3;
  /** A network or child process wait that a root of another process answered: that root. `deep()` opens it. */
  inside?: Id;
};
/** Work of the root that the path did not wait for. */
export type Off = { node: Id; cause: Cause; t0: Us; /** When it was done. -1: never. */ t1: Us; /** How much later it could be done at no cost. -1: nothing waited for it. */ slack: Us };
export type Ledger = {
  root: Id; t0: Us; t1: Us;
  /** The root had not ended, or `end` was given: the last segment is what it waited for at that time, inferred. */
  open: boolean;
  segs: Seg[];
  totals: Partial<Record<Cause, Us>>;
  /** Nodes on the critical path, first to last. */
  path: Id[];
  /** Where the path waited for a promise that a run settled: the time, and the run that then went on. */
  joins: { t: Us; run: Id }[];
  /** CPU time of the root, and the part of it on the path. */
  cpu: Us; cpuOnPath: Us;
  off: Off[];
};

/** The ledger with the recorder's own work taken out of the root's code: what ran on the path, and what ran while the path was in the queue
 *  behind it (`self`). Each segment that has some becomes two: the code, and after it one of cause `recorder` with all of that work, which
 *  lay anywhere in the time of both (`span`). Time behind the code of another root is not divided. */
export function without(g: Graph, L: Ledger): Ledger {
  const { rec } = g; if (!rec.recorder.length) return L;
  const segs: Seg[] = [], totals = { ...L.totals }; let took = 0, onPath = 0;
  /** A segment that is the sum of many runs has the part that the recorder had of the root's runs in that time. */
  const part = (s: Seg, [a, b]: readonly [Us, Us]): Us => {
    let us = 0, all = 0;
    for (let i = runAfter(g, s.thread, a); i < g.trAt[s.thread + 1] && rec.runs[i].t0 < b; i++) { const r = rec.runs[i], x = Math.max(r.t0, a), y = Math.min(r.t1, b); if (y > x && rec.nodes[r.node].root === s.by.root) { all += y - x; us += recorderIn(rec, s.thread, x, y); } }
    return all ? Math.round((s.t1 - s.t0) * us / all) : 0;
  };
  for (const s of L.segs) {
    const ours = (s.cause === 'run' || s.cause === 'self') && !s.via && s.thread >= 0 ? s.span ? part(s, s.span) : recorderIn(rec, s.thread, s.t0, s.t1) : 0;
    if (!ours) { segs.push(s); continue; }
    const cut = s.t1 - ours; took += ours; totals[s.cause]! -= ours; if (s.cause === 'run') onPath += ours;
    if (cut > s.t0) segs.push({ ...s, t1: cut, ...(s.span ? {} : { ours }) });
    segs.push({ ...s, t0: cut, cause: 'recorder', span: s.span ?? [s.t0, s.t1], known: 'inferred' });
  }
  if (!took) return L;
  totals.recorder = (totals.recorder ?? 0) + took; for (const c of ['run', 'self'] as const) if (!totals[c]) delete totals[c];
  let cpu = L.cpu; for (let i = g.rnAt[L.root]; i < g.rnAt[L.root + 1]; i++) for (let j = g.nrAt[g.rn[i]]; j < g.nrAt[g.rn[i] + 1]; j++) { const r = rec.runs[g.nr[j]], a = Math.max(r.t0, L.t0), b = Math.min(r.t1, L.t1); if (b > a) cpu -= recorderIn(rec, r.thread, a, b); }
  return { ...L, segs, totals, cpu: Math.max(cpu, L.cpuOnPath - onPath), cpuOnPath: L.cpuOnPath - onPath };
}

type Via = { cause: Cause; root: Id; stack: Id; resource: Id };
const ioCause = (k: string): Cause => k === 'other' ? 'io' : k as Cause;
export const waitCause = (g: Graph, n: Id): Cause => { const nd = g.rec.nodes[n]; return nd.kind === 'timer' ? 'timer' : nd.io ? ioCause(nd.io.kind) : 'unknown'; };
const heldCause = (kind: string): Cause => kind === 'lock' ? 'lock' : kind === 'pool' ? 'pool' : 'threadpool';

export function ledger(rec: Recording, rootId: Id, end?: Us): Ledger {
  const g = graph(rec), { nodes, runs } = rec, R = rec.roots[rootId];
  const open = R.t1 < 0 || end !== undefined, t1 = end ?? (R.t1 < 0 ? rec.meta.end : R.t1);
  const rev: Seg[] = [], joins: { t: Us; run: Id }[] = [], kids = g.kids.get(rootId);
  let n = R.last, t = t1, stop = R.t0, via: Via | undefined, guess = false;
  const stack: { n: Id; stop: Us; via: Via | undefined }[] = [];

  /** Adds [a, t] and moves t back to a. */
  const put = (a: Us, cause: Cause, node: Id, thread: Id, by: Culprit, known: Known | 'none', stall = 0) => {
    if (a >= t) return;
    const root = node >= 0 ? nodes[node].root : -1;
    const s: Seg = { t0: a, t1: t, cause, node, thread, root, by, known, stall };
    if (via && cause !== 'recorder') { s.doing = cause; s.cause = via.cause; s.via = { root: via.root, stack: via.stack }; if (by.resource < 0) by.resource = via.resource; if (known === 'measured' && via.resource >= 0) s.known = 'inferred'; }
    if (guess) { s.guess = true; if (s.known === 'measured') s.known = 'inferred'; }
    rev.push(s); t = a;
  };
  const own = (node: Id): Culprit => ({ root: node >= 0 ? nodes[node].root : -1, node, stack: node >= 0 ? nodes[node].stack : -1, resource: -1 });
  /** Adds [a, t] on a thread, split by what the thread did. `self` is the run that the node itself did, or -1 for time in the queue. */
  const onThread = (a: Us, node: Id, th: Id, self: Id, forced = 0) => {
    const root = nodes[node].root, nd = nodes[node], io = nd.kind === 'timer' || nd.kind === 'io';
    const i0 = runAfter(g, th, a), end = g.trAt[th + 1];
    const mark = rev.length, top = t;
    // Time in the queue after an estimate of when the I/O ended is itself an estimate.
    const ps = pieces(g, th, a, t), how = forced || (self < 0 && nd.kind === 'io' ? g.ioHow[node] : 0), guess = how > 1;
    // The end of the I/O is an estimate, and the loop was idle after it: the callback was not ready then, for a loop runs what is
    // ready. So the time behind other code is at most the time in the queue.
    let woke = -1;
    if (how > 0 && self < 0 && !inQueue(ps.reduce((x, p) => x + (p.kind === 0 ? p.t1 - p.t0 : 0), 0), t - a)) for (let i = ps.length - 1; i >= 0 && woke < 0; i--) if (ps[i].kind === 0 && ps[i].t1 - ps[i].t0 >= DUST) woke = i;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i], who = p.id >= 0 ? runs[p.id].node : -1, c = own(who);
      if (p.kind === 0 && self < 0) {
        // The thread did nothing while the node was ready. A timer or I/O callback that came late: the wait lasted longer than asked.
        // A gap under 50 us between two callbacks is the runtime's own cost: it goes to the run beside it.
        const q = ps[i + 1] ?? ps[i - 1], dust = p.t1 - p.t0 < DUST, by = q && q.id >= 0 ? runs[q.id].node : -1;
        if (io) put(p.t0, waitCause(g, node), node, -1, own(node), guess ? 'inferred' : 'measured');
        // Nothing ran, so this is not time in a queue. The node waited on: for the other root that settled its promise, as a bound
        // (the thread may be blocked in the call), else for a thing that no record names.
        else if (!dust) { const keep = via, k = rev.length; via ??= foreign(node); put(p.t0, 'unknown', node, -1, own(node), via ? 'bound' : 'none'); if (!via && rev.length > k) rev[k].idle = true; via = keep; }
        else if (!q || by < 0) put(p.t0, 'run', node, th, own(node), 'inferred');
        else if (q.kind === 2) put(p.t0, 'gc', node, th, own(by), 'measured');
        else if (q.kind === 4) put(p.t0, 'recorder', node, th, own(-1), 'measured');
        else put(p.t0, by >= 0 && root >= 0 && nodes[by].root === root ? 'self' : 'queued', node, th, own(by), by >= 0 ? 'measured' : 'inferred');
      } else if (p.kind === 4) put(p.t0, 'recorder', node, th, own(-1), 'measured'); // nobody is to blame
      else if (p.kind === 2) put(p.t0, 'gc', node, th, c, 'measured');
      else if (p.kind === 3) put(p.t0, 'queued', node, th, c, i < woke ? 'bound' : 'inferred');
      else if (p.id === self && self >= 0) put(p.t0, 'run', node, th, c, 'measured');
      else { const k = rev.length; put(p.t0, who >= 0 && root >= 0 && c.root === root ? 'self' : 'queued', node, th, c, i < woke ? 'bound' : who >= 0 && !guess ? 'measured' : 'inferred'); if (how && rev.length > k) rev[k].est = how as 1 | 2 | 3; }
    }
    // A queue behind hundreds of runs. One segment for each would make the ledger of a loaded server too large to hold. So the time is
    // cut into 16 windows. In each, every culprit root gets one segment with the sum of what its runs took there, and names its
    // longest run. The sums are exact; only the place of a segment inside its window is not.
    if (rev.length - mark <= 64) return;
    const all = rev.splice(mark), step = (top - a) / 16, out: Seg[] = [];
    let at = top;
    for (let i = 0; i < all.length;) {
      const w = Math.min(15, Math.floor((top - all[i].t1) / step)), m = new Map<string, { s: Seg; us: Us; long: Us; a: Us; b: Us }>();
      for (; i < all.length && Math.min(15, Math.floor((top - all[i].t1) / step)) === w; i++) {
        const x = all[i], d = x.t1 - x.t0, k = `${x.cause}|${x.doing}|${x.by.root}|${x.known}|${x.thread}|${x.est}|${x.by.root < 0 && x.cause !== 'unknown' ? x.by.node : ''}`, v = m.get(k);
        if (!v) m.set(k, { s: x, us: d, long: d, a: x.t0, b: x.t1 }); else { v.us += d; v.a = x.t0; if (d > v.long) { v.long = d; v.s = x; } }
      }
      for (const v of m.values()) { out.push({ ...v.s, t1: at, t0: at - v.us, span: Object.freeze([v.a, v.b] as const) }); at -= v.us; }
    }
    rev.push(...out);
  };
  /** For a reaction whose promise another root settled: how it waits for that root. */
  const foreign = (node: Id): Via | undefined => {
    const nd = nodes[node], p = nd.kind === 'reaction' ? nd.trigger : -1, s = p < 0 ? -1 : nodes[p].settler, from = s < 0 ? -1 : nodes[s].root, res = g.handover.get(p) ?? -1;
    if (from < 0 || from === rootId || from === nd.root) return undefined;
    return nodes[p].type === 'message' ? { cause: 'process', root: from, stack: nodes[s].stack, resource: -1 }
      : { cause: g.waiters[p] > 1 ? 'shared' : res >= 0 ? heldCause(g.resources[res].kind) : 'request', root: from, stack: nodes[s].stack, resource: g.waiters[p] > 1 ? -1 : res };
  };
  const wait = (a: Us, node: Id, th: Id, lo: Us) => {
    // A root that this root began in another process, which ended in this wait: the answer was there when that root ended.
    // The time after that is time in the queue of this thread. This also holds for a socket that many requests share.
    if (lo < t && kids) for (const k of kids) {
      const K = rec.roots[k];
      if (K.t1 > Math.max(a, lo) && K.t1 < t && K.t0 >= a - 1000 && nodes[node].io && (nodes[node].io!.kind === 'net' || nodes[node].io!.kind === 'child')) { onThread(K.t1, node, th, -1, 1); lo = t; break; }
    }
    const stall = lo < t ? pieces(g, th, Math.max(lo, a), t).reduce((s, p) => s + (p.kind ? p.t1 - p.t0 : 0), 0) : 0;
    // Nothing says when a file call ended while its thread was busy. Where that thread ran the root's own code, and not the steps of a
    // call, the time stays when the call is gone: it is time behind that code, at most.
    if (stall && g.callOf[node] >= 0) for (const p of pieces(g, th, Math.max(lo, a), t).reverse()) if (p.kind === 1 && p.t1 - p.t0 >= DUST && nodes[runs[p.id].node].root === nodes[node].root && !inStep(g, runs[p.id].node, p.t0)) {
      put(p.t1, waitCause(g, node), node, -1, own(node), 'bound', t - p.t1);
      put(p.t0, 'self', node, th, own(runs[p.id].node), 'bound');
    }
    const rest = Math.min(stall, Math.max(0, t - Math.max(lo, a)));
    put(a, waitCause(g, node), node, -1, own(node), stall ? 'bound' : g.ioHow[node] > 1 ? 'inferred' : 'measured', rest);
  };
  /** Adds [a, t] as a wait for hold h, split at each change of who had the resource. The culprit is the holder that lets go next. */
  const held = (a: Us, node: Id, h: Id) => {
    const hd = g.holds[h], res = g.resources[hd.resource], list = holders(g, hd.resource, a, t, h), cuts = new Set<Us>([a]);
    for (const i of list) for (const x of [g.holds[i].grant, g.holds[i].release]) if (x > a && x < t) cuts.add(x);
    for (const x of [...cuts].sort((p, q) => q - p)) {
      let best = -1;
      for (const i of list) { const o = g.holds[i]; if (o.grant <= x && (o.release < 0 || o.release >= t) && (best < 0 || (o.release < 0 ? Infinity : o.release) < (g.holds[best].release < 0 ? Infinity : g.holds[best].release))) best = i; }
      const o = best >= 0 ? g.holds[best] : undefined;
      put(x, heldCause(res.kind), node, -1, { root: o ? o.root : -1, node: best >= 0 ? g.holdNode[best] : -1, stack: o ? o.stack : -1, resource: hd.resource }, hd.inferred ? 'inferred' : 'measured');
    }
  };
  const none = (a: Us, node: Id) => put(a, 'unknown', node, -1, own(node), 'none');

  if (open || n < 0) {
    // What did the root wait for at t1? The run of the root that held t1; else the newest timer, I/O or hold that was not done yet.
    let last = -1, w = -1;
    for (let i = g.rnAt[rootId]; i < g.rnAt[rootId + 1]; i++) {
      const m = g.rn[i], r = runBefore(g, m, t1), nd = nodes[m];
      if (r >= 0 && (last < 0 || runs[r].t0 > runs[last].t0)) last = r;
      if (r < 0 && nd.init < t1 && (nd.kind === 'timer' || nd.kind === 'io' || g.nodeHold[m] >= 0) && (w < 0 || nd.init >= nodes[w].init)) w = m;
    }
    if (last >= 0 && runs[last].t1 >= t1) n = runs[last].node;
    else if (w >= 0 && (last < 0 || nodes[w].init >= runs[last].t0)) {
      const a = Math.max(nodes[w].init, stop), h = g.nodeHold[w];
      if (h >= 0 && !nodes[w].io) held(a, w, h); else put(a, waitCause(g, w), w, -1, own(w), 'inferred');
      n = nodes[w].creator;
    } else if (last >= 0) { none(Math.max(runs[last].t1, stop), runs[last].node); n = runs[last].node; }
  }

  // A broken recording can link nodes in a ring (a node that is its own creator). The walk must end on any input: the same node
  // twice at one instant ends that branch as unknown, and so does a walk of more steps than the recording has nodes and runs.
  const seen = new Set<Id>();
  let at = t, left = 4 * (nodes.length + runs.length) + 1000;
  for (;;) {
    if (t <= stop) { const f = stack.pop(); if (!f) break; ({ n, stop, via } = f); continue; }
    if (t !== at) { at = t; seen.clear(); }
    if (seen.has(n) || left-- <= 0) { if (left <= 0) { stop = R.t0; stack.length = 0; } none(stop, n); continue; }
    seen.add(n);
    // The run in which t lies; else the last run before t, and the gap between them has no known cause.
    let r = runHolding(g, n, t);
    if (r < 0 && n >= 0) r = runBefore(g, n, t);
    if (r < 0) { none(stop, n); continue; }
    const run = runs[r], nd = nodes[n];
    if (run.t1 < t) {
      // In a replay, code that was moved off its thread goes on after it gave the thread back, until `off`. That is still the node's code.
      const off = (run as { off?: Us }).off ?? -1;
      if (off > run.t1) { if (off < t) none(Math.max(off, stop), n); if (t > stop) put(Math.max(run.t1, stop), 'run', n, -1, own(n), 'inferred'); }
      else none(Math.max(run.t1, stop), n);
      if (t <= stop) continue;
    }
    onThread(Math.max(run.t0, stop), n, run.thread, r);
    if (t <= stop) continue;
    const [lo, hi] = ready(g, n, r);
    onThread(Math.max(hi, stop), n, run.thread, -1);
    if (t <= stop) continue;
    if (nd.kind === 'entry') { none(stop, n); continue; }
    const h = g.nodeHold[n], floor = Math.max(nd.init, stop);
    if (h >= 0) {
      const hd = g.holds[h], a = Math.max(Math.min(hd.request, nd.init), stop);
      if (nd.io) wait(Math.min(Math.max(hd.grant < 0 ? a : hd.grant, a), t), n, run.thread, lo);
      held(a, n, h);
    } else if (nd.kind === 'timer' || nd.kind === 'io') {
      // A later callback of a timer or an I/O call of a root (a timer that repeats, more data, the close of a pipe): the wait began
      // when the callback before it ended. That callback is code on the path, and so is the wait before it.
      const q = nd.root >= 0 && g.nr[g.nrAt[n]] !== r ? runBefore(g, n, run.t0) : -1;
      if (q >= 0 && runs[q].t1 > floor) { wait(Math.min(runs[q].t1, t), n, run.thread, lo); seen.delete(n); continue; }
      wait(floor, n, run.thread, lo);
      // A thread of a native pool that got its work from the kernel: its creator is the work it did before, which is a guess. All that the walk adds from here on is one too.
      if (nd.io?.detail.endsWith(GUESS)) guess = true;
    }
    else if (nd.kind === 'reaction' && t > floor) {
      // The promise settled after the wait began. Its cause is the run that settled it, back to when the wait began.
      const p = nd.trigger, s = p < 0 ? -1 : nodes[p].settler;
      if (p < 0 || s < 0) none(floor, n);
      else {
        const v = via ?? foreign(n);
        joins.push({ t, run: r });
        // Threads run side by side. The one that ended this wait did so when all that it did was done, also what it did before the wait began.
        if (rec.threads[run.thread].runtime === 'native') { n = s; via = v; continue; }
        stack.push({ n: nd.creator, stop, via });
        n = s; stop = floor; via = v;
        continue;
      }
    }
    none(floor, n);
    n = nd.creator;
  }

  const segs = rev.reverse(), totals: Partial<Record<Cause, Us>> = {}, path: Id[] = [], on = new Set<Id>();
  let cpuOnPath = 0, cpu = 0;
  for (const s of segs) {
    totals[s.cause] = (totals[s.cause] ?? 0) + s.t1 - s.t0;
    // A run of shared plumbing (root -1) on the path is the root's own code.
    if (s.cause === 'run' && !s.via) { cpuOnPath += s.t1 - s.t0; if (s.root !== rootId || s.known === 'inferred') cpu += s.t1 - s.t0; }
    if (s.node >= 0 && !on.has(s.node)) { on.add(s.node); path.push(s.node); }
  }
  joins.reverse();
  // A call that another recorded process answered: the root that this root began, which lies in the wait.
  // An answer can come in parts (the head, then the body; a stream): then the root lies in several waits of one node, and the code
  // that read each part runs between them.
  if (kids) {
    const by = new Map<Id, Seg[]>();
    for (const s of segs) if (!s.via && (s.cause === 'net' || s.cause === 'child' || s.cause === 'io')) { const l = by.get(s.node); if (l) l.push(s); else by.set(s.node, [s]); }
    const most = new Map<Seg, Us>();
    for (const ws of by.values()) for (const k of kids) {
      const K = rec.roots[k];
      if (K.t1 < 0) continue;
      const o = ws.map(s => Math.max(0, Math.min(K.t1, s.t1) - Math.max(K.t0, s.t0))), hit = ws.filter((_, n) => o[n] > 0);
      if (!hit.length) continue;
      // The root is known to be a child of this one. Half of it in the waits of one node is enough to say which node: the caller
      // can go on with the first part of the answer while the root still writes the rest.
      if (o.reduce((x, y) => x + y, 0) >= 0.5 * (K.t1 - K.t0)) ws.forEach((s, n) => { if (o[n] > (most.get(s) ?? 0)) { most.set(s, o[n]); s.inside = k; } });
    }
  }
  const off: Off[] = [];
  for (let i = g.rnAt[rootId]; i < g.rnAt[rootId + 1]; i++) {
    const m = g.rn[i], nd = nodes[m];
    for (let j = g.nrAt[m]; j < g.nrAt[m + 1]; j++) { const x = runs[g.nr[j]]; cpu += Math.max(0, Math.min(x.t1, t1) - Math.max(x.t0, R.t0)); }
    if ((nd.kind !== 'timer' && nd.kind !== 'io') || on.has(m) || nd.init < R.t0 || nd.init > t1) continue;
    const r = firstRun(g, m);
    if (r < 0) { off.push({ node: m, cause: waitCause(g, m), t0: nd.init, t1: -1, slack: -1 }); continue; }
    // Its result was handed on by the end of its run. The first join of the path after that is the first place that can need it.
    const done = ready(g, m, r)[1], e = runs[r].t1;
    let lo = 0, hi = joins.length;
    while (lo < hi) { const k = (lo + hi) >> 1; if (joins[k].t < e) lo = k + 1; else hi = k; }
    off.push({ node: m, cause: waitCause(g, m), t0: nd.init, t1: done, slack: lo < joins.length ? joins[lo].t - done : e <= t1 ? t1 - done : -1 });
  }
  return { root: rootId, t0: R.t0, t1, open, segs, totals, path, joins, cpu, cpuOnPath, off };
}

/** Waits on the path of a native program that another thread ended, longest first. The path goes on through that thread, so the wait itself is in no segment. */
export function handed(rec: Recording, L: Ledger): { node: Id; t0: Us; t1: Us; /** Such as `main (a.c:7) waited 733 ms for it`. */ who: string; what: string }[] {
  const g = graph(rec);
  return L.joins.flatMap(j => { const { node, thread } = rec.runs[j.run], n = rec.nodes[node]; return rec.threads[thread].runtime === 'native' && n.type.startsWith('waits') ? [{ node, t0: Math.max(n.init, L.t0), t1: j.t, who: spot(g, n.stack, true)?.text || rec.threads[thread].name, what: n.type }] : []; }).sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0));
}

/** One line of a ledger for display: segments next to each other with the same cause and culprit, with dust folded in. */
export type Step = { t0: Us; t1: Us; cause: Cause; doing?: Cause; by: Culprit; via?: { root: Id; stack: Id }; node: Id; known: Known | 'none'; /** The real segments, in time order, and their time by cause. */ segs: Seg[]; totals: Partial<Record<Cause, Us>> };
/** The ledger in a few lines. A segment under 0.5% of the root joins the line before it. Each line takes the cause, the culprit and
 *  the node of the part of it that is longest in all. The times of the real segments stay in `segs`. */
export function steps(L: Ledger, dust = 0.005): Step[] {
  const key = (s: Seg) => `${s.cause}|${s.doing ?? ''}|${s.by.root}|${s.by.resource}|${s.via?.root ?? ''}|${s.cause === 'run' || s.cause === 'self' || s.cause === 'queued' || s.cause === 'gc' || s.via ? '' : s.node}`;
  const min = dust * (L.t1 - L.t0), out: { k: string; segs: Seg[] }[] = [];
  for (const s of L.segs) { const l = out[out.length - 1], k = key(s); if (l && l.k === k) l.segs.push(s); else out.push({ k, segs: [s] }); }
  const big: { k: string; segs: Seg[] }[] = [];
  let lead: Seg[] = [];
  for (const x of out) {
    const d = x.segs[x.segs.length - 1].t1 - x.segs[0].t0, l = big[big.length - 1];
    if (d < min) { if (l) l.segs.push(...x.segs); else lead.push(...x.segs); }
    else if (l && l.k === x.k) l.segs.push(...x.segs);
    else { big.push({ k: x.k, segs: [...lead, ...x.segs] }); lead = []; }
  }
  if (lead.length) big.push({ k: '', segs: lead });
  return big.map(x => {
    const sum = new Map<string, { us: Us; seg: Seg }>(), totals: Partial<Record<Cause, Us>> = {};
    let top: { us: Us; seg: Seg } | undefined;
    for (const s of x.segs) {
      const k = key(s), d = s.t1 - s.t0, e = sum.get(k) ?? sum.set(k, { us: 0, seg: s }).get(k)!;
      e.us += d; if (d > e.seg.t1 - e.seg.t0) e.seg = s;
      totals[s.cause] = (totals[s.cause] ?? 0) + d;
      if (!top || e.us > top.us) top = e;
    }
    const s = top!.seg;
    return { t0: x.segs[0].t0, t1: x.segs[x.segs.length - 1].t1, cause: s.cause, doing: s.doing, by: s.by, via: s.via, node: s.node, known: s.known, segs: x.segs, totals };
  });
}

/** A segment of a ledger with the calls into other processes opened. `in` lists the roots entered, outermost first.
 *  `wire` marks the part of a call outside the root that answered it: the network, or the start and exit of a process.
 *  Between the call and the start of the answering root, the time in which that root's thread ran other code is `queued` behind that
 *  code: the request was there, and the server could not read it. The server's own times do not show this. */
export type Deep = Seg & { in: Id[]; wire?: boolean };
/** What the thread of root k did between `from` (when its caller sent the call) and its start: the runs that held it. */
export function arrival(g: Graph, k: Id, from: Us): { t0: Us; t1: Us; node: Id; thread: Id }[] {
  const { roots, runs } = g.rec, K = roots[k], r = K.first >= 0 ? firstRun(g, K.first) : -1;
  if (r < 0 || K.t0 <= from) return [];
  return pieces(g, runs[r].thread, from, K.t0).flatMap(p => p.kind === 1 && p.id >= 0 && p.t1 - p.t0 > 0 ? [{ t0: p.t0, t1: p.t1, node: runs[p.id].node, thread: runs[r].thread }] : []);
}
/** The ledger of a root, and in place of each wait that another recorded root answered, the ledger of that root. */
export function deep(L: Ledger, of: (root: Id) => Ledger, into: Id[] = [], g?: Graph): Deep[] {
  const out: Deep[] = [];
  for (const s of L.segs) {
    if (s.inside === undefined || into.includes(s.inside) || s.inside === L.root) { out.push({ ...s, in: into }); continue; }
    const K = of(s.inside), a = Math.max(K.t0, s.t0), b = Math.min(K.t1, s.t1), path = [...into, s.inside];
    let t = s.t0;
    if (g) for (const q of arrival(g, s.inside, s.t0)) {
      const nd = g.rec.nodes[q.node];
      if (q.t0 > t) out.push({ ...s, t0: t, t1: q.t0, in: into, wire: true });
      out.push({ ...s, t0: q.t0, t1: q.t1, cause: 'queued', node: K.segs[0]?.node ?? q.node, thread: q.thread, root: s.inside, by: { root: nd.root, node: q.node, stack: nd.stack, resource: -1 }, known: 'inferred', stall: 0, inside: undefined, in: path });
      t = q.t1;
    }
    if (a > t) out.push({ ...s, t0: t, t1: a, in: into, wire: true });
    for (const x of deep(K, of, path, g)) if (x.t1 > a && x.t0 < b) out.push({ ...x, t0: Math.max(x.t0, a), t1: Math.min(x.t1, b) });
    if (b < s.t1) out.push({ ...s, t0: b, in: into, wire: true });
  }
  return out;
}
