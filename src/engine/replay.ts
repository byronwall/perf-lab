/** What a change would save: a discrete-event replay of the whole recording.
 *  A thread runs one thing at a time. A run is let go when its cause is done: the run that made it or settled its promise (at the same
 *  place in that run), then its own wait, then a grant. A resource grants in the order of the requests.
 *  A thread takes the ready run with the lowest key. The key is the time the run was ready; a microtask has the key of the callback
 *  that let it go. A run that was recorded before runs that were ready sooner had the right of way: its key is moved down to theirs,
 *  so the keys of a thread rise in the recorded order. With no change, each thread so takes its runs in the recorded order and at
 *  the recorded times: the unchanged replay is the recording. A change moves a run in the order only as far as it moves its ready time. */
import type { Recording, Id, Us, Known } from '../recording.ts';
import { inQueue, DUST, graph, ready, pieces, runHolding, runBefore, runAfter, firstRun, recorderIn, runOfRoot, offCpu, type Graph, type Cause } from './graph.ts';
import { ledger, waitCause, without, type Ledger } from './ledger.ts';

export type Change =
  /** Make it k times faster (k below 1: slower; Infinity: remove it). `node`: the wait of a timer or I/O node, the code of any other
   *  node. `code`: the code of a node, also of a timer or I/O node. `root`: all code of a root. `fn` (a frame id): the share of each
   *  run that samples put in the function. `resource`: how long each hold lasts. */
  /** `but`: with `root` or `fn`, the steps of these timed calls (see `gone`) keep their speed: they are not code of the program. */
  | { speed: { node?: Id; code?: Id; fn?: Id; root?: Id; resource?: Id; but?: Id[] }; k: number }
  /** Move it off its thread: the code takes the time it took, for all that waits for it, but its thread is free for other runs.
   *  This is "do it in a worker" or "use the asynchronous call". `root`: all code of a root. `code`: the code of a node. `fn`: the
   *  share of each run that samples put in the function. */
  | { away: { root?: Id; code?: Id; fn?: Id } }
  /** A resource of `graph(rec).resources` gets room for n. */
  | { capacity: Id; n: number }
  /** Timers or I/O of one root that ran one after the other start together. Nothing measures that they are independent. */
  | { parallel: Id[] }
  /** Calls that the recorder timed (indexes into `rec.spans`, see `graph(rec).timed`) are not made. The answer is a range. At the
   *  least, the waits inside each call go, and every step of the runtime for it still runs. At the most, those steps go too, with the
   *  call's part of the run that made it (to when it gave control back). A fix that makes one call for all, or keeps the answers, lies between: the steps that go
   *  are in part the recorder's own work, which a run with no recorder never had. */
  | { gone: Id[] };
export type Verdict = 'replay' | 'bound' | 'invalid';
export type Outcome = {
  root: Id; was: Us;
  /** The new elapsed time. For `bound`: the true time lies between `low` and `now`. */
  now: number; low: number; saves: number;
  verdict: Verdict;
  /** Why the verdict is not `replay`. */
  why: string;
  known: Known;
  /** How far the unchanged replay of this root is from its recorded time. A saving is good to about this much. */
  off: Us;
};
/** What takes up the time that the change did not save. */
export type Limit = { cause: Cause; root: Id; resource: Id; node: Id; was: Us; now: Us };
export type Replay = {
  changes: Change[];
  /** The change itself cannot be replayed. */
  invalid?: string;
  of(root: Id): Outcome;
  /** Sum of the savings of every root with a verdict of replay or bound. */
  saves: number;
  /** The changed timeline as a recording, for a ledger of what would happen. */
  recording(): Recording;
  limit(root: Id): Limit | undefined;
};

type Plan = {
  g: Graph;
  dur: Float64Array;
  /** Time after a run in which the thread took nothing, though a run was ready: work of the runtime that is not recorded, or a GC pause. */
  tail: Float64Array;
  /** How much sooner than its ready time a run sorts (0 or less), and if it sorts with the run that let it go. */
  dK: Float64Array; micro: Uint8Array;
  /** Among runs with one key, the one that was ready first goes first. This moves that ready time down where the recorded order needs it. */
  dS: Float64Array;
  /** The order in which the runs came to be ready in the unchanged replay. Set by that replay. */
  came0?: Int32Array;
  /** When each run was ready in the recording. */
  hi: Float64Array;
  /** The run this run follows (-1: a fixed time, in `off`), where in that run, and the wait after it. */
  pred: Int32Array; off: Float64Array; wait: Float64Array;
  /** A reaction follows the run that settled its promise (`pred`) and the run that made the reaction (`pred2`), whichever is later. */
  pred2: Int32Array; off2: Float64Array; dep2At: Int32Array; dep2: Int32Array;
  /** Reactions that waited for a promise that another root settled. */
  cross: Id[];
  /** Roots that took or gave a home-made lock or pool. */
  stock: Set<Id>;
  /** For a run that waited for a hand-over of a home-made lock or pool: that resource. Else -1. */
  hand: Int32Array;
  /** The hold whose grant lets the run go. */
  runHold: Int32Array;
  depAt: Int32Array; dep: Int32Array;
  /** An inferred need: a join waits for work that ended before it in the recording. */
  softAt: Int32Array; soft: Int32Array; softCount: Int32Array;
  hReq: Int32Array; hReqOff: Float64Array; hLag: Float64Array; hRel: Int32Array; hRelOff: Float64Array; hDur: Float64Array; hRun: Int32Array; hSvc: Float64Array; /** For work on a thread of a pool: how long that thread took to take it after a place was free. */ hWake: Float64Array; hSkip: Uint8Array;
  reqIn: Map<Id, Id[]>; relIn: Map<Id, Id[]>;
  /** Where a root starts and ends: a run and an offset in it. `r0Lead`: the root began this long before its first run was ready. `r1Tail`: it ended this long after its last run. */
  r0: Int32Array; r0Off: Float64Array; r0Lead: Float64Array; r1: Int32Array; r1Off: Float64Array; r1Tail: Float64Array;
  /** A wait node whose call a recorded root of another process answered: those roots. To speed up the wait is to speed up them. */
  answered: Map<Id, Id[]>;
  /** For each root: the recorded roots that it waited for, with the time of each wait. */
  inside: Map<Id, [Id, Us][]>;
  /** For each root: roots of another process with no recorded parent that lie in one of its waits for a socket or a child, with
   *  no root that is known to answer that wait. One of them may be the answer. With the time of the overlap. */
  near: Map<Id, [Id, Us][]>;
  /** An I/O call with no recorded end, whose callback came after idle time of its loop: how much sooner the estimate of its end is
   *  than the time that the replay takes (the end of that idle time). The ledger calls the busy part of that time a queue. */
  slack: Float64Array; slackRoots: Set<Id>;
  /** For each root: the start of the last run on its path that comes from outside the recording (a callback of a socket or timer
   *  that no request owns), other than its first. That run keeps its time, so a change on the path before it cannot move the end. */
  fixedAt: Map<Id, Us>;
  /** Work of a root that was not done when the root ended: the node and its run. If a change lets it end first, the flow may change. */
  losers: Map<Id, [Id, Id][]>;
  /** For each root: the races that the recording shows, as [run of a loser, run of the winner]. Reactions made side by side in one
   *  run, where one settled a promise of that run, and another ran after that and did nothing (it made no node and settled no other
   *  promise): only the loser of a race (or of `any`) looks so. With `all`, the last one settles the promise. The next step of an
   *  async function makes a node or settles its function's promise. If a loser now runs before the winner, the code takes the other
   *  branch. */
  races: Map<Id, [number, Id, Us][]>; /** Each group of reactions made side by side that did nothing: their runs, by start. */ side: Map<number, Int32Array>;
};
type Mods = { /** Runs whose tail goes with them. */ nt?: Uint8Array; f: Float64Array | null; wf: Float64Array | null; /** The share of each run that does not hold its thread. */ aw: Float64Array | null; cap: number[]; hf: number[]; /** Inferred locks and pools that no run waits for: 'all', or these. */ free?: 'all' | Set<Id> };
type Sim = { start: Float64Array; end: Float64Array; rc: Float64Array; G: Float64Array; reqT: Float64Array; relT: Float64Array; el: Float64Array; softBy: Map<Id, Id>; /** Holds that took a resource with no room, because no node waits for them. */ over: Set<Id> };

function csr(n: number, key: Int32Array | number[]): [Int32Array, Int32Array] {
  const at = new Int32Array(n + 1);
  for (let i = 0; i < key.length; i++) if (key[i] >= 0) at[key[i] + 1]++;
  for (let i = 0; i < n; i++) at[i + 1] += at[i];
  const out = new Int32Array(at[n]), fill = at.slice(0, n);
  for (let i = 0; i < key.length; i++) if (key[i] >= 0) out[fill[key[i]]++] = i;
  return [at, out];
}

function plan(g: Graph, ledgerOf: (r: Id) => Ledger): Plan {
  const { nodes, runs, roots } = g.rec, M = runs.length, H = g.holds.length;
  const P: Plan = {
    g, dur: new Float64Array(M), tail: new Float64Array(M), dK: new Float64Array(M), dS: new Float64Array(M), micro: new Uint8Array(M), hi: new Float64Array(M), pred: new Int32Array(M).fill(-1), off: new Float64Array(M), wait: new Float64Array(M),
    pred2: new Int32Array(M).fill(-1), off2: new Float64Array(M), dep2At: new Int32Array(0), dep2: new Int32Array(0), cross: [], stock: new Set(), hand: new Int32Array(M).fill(-1),
    runHold: new Int32Array(M).fill(-1), depAt: new Int32Array(0), dep: new Int32Array(0), softAt: new Int32Array(0), soft: new Int32Array(0), softCount: new Int32Array(M),
    hReq: new Int32Array(H).fill(-1), hReqOff: new Float64Array(H), hLag: new Float64Array(H), hRel: new Int32Array(H).fill(-1), hRelOff: new Float64Array(H), hDur: new Float64Array(H).fill(NaN),
    hRun: new Int32Array(H).fill(-1), hSvc: new Float64Array(H), hWake: new Float64Array(H), hSkip: new Uint8Array(H), reqIn: new Map(), relIn: new Map(),
    r0: new Int32Array(roots.length).fill(-1), r0Off: new Float64Array(roots.length), r0Lead: new Float64Array(roots.length).fill(NaN), r1: new Int32Array(roots.length).fill(-1), r1Off: new Float64Array(roots.length), r1Tail: new Float64Array(roots.length), losers: new Map(), races: new Map(), side: new Map(), answered: new Map(), inside: new Map(), near: new Map(), slack: new Float64Array(M), slackRoots: new Set(), fixedAt: new Map(),
  };
  // When the stretch of work with no idle gap that holds each run began. A run was not ready before that: an idle thread would have run it.
  const busyFrom = new Float64Array(M), idleSum = new Float64Array(M); // idleSum: the idle time of the thread before each run
  for (let r = 0; r < M; r++) {
    const p = r > 0 && runs[r - 1].thread === runs[r].thread ? runs[r - 1] : undefined;
    // A GC pause between two runs is not idle time.
    const gap = !p ? 0 : runs[r].t0 - p.t1 < 50 ? runs[r].t0 - p.t1 : pieces(g, p.thread, p.t1, runs[r].t0).reduce((a, x) => a + (x.kind ? 0 : x.t1 - x.t0), 0);
    busyFrom[r] = p && gap < 50 ? busyFrom[r - 1] : runs[r].t0;
    idleSum[r] = p ? idleSum[r - 1] + gap : 0;
  }
  // A call that a recorded root of another process answered. The run that took the answer follows the end of that root, and that
  // root's first code follows the call. So a change in one process moves the other, also over a socket that many requests share.
  const calls: { kid: Id; run: Id; callRun: Id; at: Us; root: Id }[] = [], ansAt = new Map<Id, Us>(), arrAt = new Map<Id, Us>();
  for (const i of g.kids.keys()) {
    if (roots[i].t1 < 0) continue;
    const segs = ledgerOf(i).segs;
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k], K = s.inside === undefined ? undefined : roots[s.inside];
      if (!K || K.t1 < 0) continue;
      { const l = P.inside.get(i) ?? P.inside.set(i, []).get(i)!, x = l.find(y => y[0] === s.inside); if (x) x[1] += s.t1 - s.t0; else l.push([s.inside!, s.t1 - s.t0]); }
      let e = k + 1;
      while (e < segs.length && segs[e].node === s.node && !(segs[e].cause === 'run' && !segs[e].via)) e++;
      const run = e < segs.length && segs[e].node === s.node ? runHolding(g, s.node, segs[e].t1) : -1, callRun = runOfRoot(g, i, s.t0);
      if (run < 0 || callRun < 0 || ansAt.has(run)) continue;
      calls.push({ kid: s.inside!, run, callRun, at: s.t0, root: i }); ansAt.set(run, Math.min(K.t1, runs[run].t0));
      // The call was at the server when it was sent. The run that first saw it there was ready then, if the loop's turns allow.
      const kf = K.first, kr = kf >= 0 ? firstRun(g, kf) : -1, cr = kf >= 0 ? runHolding(g, nodes[kf].creator, nodes[kf].init) : -1, seen = cr >= 0 && kr >= 0 && runs[cr].thread === runs[kr].thread ? cr : kr;
      if (seen >= 0 && runs[seen].t0 >= s.t0 && !ansAt.has(seen) && !arrAt.has(seen) && runs[seen].thread !== runs[callRun].thread) arrAt.set(seen, s.t0);
      const l = P.answered.get(s.node); if (l) l.push(s.inside!); else P.answered.set(s.node, [s.inside!]);
    }
  }
  // When each run was ready, as far as the recording says, and if it then sat in the queue of a busy thread.
  const known = new Float64Array(M), waited = new Uint8Array(M);
  for (let r = 0; r < M; r++) {
    const run = runs[r], n = run.node;
    // A timer that repeats is due one delay after its last callback began. That callback may still run then.
    const rep = nodes[n].kind === 'timer' && nodes[n].delay >= 0 && nodes[n].root >= 0 && g.nr[g.nrAt[n]] !== r ? runBefore(g, n, run.t0) : -1;
    known[r] = rep >= 0 ? Math.min(run.t0, runs[rep].t0 + nodes[n].delay) : arrAt.size && arrAt.has(r) ? arrAt.get(r)! : ansAt.size && ansAt.has(r) ? Math.min(Math.max(ansAt.get(r)!, ready(g, n, r)[0]), run.t0) : ready(g, n, r)[1];
    // A loop does not leave a ready callback while it sits idle. So a run that came after idle time was not ready before that time.
    // But a loop that was busy for 98% of the time since the run was ready (short pauses between callbacks) had the run in its queue.
    let lo = g.trAt[run.thread], up = r;
    while (lo < up) { const k = (lo + up) >> 1; if (runs[k].t1 <= known[r]) lo = k + 1; else up = k; }
    const idle = idleSum[r] - idleSum[lo] + Math.max(0, Math.min(runs[lo].t0, run.t0) - Math.max(known[r], lo > g.trAt[run.thread] ? runs[lo - 1].t1 : -Infinity));
    // When the time that it was ready is exact (a timer that was due, a promise that was settled), a loop that was busy for 98% of
    // the time since had it in the queue, however long that was: the short pauses are work of the loop that is not recorded.
    const exact = !(nodes[n].kind === 'io' && g.ioHow[n] > 0) && !arrAt.has(r) && !ansAt.has(r);
    waited[r] = +(known[r] >= run.t0 || inQueue(idle, run.t0 - known[r]) || (exact && idle <= 0.02 * (run.t0 - known[r])));
  }
  // A gap between two runs is idle time only if no later run of the thread was ready before the gap ended. Else the thread did work
  // that is not recorded, and the gap goes with the run before it. After idle time, a run that did not wait in the queue was ready
  // when the thread woke up at the earliest: as late as the recorded order allows.
  for (let th = 0; th < g.trAt.length - 1; th++) {
    const a = g.trAt[th], b = g.trAt[th + 1], first = new Float64Array(b - a + 1).fill(Infinity);
    const any = new Float64Array(b - a + 1).fill(Infinity);
    for (let r = b - 1; r >= a; r--) { first[r - a] = Math.min(first[r - a + 1], waited[r] ? known[r] : Infinity); any[r - a] = Math.min(any[r - a + 1], known[r]); }
    let woke = a < b ? runs[a].t0 : 0;
    for (let r = a; r < b; r++) {
      // A gap under 50 us before a callback that may have been ready is the loop's own cost: the loop did not sleep and wake in it.
      if (r > a) { if (first[r - a] < runs[r].t0 || (runs[r].t0 - runs[r - 1].t1 < DUST && any[r - a] < runs[r].t0)) P.tail[r - 1] = runs[r].t0 - runs[r - 1].t1; else woke = runs[r].t0; }
      P.hi[r] = waited[r] ? known[r] : Math.max(known[r], woke);
    }
  }
  for (let n = 0; n < nodes.length; n++) {
    const nd = nodes[n], h = g.nodeHold[n];
    for (let j = g.nrAt[n]; j < g.nrAt[n + 1]; j++) {
      const r = g.nr[j], run = runs[r], hi = P.hi[r], late = hi - known[r];
      P.dur[r] = run.t1 - run.t0;
      P.off[r] = hi;
      // A later run of a node, and a run with no cause, come from outside: they keep their time.
      // But a later callback of one I/O call or timer (more data, the close of a pipe) is part of that call: it moves with the call.
      const later = j > g.nrAt[n];
      // The first code of a request or a program that runs again (a thread switch or a blocking call cut it): it goes on where the
      // run before it stopped, after a pause that keeps its length.
      if (nd.kind === 'entry' && later && nd.root >= 0 && roots[nd.root].first === n && runs[g.nr[j - 1]].thread === run.thread && runs[g.nr[j - 1]].t1 <= run.t0) { const q = g.nr[j - 1]; P.pred[r] = q; P.off[r] = runs[q].t1 - runs[q].t0; P.wait[r] = Math.max(0, hi - runs[q].t1); continue; }
      if (nd.kind === 'entry' || (later && (nd.root < 0 || (nd.kind !== 'io' && nd.kind !== 'timer')))) continue;
      // The next tick of a timer that repeats follows the start of the tick before it.
      if (later && nd.kind === 'timer' && nd.delay >= 0) { const q = g.nr[j - 1]; P.pred[r] = q; P.off[r] = 0; P.wait[r] = Math.max(0, hi - runs[q].t0); continue; }
      if (!later && h >= 0 && g.holds[h].grant >= 0) { P.runHold[r] = h; P.hRun[h] = r; P.hSvc[h] = Math.max(0, hi - g.holds[h].grant); continue; }
      // The code that made the node. When no run holds that moment, but the last run of the maker ended just before it with no other
      // run between (the thread went on with code that is not recorded), the node follows the end of that run.
      let c = runHolding(g, nd.creator, nd.init), cAt = nd.init;
      if (c < 0 && !later && nd.creator >= 0) { const b = runBefore(g, nd.creator, nd.init); if (b >= 0 && b !== r && runs[b].thread === run.thread && runs[b].t1 <= nd.init && (b + 1 >= M || runs[b + 1].thread !== run.thread || runs[b + 1].t0 >= nd.init)) { c = b; cAt = runs[b].t1; } }
      const p = nd.kind === 'reaction' && nd.trigger >= 0 ? nodes[nd.trigger] : undefined;
      const q = p && p.settled >= 0 && p.settled <= run.t0 ? runHolding(g, p.settler, p.settled) : -1;
      if (q >= 0 && q !== r) {
        P.pred[r] = q; P.off[r] = p!.settled - runs[q].t0; if (late > 0) P.wait[r] = hi - p!.settled;
        if (c >= 0 && c !== r) { P.pred2[r] = c; P.off2[r] = cAt - runs[c].t0; }
        if (p!.settled > nd.init && nd.root >= 0 && nodes[p!.settler].root >= 0 && nodes[p!.settler].root !== nd.root && p!.type !== 'message') { P.cross.push(r); if (c >= 0 && c !== r) P.hand[r] = g.handover.get(nd.trigger) ?? -1; }
      } else if (c >= 0 && c !== r) { P.pred[r] = c; P.off[r] = cAt - runs[c].t0; P.wait[r] = Math.max(0, hi - cAt); }
    }
  }
  roots.forEach((R, i) => {
    P.r0[i] = runHolding(g, R.first, R.t0);
    if (P.r0[i] >= 0) P.r0Off[i] = R.t0 - runs[P.r0[i]].t0;
    else if (R.first >= 0 && firstRun(g, R.first) >= 0) { const r = P.r0[i] = firstRun(g, R.first); P.r0Lead[i] = Math.max(0, P.hi[r] - R.t0); } // a click, or a job: it began before its code could run
    if (R.t1 < 0 || R.last < 0) return;
    P.r1[i] = runHolding(g, R.last, R.t1);
    if (P.r1[i] >= 0) P.r1Off[i] = R.t1 - runs[P.r1[i]].t0;
    else if ((P.r1[i] = runBefore(g, R.last, R.t1)) >= 0) { const x = runs[P.r1[i]]; P.r1Off[i] = x.t1 - x.t0; P.r1Tail[i] = R.t1 - x.t1; } // a command: the process ended after its last code
  });
  const outside = (r: Id) => P.pred[r] < 0 && P.runHold[r] < 0;
  for (const c of calls) {
    const K = roots[c.kid];
    // The answer: after the end of the root that made it, then the way back. A root that ended after its answer was read (it had more
    // to do, or it closed later): the answer came from its last run before that.
    // A run that already follows a run of its own process (a new socket follows the code that opened it) waited for the answer all
    // the same. It keeps the old link as its second one, if that place is free: the answer does not come before the call.
    const link = (run: Id) => {
      const T = runs[run].t0;
      let e = P.r1[c.kid], eOff = P.r1Off[c.kid], eTail = P.r1Tail[c.kid], sentAt = K.t1;
      if (K.t1 > T) {
        e = -1;
        for (let i = g.rnAt[c.kid]; i < g.rnAt[c.kid + 1]; i++) for (let j = g.nrAt[g.rn[i]]; j < g.nrAt[g.rn[i] + 1]; j++) { const r = g.nr[j]; if (runs[r].t0 <= T && (e < 0 || runs[r].t0 > runs[e].t0)) e = r; }
        if (e >= 0) { eOff = Math.min(runs[e].t1, T) - runs[e].t0; eTail = 0; sentAt = runs[e].t0 + eOff; }
      }
      if (e < 0 || P.runHold[run] >= 0 || runs[e].t0 >= T) return;
      const old = P.pred[run];
      if (old >= 0 && P.pred2[run] < 0 && old !== e) { P.pred2[run] = old; P.off2[run] = P.off[run]; }
      P.pred[run] = e; P.off[run] = eOff; P.wait[run] = Math.max(0, P.hi[run] - sentAt) + eTail;
    };
    link(c.run);
    // An answer that came in parts (the head, then the body; a stream): each later run of the same socket in this request, from
    // outside, took a part that the answering root had sent by then.
    const n = runs[c.run].node;
    for (let j = g.nrAt[n]; j < g.nrAt[n + 1]; j++) { const r = g.nr[j]; if (runs[r].t0 > runs[c.run].t0 && runs[r].t0 <= roots[c.root].t1 && !ansAt.has(r) && outside(r)) link(r); }
    // The call: the first run of the answering root, or the run from outside that led to it (data came in on its socket).
    let a = K.first >= 0 ? firstRun(g, K.first) : -1;
    for (let k = 0; a >= 0 && k < 4 && !outside(a); k++) a = P.pred[a];
    if (a >= 0 && outside(a) && a !== c.run && runs[a].t0 >= c.at && runs[a].thread !== runs[c.callRun].thread) { P.pred[a] = c.callRun; P.off[a] = c.at - runs[c.callRun].t0; P.wait[a] = Math.max(0, P.hi[a] - c.at); }
  }
  // A root that another root began (a child process, a worker), with no call that the ledger links: its first code follows the last
  // code of that root before it, after a delay that keeps its length. So faster code in the parent starts the child sooner.
  roots.forEach((K, k) => {
    const p = K.parent ?? -1, a = K.first >= 0 ? firstRun(g, K.first) : -1;
    if (p < 0 || a < 0 || !outside(a)) return;
    let b = -1;
    for (let i = g.rnAt[p]; i < g.rnAt[p + 1]; i++) for (let j = g.nrAt[g.rn[i]]; j < g.nrAt[g.rn[i] + 1]; j++) { const r = g.nr[j]; if (runs[r].t0 <= runs[a].t0 && r !== a && (b < 0 || runs[r].t0 > runs[b].t0)) b = r; }
    if (b < 0 || runs[b].thread === runs[a].thread) return;
    P.pred[a] = b; P.off[a] = Math.min(runs[b].t1, runs[a].t0) - runs[b].t0; P.wait[a] = Math.max(0, P.hi[a] - runs[b].t0 - P.off[a]);
  });
  // A callback of I/O with no recorded end, or of an answer from a recorded process, that came after idle time of its loop: the
  // replay takes it as ready when that idle time ended. The estimate of its end is sooner, and the ledger goes by the estimate.
  for (let r = 0; r < M; r++) {
    const nd = nodes[runs[r].node];
    if (nd.kind !== 'io' || waited[r] || P.pred[r] < 0 || P.runHold[r] >= 0 || (nd.io?.done != null && nd.io.done >= 0 && !ansAt.has(r)) || (g.nr[g.nrAt[runs[r].node]] !== r && !ansAt.has(r))) continue;
    const sl = Math.min(P.hi[r] - known[r], P.wait[r]);
    if (sl >= 100) P.slack[r] = sl;
  }
  // The keys. A tick or a reaction that a run of its thread let go at once is a microtask: it sorts with that run.
  const K0 = new Float64Array(M), nat = new Float64Array(M);
  for (let r = 0; r < M; r++) {
    const q = P.pred[r], c = P.pred2[r], kind = nodes[runs[r].node].kind;
    const rel = q < 0 ? -1 : c >= 0 && runs[c].t0 + P.off2[r] > runs[q].t0 + P.off[r] + P.wait[r] ? c : q;
    P.micro[r] = +((kind === 'tick' || kind === 'reaction') && rel >= 0 && rel < r && runs[rel].thread === runs[r].thread && P.runHold[r] < 0 && (rel === c || P.wait[r] === 0));
    // A run that a grant let go at once, where a run of the same thread gave the resource up: it goes on as a microtask of that run.
    const h = P.runHold[r], G = h >= 0 ? g.holds[h].grant : -1;
    let giver = -1;
    if (h >= 0 && P.hSvc[h] === 0 && (kind === 'tick' || kind === 'reaction')) { const i = runAfter(g, runs[r].thread, G - 1); if (i < r && i >= g.trAt[runs[r].thread] && runs[i].t0 <= G) giver = i; }
    if (giver >= 0) P.micro[r] = 1;
    nat[r] = giver >= 0 ? nat[giver] : P.micro[r] ? nat[rel] : P.hi[r];
  }
  // A run that the thread took before runs that were ready sooner had the right of way (a microtask, a phase of the loop). Its key is
  // moved down to theirs. No key is moved up: a run that was ready keeps its place among the others that were ready.
  for (let r = M - 1; r >= 0; r--) { const k = r + 1 < M && runs[r + 1].thread === runs[r].thread ? Math.min(nat[r], K0[r + 1]) : nat[r]; K0[r] = k; P.dK[r] = k - nat[r]; }
  for (let r = M - 1, sec = 0; r >= 0; r--) { sec = r + 1 < M && runs[r + 1].thread === runs[r].thread && K0[r + 1] === K0[r] ? Math.min(P.hi[r], sec) : P.hi[r]; P.dS[r] = sec - P.hi[r]; }
  [P.depAt, P.dep] = csr(M, P.pred); [P.dep2At, P.dep2] = csr(M, P.pred2);
  // Work for a thread of a pool starts when that thread takes it. With a place free, that is still not at once: the thread must wake
  // up, or be made first (5 ms on a busy machine). The replay keeps that time: from when a place was free to the grant.
  {
    const ev: [Us, number, Id][] = [];
    g.holds.forEach((hd, h) => { if (g.resources[hd.resource].kind !== 'threads' || hd.grant < 0 || P.hRun[h] < 0) return; ev.push([hd.grant, 1, h]); if (hd.release >= 0) ev.push([hd.release, 0, h]); });
    ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const used = new Map<Id, number>(), full = new Map<Id, Us>();
    for (const [t, grant, h] of ev) {
      const hd = g.holds[h], res = hd.resource, n = used.get(res) ?? 0;
      if (!grant) { if (n >= g.resources[res].capacity) full.set(res, t); used.set(res, n - 1); continue; }
      P.hWake[h] = Math.max(0, t - Math.max(hd.request, full.get(res) ?? -Infinity));
      used.set(res, n + 1);
    }
  }
  for (const p of g.handover.keys()) { P.stock.add(nodes[p].root); P.stock.add(nodes[nodes[p].settler].root); }
  const into = (m: Map<Id, Id[]>, r: Id, h: Id) => { const l = m.get(r); if (l) l.push(h); else m.set(r, [h]); };
  g.holds.forEach((hd, h) => {
    const w = g.holdNode[h], io = w >= 0 && !!nodes[w].io;
    if (hd.grant < 0) { P.hSkip[h] = 1; return; }
    if (P.hRun[h] < 0) P.hLag[h] = hd.grant - hd.request;
    let q = w >= 0 ? runHolding(g, nodes[w].creator, io ? nodes[w].init : hd.request) : -1, x = w >= 0 && io ? nodes[w].init : hd.request;
    if (q < 0 && w >= 0) { q = runHolding(g, nodes[w].creator, nodes[w].init); x = nodes[w].init; }
    if (q < 0) { q = runOfRoot(g, hd.root, hd.request); x = hd.request; }
    P.hReq[h] = q; P.hReqOff[h] = q >= 0 ? x - runs[q].t0 : hd.request;
    if (q >= 0) into(P.reqIn, q, h);
    if (hd.release < 0) return;
    P.hDur[h] = hd.release - hd.grant;
    const e = io ? -1 : runOfRoot(g, hd.root, hd.release);
    if (e >= 0) { P.hRel[h] = e; P.hRelOff[h] = hd.release - runs[e].t0; into(P.relIn, e, h); }
  });
  const softFrom: number[] = [], softTo: number[] = [];
  {
    const made = (n: Id) => nodes[n].creator * 2 ** 21 + (runHolding(g, nodes[n].creator, nodes[n].init) & (2 ** 21 - 1)), side = new Map<number, Id[]>();
    const isR = (n: Id) => nodes[n].kind === 'reaction' && nodes[n].trigger >= 0 && nodes[n].creator >= 0 && firstRun(g, n) >= 0;
    const busy = new Uint8Array(nodes.length); // the node made a node, or settled a promise that is not its own
    nodes.forEach((nd, n) => { if (nd.creator >= 0) busy[nd.creator] = 1; if (nd.settler >= 0 && nd.settler !== n) busy[nd.settler] = 1; });
    // Only the reactions that did nothing can be losers. A join keeps its group and its time, never each pair: a batch of a
    // thousand promises has a million pairs.
    nodes.forEach((nd, n) => { if (isR(n) && !busy[n]) { const k = made(n), l = side.get(k); if (l) l.push(firstRun(g, n)); else side.set(k, [firstRun(g, n)]); } });
    for (const [k, l] of side) P.side.set(k, Int32Array.from(l.sort((x, y) => runs[x].t0 - runs[y].t0)));
    nodes.forEach((nd, p) => {
      const w = nd.settler;
      if (w < 0 || w === p || nd.settled < 0 || nd.root < 0 || !isR(w) || nodes[w].creator !== nd.creator || made(w) !== made(p)) return;
      const l = P.side.get(made(w));
      if (!l || runs[l[l.length - 1]].t0 <= nd.settled) return;
      const x: [number, Id, Us] = [made(w), firstRun(g, w), nd.settled], q = P.races.get(nd.root);
      if (q) q.push(x); else P.races.set(nd.root, [x]);
    });
  }
  const pidOf = roots.map(R => { const r = R.first >= 0 ? firstRun(g, R.first) : -1; return r >= 0 ? g.rec.threads[runs[r].thread].pid : -1; });
  const loose = roots.map((_, k) => k).filter(k => (roots[k].parent ?? -1) < 0 && roots[k].t1 >= 0 && pidOf[k] >= 0).sort((x, y) => roots[x].t0 - roots[y].t0);
  roots.forEach((R, i) => {
    if (R.t1 < 0 || R.last < 0) return;
    const L = ledgerOf(i), on = new Set(L.path);
    if (loose.length > 1) for (const x of L.segs) {
      if (x.via || x.inside !== undefined || x.t1 - x.t0 < 1000 || (x.cause !== 'net' && x.cause !== 'io' && x.cause !== 'child')) continue;
      let lo = 0, hi = loose.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (roots[loose[m]].t0 < x.t0 - 1000) lo = m + 1; else hi = m; }
      for (; lo < loose.length && roots[loose[lo]].t0 < x.t1; lo++) { const k = loose[lo], K = roots[k]; if (k !== i && pidOf[k] !== pidOf[i] && K.t1 <= x.t1 + 1000) { const l = P.near.get(i); if (l) l.push([k, Math.min(K.t1, x.t1) - Math.max(K.t0, x.t0)]); else P.near.set(i, [[k, Math.min(K.t1, x.t1) - Math.max(K.t0, x.t0)]]); } }
    }
    // The ledger says where the time in a queue is only a bound: a callback after an estimated end, with idle time before it.
    if (L.segs.some(x => x.est && x.known === 'bound' && (x.cause === 'queued' || x.cause === 'self'))) P.slackRoots.add(i);
    let fx = -1;
    for (const x of L.segs) if (!x.via && x.node >= 0) for (const t of [x.t0, x.t1]) { const r = runHolding(g, x.node, t); if (r >= 0 && r !== P.r0[i] && P.pred[r] < 0 && P.runHold[r] < 0 && runs[r].t0 > R.t0 && runs[r].t0 > fx) fx = runs[r].t0; }
    if (fx >= 0) P.fixedAt.set(i, fx);
    // A timer that never ran and was due before the root ended was cancelled: it is no contender.
    for (const o of L.off) if (o.t1 < 0 ? nodes[o.node].kind === 'timer' && nodes[o.node].init + nodes[o.node].delay > L.t1 : o.t1 > L.t1) { const l = P.losers.get(i), x: [Id, Id] = [o.node, firstRun(g, o.node)]; if (l) l.push(x); else P.losers.set(i, [x]); }
    // Each run of the root that is off the path and ended before a join of the path: the join may need it.
    if (L.joins.length) for (let k = g.rnAt[i]; k < g.rnAt[i + 1]; k++) {
      const r = on.has(g.rn[k]) ? -1 : firstRun(g, g.rn[k]);
      // A run that comes from outside keeps its time in every replay. If a join needed it, no change could save a thing.
      if (r < 0 || runs[r].t0 < L.t0 || (P.pred[r] < 0 && P.runHold[r] < 0)) continue;
      let lo = 0, hi = L.joins.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (L.joins[m].t < runs[r].t1) lo = m + 1; else hi = m; }
      const j = L.joins[lo];
      // Only from a run that began before the join's run, so that no need can turn back on itself.
      if (j && (runs[r].t0 < runs[j.run].t0 || (runs[r].t0 === runs[j.run].t0 && r < j.run)) && nodes[runs[j.run].node].root === i && P.runHold[j.run] < 0 && P.pred[j.run] >= 0) { softFrom.push(r); softTo.push(j.run); P.softCount[j.run]++; }
    }
  });
  const [at, idx] = csr(M, softFrom);
  P.softAt = at; P.soft = idx.map(i => softTo[i]);
  return P;
}

/** A min-heap of ints. */
class Heap {
  a: number[] = [];
  less: (x: number, y: number) => boolean;
  constructor(less: (x: number, y: number) => boolean) { this.less = less; }
  push(x: number) { const a = this.a; let i = a.length; a.push(x); while (i > 0) { const p = (i - 1) >> 1; if (!this.less(x, a[p])) break; a[i] = a[p]; i = p; } a[i] = x; }
  pop(): number {
    const a = this.a, top = a[0], x = a.pop()!;
    if (a.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= a.length) break; if (c + 1 < a.length && this.less(a[c + 1], a[c])) c++; if (!this.less(a[c], x)) break; a[i] = a[c]; i = c; } a[i] = x; }
    return top;
  }
}

function simulate(P: Plan, m: Mods, useSoft: boolean): Sim {
  const g = P.g, { runs, roots } = g.rec, M = runs.length, H = g.holds.length, T = g.rec.threads.length;
  const start = new Float64Array(M).fill(NaN), end = new Float64Array(M).fill(NaN), rdy = new Float64Array(M), rc = new Float64Array(M).fill(-Infinity);
  const key = new Float64Array(M).fill(NaN), nat = new Float64Array(M), by = new Int32Array(M).fill(-1);
  const need = new Int32Array(M), softBy = new Map<Id, Id>(), over = new Set<Id>(), st = new Float64Array(useSoft ? M : 0).fill(-Infinity), sb = new Int32Array(useSoft ? M : 0);
  const G = new Float64Array(H).fill(NaN), reqT = new Float64Array(H).fill(NaN), relT = new Float64Array(H).fill(NaN), early = new Uint8Array(H), gone = new Uint8Array(H);
  const et: number[] = [], ek: number[] = [], ei: number[] = [];
  const events = new Heap((a, b) => et[a] < et[b] || (et[a] === et[b] && (ek[a] < ek[b] || (ek[a] === ek[b] && a < b))));
  const push = (t: number, kind: number, id: number) => { et.push(t); ek.push(kind); ei.push(id); events.push(et.length - 1); };
  const queue = Array.from({ length: T }, () => new Heap((a, b) => {
    if (key[a] !== key[b]) return key[a] < key[b];
    const x = rdy[a] + P.dS[a], y = rdy[b] + P.dS[b];
    if (x !== y) return x < y;
    // All equal: first come, first run, if that is also what the recording shows for these two. Else the recorded order.
    return P.came0 && (P.came0[a] < P.came0[b]) === (a < b) ? came[a] < came[b] : a < b;
  }));
  const came = new Int32Array(M);
  let seq = 0;
  const busy = new Float64Array(T).fill(-Infinity), idle = new Uint8Array(T).fill(1);
  const inUse = new Int32Array(g.resources.length), waitq: Id[][] = g.resources.map(() => []), head = new Int32Array(g.resources.length);
  const F = (r: Id) => m.f ? m.f[r] : 1, WF = (r: Id) => m.wf ? m.wf[r] : 1;
  const cond = (r: Id, t: number, causal: boolean, from = -1) => {
    if (causal) { if (t > rc[r] || (t === rc[r] && from === P.pred[r])) { rc[r] = t; by[r] = from; } } else if (t > st[r]) { st[r] = t; sb[r] = from; }
    if (--need[r]) return;
    rdy[r] = rc[r];
    let b = by[r];
    if (useSoft && st[r] > rc[r]) { rdy[r] = st[r]; softBy.set(r, sb[r]); b = sb[r]; } // the join goes on as a microtask of the branch that ended last
    nat[r] = P.micro[r] && b >= 0 && runs[b].thread === runs[r].thread ? nat[b] : rdy[r];
    key[r] = nat[r] + P.dK[r];
    push(rdy[r], 2, r);
  };
  const gaveUp = new Int32Array(H).fill(-1), asked = new Int32Array(H).fill(-1); // the run in which each hold was given up, and asked for
  const grant = (h: Id, now: number, from = -1) => {
    const res = g.holds[h].resource, r = P.hRun[h], k = m.hf[res] * (r >= 0 ? WF(r) : 1);
    if (inUse[res]++ >= m.cap[res]) over.add(h);
    G[h] = now;
    if (r >= 0) cond(r, now + P.hSvc[h] * k + P.hWake[h], true, from);
    if ((P.hRel[h] < 0 || m.hf[res] !== 1) && !Number.isNaN(P.hDur[h])) push(now + P.hDur[h] * k, 0, h);
    else if (early[h]) push(now, 0, h);
  };
  // With a home-made lock or pool set free, the run that waited for it follows only the run that made it.
  const freed = (r: Id) => P.hand[r] >= 0 && (m.free === 'all' || m.free!.has(P.hand[r]));
  for (let r = 0; r < M; r++) { need[r] = 1 + (P.pred2[r] >= 0 ? 1 : 0) + (useSoft ? P.softCount[r] : 0) - (m.free && freed(r) ? 1 : 0); if (P.pred[r] < 0 && P.runHold[r] < 0) cond(r, P.off[r], true, -1); }
  for (let h = 0; h < H; h++) if (!P.hSkip[h] && P.hReq[h] < 0) push(P.hReqOff[h] + P.hLag[h], 1, h);
  while (events.a.length) {
    const e = events.pop(), now = et[e], id = ei[e];
    switch (ek[e]) {
      case 0: { // a hold lets go
        if (Number.isNaN(G[id])) { early[id] = 1; break; }
        if (gone[id]) break;
        const res = g.holds[id].resource, q = waitq[res];
        gone[id] = 1; relT[id] = now; inUse[res]--;
        while (head[res] < q.length && inUse[res] < m.cap[res]) grant(q[head[res]++], now, gaveUp[id]);
        break;
      }
      case 1: { // a request for a hold
        const res = g.holds[id].resource;
        reqT[id] = now - P.hLag[id];
        if (P.hRun[id] < 0 || (inUse[res] < m.cap[res] && head[res] === waitq[res].length)) grant(id, now, asked[id]); else waitq[res].push(id);
        break;
      }
      case 2: { // a run is ready
        const th = runs[id].thread;
        came[id] = seq++;
        queue[th].push(id);
        if (idle[th]) { idle[th] = 0; push(now, 3, th); }
        break;
      }
      default: { // a thread is free
        if (busy[id] > now) break;
        if (!queue[id].a.length) { idle[id] = 1; break; }
        const r = queue[id].pop(), f = F(r), s = now, t1 = s + P.dur[r] * f;
        const free = (m.aw ? s + P.dur[r] * f * (1 - m.aw[r]) : t1) + (m.nt && m.nt[r] ? 0 : P.tail[r]);
        start[r] = s; end[r] = t1; busy[id] = free; push(free, 3, id);
        for (let i = P.depAt[r]; i < P.depAt[r + 1]; i++) { const d = P.dep[i]; if (!m.free || !freed(d)) cond(d, s + P.off[d] * f + P.wait[d] * WF(d), true, r); }
        for (let i = P.dep2At[r]; i < P.dep2At[r + 1]; i++) cond(P.dep2[i], s + P.off2[P.dep2[i]] * f, true, r);
        if (useSoft) for (let i = P.softAt[r]; i < P.softAt[r + 1]; i++) cond(P.soft[i], t1, false, r);
        const rq = P.reqIn.get(r), rl = P.relIn.get(r);
        if (rq) for (const h of rq) if (!P.hSkip[h]) { asked[h] = r; push(s + P.hReqOff[h] * f + P.hLag[h], 1, h); }
        if (rl) for (const h of rl) if (m.hf[g.holds[h].resource] === 1) { gaveUp[h] = r; push(s + P.hRelOff[h] * f, 0, h); }
      }
    }
  }
  const el = new Float64Array(roots.length).fill(NaN);
  for (let i = 0; i < roots.length; i++) if (P.r0[i] >= 0 && P.r1[i] >= 0) el[i] = start[P.r1[i]] + P.r1Off[i] * F(P.r1[i]) + P.r1Tail[i] - (Number.isNaN(P.r0Lead[i]) ? start[P.r0[i]] + P.r0Off[i] * F(P.r0[i]) : rdy[P.r0[i]] - P.r0Lead[i]);
  P.came0 ??= came;
  return { start, end, rc, G, reqT, relT, el, softBy, over };
}

/** The changed timeline in the format of a recording. Turns, samples and spans are left out. */
function toRecording(P: Plan, m: Mods, s: Sim): Recording {
  const g = P.g, rec = g.rec, { runs } = rec, R = Math.round;
  const at = (q: Id, x: Us, keep: Us) => q >= 0 && !Number.isNaN(s.start[q]) ? R(s.start[q] + (x - runs[q].t0) * (m.f ? m.f[q] : 1)) : keep;
  const nodes = rec.nodes.map((nd, n) => {
    // Made just after the last run of its maker, in code that is not recorded: it moves with the end of that run.
    const mk = runHolding(g, nd.creator, nd.init), b = mk < 0 && nd.creator >= 0 ? runBefore(g, nd.creator, nd.init) : -1;
    const out = { ...nd, init: b >= 0 && !Number.isNaN(s.end[b]) && runs[b].t1 <= nd.init && (b + 1 >= runs.length || runs[b + 1].thread !== runs[b].thread || runs[b + 1].t0 >= nd.init) ? R(s.end[b] + nd.init - runs[b].t1) : at(mk, nd.init, nd.init) };
    if (nd.settled >= 0) out.settled = at(runHolding(g, nd.settler, nd.settled), nd.settled, nd.settled);
    const r = firstRun(g, n);
    if (r >= 0 && !Number.isNaN(s.rc[r])) {
      if (nd.kind === 'timer') out.delay = Math.max(0, R(s.rc[r]) - out.init);
      if (nd.io) out.io = { ...nd.io, done: R(s.rc[r]) };
    }
    return out;
  });
  const order = Array.from(runs.keys()).filter(r => !Number.isNaN(s.start[r])).sort((a, b) => runs[a].thread - runs[b].thread || s.start[a] - s.start[b] || a - b);
  const pauses = rec.pauses.flatMap(p => {
    let lo = g.trAt[p.thread], hi = g.trAt[p.thread + 1];
    while (lo < hi) { const k = (lo + hi) >> 1; if (runs[k].t1 <= p.t0) lo = k + 1; else hi = k; }
    // The time that perfly held the thread lies between two runs. Where a run waited for it, it stays behind the run before it.
    if (p.ours) { const r = lo - 1; return r >= g.trAt[p.thread] && P.tail[r] >= p.t1 - p.t0 && !Number.isNaN(s.end[r]) ? [{ ...p, t0: R(s.end[r] + p.t0 - runs[r].t1), t1: R(s.end[r] + p.t1 - runs[r].t1) }] : []; }
    return lo < g.trAt[p.thread + 1] && runs[lo].t0 <= p.t0 && !Number.isNaN(s.start[lo]) ? [{ ...p, t0: at(lo, p.t0, 0), t1: at(lo, Math.min(p.t1, runs[lo].t1), 0) }] : [];
  });
  const t = (x: number, keep: Us) => Number.isNaN(x) ? keep : R(x);
  return {
    ...rec, nodes, pauses, samples: [], spans: [],
    // No change of the program makes the recorder faster: its work in each run stays as long as it was, at the end of the run.
    recorder: rec.recorder.length ? order.flatMap(r => { const us = Math.min(recorderIn(rec, runs[r].thread, runs[r].t0, runs[r].t1), R(s.end[r]) - R(s.start[r])); return us > 0 && !(m.aw && m.aw[r] > 0) ? [{ thread: runs[r].thread, t: R(s.end[r]), us }] : []; }) : [],
    meta: { ...rec.meta, end: R(s.end.reduce((a, b) => b > a ? b : a, 0)) },
    // A run that was moved off its thread holds the thread for the part that stays. `off` is when its code ends.
    runs: order.map(r => m.aw && m.aw[r] > 0 ? { node: runs[r].node, thread: runs[r].thread, t0: R(s.start[r]), t1: R(s.start[r] + (s.end[r] - s.start[r]) * (1 - m.aw[r])), turn: -1, off: R(s.end[r]) }
      : { node: runs[r].node, thread: runs[r].thread, t0: R(s.start[r]), t1: R(s.end[r]), turn: -1 }),
    roots: rec.roots.map((x, i) => ({ ...x, t0: at(P.r0[i], x.t0, x.t0), t1: x.t1 < 0 || Number.isNaN(s.el[i]) ? -1 : at(P.r1[i], x.t1, x.t1) })),
    resources: rec.resources.map((x, i) => ({ ...x, capacity: m.cap[i] })),
    holds: rec.holds.map((h, i) => P.hSkip[i] ? h : { ...h, request: t(s.reqT[i], h.request), grant: t(s.G[i], -1), release: t(s.relT[i], -1) }),
  };
}

const EPS = 1e-6;

/** Makes `replay(changes)` for one recording. The plan and the unchanged replay are made once, at the first call. */
export function replayer(rec: Recording, ledgerOf: (r: Id) => Ledger = r => ledger(rec, r)): { replay(changes: Change[]): Replay; /** How far the unchanged replay of a root is from its recorded time: in microseconds (more than 0: the replay is longer), and as a share of that time. NaN: no replay. */ gate(root: Id): { off: Us; share: number }; base(root: Id): number; starts(): Float64Array } {
  const g = graph(rec), { nodes, runs, roots } = rec;
  let P: Plan | undefined, base: Sim | undefined;
  const none = (): Mods => ({ f: null, wf: null, aw: null, cap: g.resources.map(r => r.capacity), hf: g.resources.map(() => 1) });
  let baseSoon: Sim | undefined;
  const init = () => { P ??= plan(g, ledgerOf); base ??= simulate(P, none(), true); return P; };
  const gate = (i: Id) => { init(); const was = roots[i].t1 - roots[i].t0, off = roots[i].t1 < 0 || Number.isNaN(base!.el[i]) ? NaN : base!.el[i] - was; return { off, share: Math.abs(off) / was }; };
  let shares: Map<Id, Float64Array> | undefined;
  /** For each run, the share of its time that samples put in function fn. */
  const share = (fn: Id): Float64Array => {
    shares ??= new Map();
    let out = shares.get(fn);
    if (out) return out;
    out = new Float64Array(runs.length);
    const has = rec.stacks.map((s, i) => s.some(f => g.fn[f] === g.fn[fn]) && !offCpu(rec, i));
    // A collection has no caller in its stack. The code of the run made the garbage, so each function gets its part of it.
    const isGc = rec.stacks.map(s => s.length > 0 && /garbage collect/i.test(rec.frames[s[s.length - 1]].name) && !s.some(f => rec.frames[f].kind === 'own')), gc = new Float64Array(runs.length);
    let r = 0;
    for (const s of rec.samples) {
      if (!has[s.stack] && !isGc[s.stack]) continue;
      const to = has[s.stack] ? out : gc;
      // A sample stands for the time since the sample before it. Every run in that time gets its part.
      const a = s.t - s.us, end = g.trAt[s.thread + 1];
      if (r >= end || r < g.trAt[s.thread] || runs[r].t0 >= a) { let lo = g.trAt[s.thread], hi = end; while (lo < hi) { const k = (lo + hi) >> 1; if (runs[k].t1 <= a) lo = k + 1; else hi = k; } r = lo; }
      while (r < end && runs[r].t1 <= a) r++;
      for (let k = r; k < end && runs[k].t0 < s.t; k++) to[k] += Math.min(runs[k].t1, s.t) - Math.max(runs[k].t0, a);
    }
    for (let i = 0; i < out.length; i++) { const d = runs[i].t1 - runs[i].t0, rest = d - gc[i]; out[i] = d > 0 ? Math.min(1, (out[i] + (rest > 0 ? gc[i] * Math.min(1, out[i] / rest) : 0)) / d) : 0; }
    shares.set(fn, out);
    return out;
  };

  function replay(changes: Change[]): Replay {
    const P = init(), m = none(), M = runs.length;
    let invalid: string | undefined, inferred = false, capacity = false;
    const pooled = new Set<Id>(), gone = new Set<Id>();
    let roomy: Set<Id> | undefined, freeAll: Sim | undefined;
    const f = () => m.f ??= new Float64Array(M).fill(1), wf = () => m.wf ??= new Float64Array(M).fill(1);
    // The recorder's own work in a run is not the program's code, so it does not get faster.
    const quick = (r: Id, inv: number) => { const { thread, t0, t1 } = runs[r], own = rec.recorder.length && t1 > t0 ? 1 - recorderIn(rec, thread, t0, t1) / (t1 - t0) : 1; f()[r] *= 1 - own + own * inv; };
    const runsOf = (n: Id, each: (r: Id) => void) => { for (let j = g.nrAt[n]; j < g.nrAt[n + 1]; j++) each(g.nr[j]); };
    /** How much of each run is inside these timed calls: the call's part of the run that made it, and the steps that the call made, each with the end of its call. */
    const inCalls = (calls: Set<Id>) => {
      const us = new Float64Array(M), steps: [Id, Us][] = [];
      for (const s of calls) { const c = g.timed.get(s); if (c && c.run >= 0) us[c.run] += c.own; }
      for (let n = 0; n < nodes.length; n++) { const s = g.callOf[n]; if (s >= 0 && calls.has(s)) { const e = rec.spans[s].t1; runsOf(n, r => { if (runs[r].t0 < e) { us[r] += Math.min(runs[r].t1, e) - runs[r].t0; steps.push([r, e]); } }); } }
      return { us, steps };
    };
    // No change takes time away from a request: each makes something faster, or gives room.
    const faster = changes.every(c => 'capacity' in c ? c.n >= (g.resources[c.capacity]?.capacity ?? Infinity) : 'speed' in c ? c.k >= 1 : true);
    for (const c of changes) {
      if ('capacity' in c) { if (!g.resources[c.capacity] || !(c.n >= 1)) invalid = 'There is no such resource or size.'; else if (g.resources[c.capacity].site < 0) { m.cap[c.capacity] = c.n; capacity = true; }
        // A home-made lock or pool has no holds to replay. With more room, the time lies between no change and no wait for it at all.
        else if (c.n > g.resources[c.capacity].capacity) (roomy ??= new Set()).add(c.capacity);
        else invalid = 'A lock or pool that is only inferred can only get more room.';
        continue;
      }
      if ('parallel' in c) {
        const list = [...c.parallel].sort((a, b) => nodes[a].init - nodes[b].init), first = list.map(n => nodes[n] ? firstRun(g, n) : -1);
        if (list.length < 2 || list.some((n, i) => first[i] < 0 || (nodes[n].kind !== 'timer' && nodes[n].kind !== 'io') || nodes[n].root !== nodes[list[0]].root || P.pred[first[i]] < 0 || (i > 0 && ready(g, list[i - 1], first[i - 1])[1] > nodes[n].init))) { invalid = 'These are not timers or I/O of one root that ran one after the other.'; continue; }
        let max = 0;
        for (const r of first) { const w = P.wait[r]; if (w > 0) wf()[r] *= (Math.max(max, w) - max) / w; max = Math.max(max, w); }
        inferred = true;
        const root = nodes[list[0]].root, a = nodes[list[0]].init, b = runs[first[first.length - 1]].t0;
        if (root >= 0 && roots[root].t1 >= 0 && ledgerOf(root).segs.some(s => (s.cause === 'lock' || s.cause === 'pool') && s.t1 > a && s.t0 < b)) pooled.add(root);
        continue;
      }
      if ('gone' in c) { for (const s of c.gone) if (g.timed.has(s)) gone.add(s); else invalid = 'There is no such call.'; inferred = true; continue; }
      if ('away' in c) {
        const { root, code, fn } = c.away, aw = m.aw ??= new Float64Array(M);
        if (root != null) { if (!roots[root]) invalid = 'There is no such root.'; else for (let i = g.rnAt[root]; i < g.rnAt[root + 1]; i++) runsOf(g.rn[i], r => aw[r] = 1); }
        else if (code != null) { if (!nodes[code]) invalid = 'There is no such node.'; else runsOf(code, r => aw[r] = 1); }
        else if (fn != null) { if (!rec.samples.length || !rec.frames[fn]) invalid = 'There are no samples of this function.'; else { const sh = share(fn); for (let r = 0; r < M; r++) if (sh[r] > aw[r]) aw[r] = sh[r]; } }
        else invalid = 'Name a root, a node or a function.';
        inferred = true;
        continue;
      }
      const { node, code, fn, root, resource, but } = c.speed, inv = 1 / c.k, kept = but?.length ? inCalls(new Set(but)) : undefined;
      /** The part of a run that is not a step of a call in `but`. */
      const own = (r: Id) => kept ? Math.max(0, 1 - kept.us[r] / Math.max(1, runs[r].t1 - runs[r].t0)) : 1;
      if (!(c.k > 0)) invalid = 'The speed factor must be above 0.';
      else if (node != null) { if (!nodes[node] || firstRun(g, node) < 0) invalid = 'This node never ran.'; else if (nodes[node].kind === 'timer' || nodes[node].kind === 'io') {
        runsOf(node, r => wf()[r] *= inv);
        // A recorded root answered the call: all that it did is as much faster. A socket that many requests share: each call on it.
        for (const k of new Set(P.answered.get(node) ?? [])) for (let i = g.rnAt[k]; i < g.rnAt[k + 1]; i++) runsOf(g.rn[i], r => { quick(r, inv); wf()[r] *= inv; });
      } else runsOf(node, r => quick(r, inv)); }
      else if (code != null) { if (!nodes[code]) invalid = 'There is no such node.'; else runsOf(code, r => quick(r, inv)); }
      else if (root != null) { if (!roots[root]) invalid = 'There is no such root.'; else for (let i = g.rnAt[root]; i < g.rnAt[root + 1]; i++) runsOf(g.rn[i], r => { const o = own(r); if (o > 0) quick(r, 1 - o + o * inv); }); }
      else if (fn != null) { if (!rec.samples.length || !rec.frames[fn]) invalid = 'There are no samples of this function.'; else { const sh = share(fn), a = f(); for (let r = 0; r < M; r++) if (sh[r]) { const x = sh[r] * own(r); a[r] *= 1 - x + x * inv; } inferred = true; } }
      else if (resource != null) { if (!g.resources[resource]) invalid = 'There is no such resource.'; else m.hf[resource] *= inv; }
    }
    // Calls that are gone. In `m`: the waits inside them take no time. In `all`: so do the runs that they caused, and their part of
    // the run that made each.
    let all: Mods | undefined;
    if (gone.size && !invalid) {
      const { us: less, steps } = inCalls(gone), nt = new Uint8Array(M), w = wf();
      for (const [r, e] of steps) { w[r] = 0; if (runs[r].t1 <= e) nt[r] = 1; }
      const f2 = m.f ? m.f.slice() : new Float64Array(M).fill(1);
      for (let r = 0; r < M; r++) if (less[r] > 0) f2[r] *= Math.max(0, 1 - less[r] / (runs[r].t1 - runs[r].t0));
      all = { ...m, f: f2, nt };
    }
    const A = invalid ? base! : simulate(P, m, true), B = invalid || (!A.softBy.size && !roomy) ? A : simulate(P, { ...m, free: roomy }, false);
    // For a root that uses a home-made lock or pool: the same with no wait for any of them. It may now take one with no wait.
    const free = () => freeAll ??= simulate(P, { ...m, free: 'all' }, false);
    // The same with each estimated I/O end taken as true: that callback was ready then, and waited in the queue of its loop.
    const early = (x: Mods): Mods => { const wf = x.wf ? x.wf.slice() : new Float64Array(M).fill(1); for (let r = 0; r < M; r++) if (P.slack[r] > 0) wf[r] *= (P.wait[r] - P.slack[r]) / P.wait[r]; return { ...x, wf }; };
    let soonA: Sim | undefined, allSim: Sim | undefined;
    // When the first loser of a join starts now: the least start among the reactions of its group that ran after the join.
    const sufMin = new Map<number, Float64Array>();
    const firstLoser = (key: number, at: Us): number => {
      const l = P.side.get(key)!;
      let m = sufMin.get(key);
      if (!m) { m = new Float64Array(l.length + 1).fill(Infinity); for (let j = l.length - 1; j >= 0; j--) m[j] = Math.min(m[j + 1], Number.isNaN(A.start[l[j]]) ? Infinity : A.start[l[j]]); sufMin.set(key, m); }
      let lo = 0, hi = l.length;
      while (lo < hi) { const k = (lo + hi) >> 1; if (runs[l[k]].t0 <= at) lo = k + 1; else hi = k; }
      return m[lo];
    };
    const soon = () => { baseSoon ??= simulate(P, early(none()), true); soonA ??= simulate(P, early(m), true); return [baseSoon, soonA]; };
    const asks = new Map<Id, Id[]>();
    if (!invalid) for (const r of P.cross) if (P.hand[r] >= 0) { const i = nodes[runs[r].node].root, l = asks.get(i); if (l) l.push(r); else asks.set(i, [r]); }
    const moved = (i: Id) => (asks.get(i) ?? []).some(r => { const c = P.pred2[r]; return Math.abs(A.start[c] + P.off2[r] * F(c) - base!.start[c] - P.off2[r]) > 1; });
    const F = (r: Id) => m.f ? m.f[r] : 1;
    const overflow = [...A.over].some(h => !base!.over.has(h));
    // An await that waited for another root's work and now does not: the code may take another branch.
    const flipped = new Map<Id, number>();
    for (const r of P.cross) { const q = P.pred[r], c = P.pred2[r], n = nodes[runs[r].node]; if (c >= 0 && A.start[q] + P.off[r] * F(q) <= A.start[c] + P.off2[r] * F(c)) flipped.set(n.root, (flipped.get(n.root) ?? 0) + nodes[n.trigger].settled - n.init); }
    const of = (i: Id): Outcome => {
      const was = roots[i].t1 < 0 ? rec.meta.end - roots[i].t0 : roots[i].t1 - roots[i].t0;
      const out = (verdict: Verdict, why: string, now = was, low = now): Outcome => ({ root: i, was, now, low, saves: was - now, verdict, why, known: verdict === 'bound' ? 'bound' : inferred ? 'inferred' : 'measured', off: Math.abs(gate(i).off) || 0 });
      if (invalid) return out('invalid', invalid);
      if (roots[i].t1 < 0) return out('invalid', 'This request did not end in the recording.');
      if (Number.isNaN(base!.el[i])) return out('invalid', 'No recorded run holds the start and the end of this request.');
      if (Number.isNaN(A.el[i])) return out('invalid', 'The replay does not reach the end of this request.');
      // The difference of two replays, so that an error of the model that is in both cancels.
      // With and without the inferred needs of the joins: the true time lies between the two.
      const a = Math.max(0, was - (base!.el[i] - A.el[i])), b = Math.max(0, was - (base!.el[i] - B.el[i])), now = Math.max(a, b);
      let low = Math.min(a, b);
      const took = !roomy && moved(i);
      let est = false;
      if (P.slackRoots.has(i) && !invalid) { const [b0, a0] = soon(); if (!Number.isNaN(b0.el[i]) && !Number.isNaN(a0.el[i])) { const l = Math.max(0, was - (b0.el[i] - a0.el[i])); if (l < low - Math.max(EPS, 0.01 * (was - low))) { low = l; est = true; } } }
      if (took && !Number.isNaN(free().el[i])) low = Math.min(low, Math.max(0, was - (base!.el[i] - free().el[i])));
      // Calls that are gone: the least time is with their runs gone too.
      let calls = false;
      if (all) { const el = (allSim ??= simulate(P, all, true)).el[i]; if (!Number.isNaN(el)) { const l = Math.max(0, was - (base!.el[i] - el)); if (l < low - Math.max(EPS, 0.01 * (was - low))) { low = l; calls = true; } } }
      // A race: the loser may now win, also when nothing on the path of this request moved.
      const endAt = A.start[P.r1[i]] + P.r1Off[i] * F(P.r1[i]);
      for (const [n, r] of P.losers.get(i) ?? []) {
        const c = r >= 0 ? -1 : runHolding(g, nodes[n].creator, nodes[n].init);
        const due = r >= 0 ? A.rc[r] : c >= 0 ? A.start[c] + (nodes[n].init - runs[c].t0) * F(c) + nodes[n].delay : Infinity;
        if (due < endAt - EPS) return out('invalid', 'A timer or I/O that ended after this request now ends before it. The flow of the code may change.');
      }
      for (const [key, won, at] of P.races.get(i) ?? []) if (firstLoser(key, at) < A.start[won] - EPS) return out('invalid', 'Two pieces of work were in a race. The one that lost now ends first, so the code takes another branch.');
      // A change on the path before a run that comes from outside: the replay holds that run at its time, so it shows no gain from the
      // change. In a real run the call that the run answers goes out sooner. So: between that gain and none.
      const fx = P.fixedAt.get(i);
      if (fx !== undefined && (m.f || m.wf)) {
        let gain = 0;
        for (const x of ledgerOf(i).segs) {
          if (x.via || x.node < 0 || x.t1 > fx) continue;
          if (x.cause === 'run') { const r = m.f ? runHolding(g, x.node, x.t0) : -1; if (r >= 0) gain += (x.t1 - x.t0) * (1 - m.f![r]); }
          else if (m.wf && x.by.resource < 0 && x.cause !== 'queued' && x.cause !== 'self' && x.cause !== 'gc' && x.cause !== 'recorder' && x.cause !== 'unknown') { const r = firstRun(g, x.node); if (r >= 0) gain += (x.t1 - x.t0 - x.stall) * (1 - m.wf[r]); }
        }
        if (gain > Math.max(100, 0.01 * was) && was - now < 0.5 * gain) return out('bound', 'A step on the path of this request is a callback from outside the recording: a socket or a timer that no request owns. The replay keeps it at its time, so it cannot show what the change before it saves.', now, Math.max(0, Math.min(low, now - gain)));
      }
      if (Math.abs(now - was) < EPS && Math.abs(low - was) < EPS) for (const [k, us] of P.inside.get(i) ?? []) {
        // It waited for a request that changes, and the replay moved nothing here: the link from that answer to this code is not
        // known. Say what is sure: between no change and all of that change.
        const d = base!.el[k] - A.el[k];
        if (Math.abs(d) > EPS) return out('bound', 'A request that this one waited for changes. The recording does not show which of its code this request waited for.', d < 0 ? was - d : was, d < 0 ? was : Math.max(0, was - Math.min(d, us)));
      }
      if (Math.abs(now - was) < EPS && Math.abs(low - was) < EPS) {
        // A root that this one began, but did not wait for when it ended (it lost a race, or its answer was read in parts). If it
        // now ends before a step of this root that went on without it, the code may take another branch.
        const mine = P.inside.get(i);
        for (const k of g.kids.get(i) ?? []) {
          const d = Number.isNaN(A.el[k]) || roots[k].t1 < 0 || mine?.some(y => y[0] === k) ? 0 : base!.el[k] - A.el[k];
          if (d <= EPS) continue;
          const e0 = roots[k].t1, e1 = e0 - d;
          if ((roots[i].t1 > e1 && roots[i].t1 <= e0) || ledgerOf(i).segs.some(x => x.cause === 'run' && !x.via && x.t0 > e1 && x.t0 <= e0)) return out('invalid', `${roots[k].name}, which this request began, now ends before a step that went on without its answer. If the code raced the two, it takes the other branch.`);
        }
        // A root of another process with no recorded link, inside a wait of this root for a socket: it may be the answer.
        let may = 0;
        for (const [k, us] of P.near.get(i) ?? []) { const d = Number.isNaN(A.el[k]) ? 0 : base!.el[k] - A.el[k]; if (d > EPS) may += Math.min(d, us); }
        if (may > Math.max(EPS, 0.01 * was)) return out('bound', 'A request in another process changes, and it ran inside a wait of this request for a socket. No recorded link says that it is the answer. If it is, this request is as much faster.', was, Math.max(0, was - may));
      }
      if (Math.abs(now - was) < EPS && Math.abs(low - was) < EPS) return capacity ? out('bound', 'The replay shows no change. With another size, requests can come in another order.') : out('replay', '');
      if (Number.isNaN(now)) return out('invalid', 'The replay does not reach the end of this request.');
      // A wait that is a small part of the root: the answer stands, as a bound.
      if ((flipped.get(i) ?? 0) >= 0.05 * was) return out('invalid', 'This request waited for work of another request. That work now ends before the wait begins, so the code may take another branch.');
      if (flipped.has(i)) return out('bound', 'A short wait for another request now has nothing to wait for. The code after it may differ.', now, low);
      // Slower, where the change only made things faster: other requests now come first to a lock, a pool or the loop. The replay
      // takes one order of them. A real run may keep the old one.
      if (faster && now > was + Math.max(1000, 0.02 * was)) return out('bound', 'With this change, other requests come first to a lock, a pool or the loop, and this request waits longer. In a real run the order can stay as it was.', now, Math.min(low, was));
      if (calls) return out('bound', 'The lower saving: only the waits inside the calls go. The higher: also the steps of the runtime for each call. Some of those steps are work of the recorder.', now, low);
      if (est) return out('bound', 'An I/O call on the path of this request has no recorded end. If it ended when the estimate says, its callback waited in the queue of the loop: the lower time. If it ended later: the higher.', now, low);
      if (took && low < now - EPS) return out('bound', 'This request now comes to a home-made lock or pool at another time. It may get it with no wait: the lower time. Or wait as before: the higher.', now, low);
      if (overflow) return out('bound', 'A hold that did not wait in the recording must wait now. No recorded node shows what that delays.', now, low);
      if (roomy) return out('bound', 'The lock or pool is inferred from who waited for whom. The time lies between no change and no wait for it at all.', now, low);
      if (P.stock.has(i)) return out('bound', 'This request uses a home-made lock or pool. A replay cannot see who takes it with no wait.', now, low);
      // An error of the unchanged replay that is small against the saving leaves the saving as it is, to about that error.
      const err = gate(i);
      if (err.share > 0.01 && Math.abs(err.off) > 0.2 * Math.abs(was - now)) return out('bound', `The unchanged replay of this request is ${Math.round(100 * err.share)}% off its recorded time.`, now, low);
      if (low < now - EPS) return out('bound', 'Work that no path waited for now ends at another time. A join may need it.', now, low);
      if (pooled.has(i)) return out('bound', 'A lock or pool between these steps may make them wait in turn.', now, low);
      if (capacity) return out('bound', 'More work at one time can make each piece of work slower.', now, low);
      return out('replay', '', now, low);
    };
    let total = 0, simRec: Recording | undefined;
    if (!invalid) for (let i = 0; i < roots.length; i++) { const o = of(i); if (o.verdict !== 'invalid') total += o.saves; }
    const recording = () => simRec ??= toRecording(P, m, A);
    const limit = (i: Id): Limit | undefined => {
      if (invalid || roots[i].t1 < 0 || Number.isNaN(A.el[i])) return undefined;
      // The branch that held a join back, when one did. Else the cause that grew the most; else the largest wait that is left.
      const then = recording(), was = without(g, ledgerOf(i)), now = without(graph(then), ledger(then, i)), sum = new Map<string, Limit>();
      let soft: Limit | undefined;
      for (const s of now.segs) { const by = s.cause === 'run' || s.cause === 'recorder' ? undefined : A.softBy.get(startsAt(s.node, s.t1)); if (by !== undefined) { const n = runs[by].node; soft = { cause: nodes[n].kind === 'timer' || nodes[n].io ? waitCause(g, n) : 'run', root: nodes[n].root, resource: -1, node: n, was: 0, now: s.t1 - s.t0 }; } }
      if (soft && of(i).low < of(i).now - EPS) return soft;
      const key = (s: Ledger['segs'][number]) => `${s.cause}|${s.by.root}|${s.by.resource}`;
      for (const s of now.segs) if (s.cause !== 'recorder') { const k = key(s), x = sum.get(k); if (x) x.now += s.t1 - s.t0; else sum.set(k, { cause: s.cause, root: s.by.root, resource: s.by.resource, node: s.by.node, was: 0, now: s.t1 - s.t0 }); }
      for (const s of was.segs) { const x = sum.get(key(s)); if (x) x.was += s.t1 - s.t0; }
      let best: Limit | undefined;
      for (const x of sum.values()) if (x.now - x.was > (best ? best.now - best.was : 0.01 * (now.t1 - now.t0))) best = x;
      if (!best) for (const x of sum.values()) if (x.cause !== 'run' && x.now > (best?.now ?? 0)) best = x;
      return best;
    };
    /** The first run of a node, if it starts at t in the changed timeline. */
    function startsAt(n: Id, t: Us): Id { const r = n >= 0 ? firstRun(g, n) : -1; return r >= 0 && Math.round(A.start[r]) === t ? r : -1; }
    return { changes, invalid, of, saves: total, recording, limit };
  }
  return { replay, gate, base: i => { init(); return base!.el[i]; }, /** When each run starts in the unchanged replay. */ starts: () => { init(); return base!.start; } };
}
