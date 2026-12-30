/** Indexes over a recording, built once. Every other engine file reads the recording through these. */
import type { Recording, Id, Us, Hold, Resource } from '../recording.ts';

/** What a root waits for at one instant. `self` is time queued behind the root's own other code; `queued` is behind anything else.
 *  `recorder` is the work of perfly itself, which `run` does not have: its code between the program's, and the collections that it runs.
 *  `lock`, `pool`, `shared`, `request` and `process` (a message from another process) are waits for another root's work. `io` is I/O of kind `other`. */
export type Cause = 'run' | 'self' | 'queued' | 'lock' | 'pool' | 'shared' | 'request' | 'process' | 'timer' | 'net' | 'fs' | 'db' | 'dns' | 'child' | 'threadpool' | 'io' | 'gc' | 'recorder' | 'unknown';
export const CAUSES: Cause[] = ['run', 'self', 'queued', 'lock', 'pool', 'shared', 'request', 'process', 'timer', 'net', 'fs', 'db', 'dns', 'child', 'threadpool', 'io', 'gc', 'recorder', 'unknown'];

/** A recorded resource, or one the graph proves: a home-made lock or pool, or the libuv thread pool. */
export type Res = Resource & { inferred: boolean; /** For a home-made lock or pool: the frame that waits. */ site: Id };
export type Hd = Hold & { inferred?: boolean };

export type Graph = {
  rec: Recording;
  /** Runs of node n by t0: `nr[nrAt[n] .. nrAt[n + 1])`. */
  nrAt: Int32Array; nr: Int32Array;
  /** Runs and pauses of thread t: `[trAt[t], trAt[t + 1])`. */
  trAt: Int32Array; tpAt: Int32Array;
  /** Nodes of root r: `rn[rnAt[r] .. rnAt[r + 1])`. */
  rnAt: Int32Array; rn: Int32Array;
  /** How many reactions wait for each promise. */
  waiters: Int32Array;
  /** Recorded resources and holds, then the inferred ones. */
  resources: Res[]; holds: Hd[];
  /** The hold a node waited for, and the node that waited for a hold. */
  nodeHold: Int32Array; holdNode: Int32Array;
  /** Holds of a resource that were granted, by grant, and the latest release up to each. */
  resHolds: Int32Array[]; resEnd: Float64Array[];
  /** A promise that another root settled as one grant of a home-made lock or pool. */
  handover: Map<Id, Id>;
  turns: boolean[];
  /** The first reaction that waits for each promise. */
  waiter: Int32Array;
  /** The first promise of its own root that each node settled. */
  settles: Int32Array;
  /** One frame for each function: the first frame with the same name and file. Some recorders write a frame for each line that ran. */
  fn: Int32Array;
  /** For each function of the user's code (`fn`): the functions of the user's code that call it, in any stack. */
  callers: Map<Id, Set<Id>>;
  /** The functions of the user's code that call other code of the user. */
  calls: Set<Id>;
  /** The span that names a node: `GET http://...`, a SQL text. */
  spanOf: Map<Id, Id>;
  /** The roots that each root began: `roots[x].parent`. */
  kids: Map<Id, Id[]>;
  /** For an I/O node with no recorded end, whose callback came while the thread was busy: when its answer was there. NaN: not known.
   *  `ioHow` says how it is known. 1: the root in another process that answered it ended then (measured). 2: the same call takes
   *  `ioTypical` when the thread is free (`ioCount` such calls; inferred). 3: one run held the thread from the start of the wait to
   *  its end, so the wait may be all queue (inferred). */
  ioEst: Float64Array; ioHow: Uint8Array; ioTypical: Float64Array; ioCount: Int32Array;
  /** For each node: the call that made it (an index into `rec.spans`), or -1. See `timedCalls`. */
  callOf: Int32Array;
  /** The calls that the recorder timed from the call to its answer, by span: a file call, a query. And the calls that each node made, by start. */
  timed: Map<Id, Call>; callsBy: Map<Id, Id[]>;
};
/** A call that the recorder timed. `run`: the run that made it, or -1. `own`: the call's part of that run, from the call to when it
 *  gave control back (`Span.back`). A span with no such time is no call here: nothing says which of the next steps are its own. */
export type Call = { run: Id; own: Us };

const cache = new WeakMap<Recording, Graph>();
/** A function with no name of its own: a callback written in place, a lambda. */
const NO_NAME = /^\(?anonymous\)?$|^$|<.*>/;
const INF = Infinity;

function csr(n: number, count: number, key: (i: number) => number): [Int32Array, Int32Array] {
  const at = new Int32Array(n + 1);
  for (let i = 0; i < count; i++) { const k = key(i); if (k >= 0) at[k + 1]++; }
  for (let i = 0; i < n; i++) at[i + 1] += at[i];
  const out = new Int32Array(at[n]), fill = at.slice(0, n);
  for (let i = 0; i < count; i++) { const k = key(i); if (k >= 0) out[fill[k]++] = i; }
  return [at, out];
}

export function graph(rec: Recording): Graph {
  let g = cache.get(rec);
  if (g) return g;
  const { nodes, runs, threads, pauses } = rec, N = nodes.length, T = threads.length;
  const [nrAt, nr] = csr(N, runs.length, i => runs[i].node);
  if (T > 1) for (let n = 0; n < N; n++) if (nrAt[n + 1] - nrAt[n] > 1) nr.subarray(nrAt[n], nrAt[n + 1]).sort((a, b) => runs[a].t0 - runs[b].t0);
  const starts = (list: { thread: Id }[]) => { const at = new Int32Array(T + 1); for (const x of list) at[x.thread + 1]++; for (let i = 0; i < T; i++) at[i + 1] += at[i]; return at; };
  const [rnAt, rn] = csr(rec.roots.length, N, i => nodes[i].root);
  const waiters = new Int32Array(N), nodeHold = new Int32Array(N).fill(-1), waiter = new Int32Array(N).fill(-1), settles = new Int32Array(N).fill(-1), callers = new Map<Id, Set<Id>>(), calls = new Set<Id>(), spanOf = new Map<Id, Id>();
  const fn = new Int32Array(rec.frames.length), named = new Map<string, Id>();
  // Two functions of one file can have one name. A frame with no beginning is a line of the one that begins last before it.
  const key = (f: Recording['frames'][number]) => `${f.kind}|${f.file}|${f.name}`, defs = new Map<string, Set<number>>();
  for (const f of rec.frames) if (f.def !== undefined) (defs.get(key(f)) ?? defs.set(key(f), new Set()).get(key(f))!).add(f.def);
  const which = (f: Recording['frames'][number]) => { const d = defs.get(key(f)); return !d || d.size < 2 ? key(f) : `${key(f)}|${f.def ?? Math.max(...[...d].filter(x => x <= f.line))}`; };
  rec.frames.forEach((f, i) => { if (f.def === f.line && !NO_NAME.test(f.name) && !named.has(which(f))) named.set(which(f), i); }); // a function is shown where it begins
  rec.frames.forEach((f, i) => { const k = which(f); fn[i] = NO_NAME.test(f.name) ? i : named.get(k) ?? named.set(k, i).get(k)!; });
  for (const st of rec.stacks) { let last = -1; for (const x of st) if (rec.frames[x].kind === 'own') { const f = fn[x]; if (last >= 0 && last !== f) { (callers.get(f) ?? callers.set(f, new Set()).get(f)!).add(last); calls.add(last); } last = f; } }
  const kids = new Map<Id, Id[]>();
  rec.roots.forEach((r, i) => { if (r.parent != null && r.parent >= 0) (kids.get(r.parent) ?? kids.set(r.parent, []).get(r.parent)!).push(i); });
  // A call that a step made while it ran says nothing about the wait before that step.
  rec.spans.forEach((sp, i) => { const n = sp.node; if (n >= 0 && !spanOf.has(n) && (nrAt[n] === nrAt[n + 1] || sp.t0 < runs[nr[nrAt[n]]].t0)) spanOf.set(n, i); });
  for (let i = 0; i < N; i++) { const nd = nodes[i]; if (nd.trigger >= 0) { waiters[nd.trigger]++; if (waiter[nd.trigger] < 0) waiter[nd.trigger] = i; } if (nd.settler >= 0 && nd.settler !== i && settles[nd.settler] < 0 && nodes[nd.settler].root === nd.root) settles[nd.settler] = i; if (nd.hold != null && nd.hold >= 0) nodeHold[i] = nd.hold; }
  const trAt = starts(runs);
  g = {
    rec, nrAt, nr, trAt, tpAt: starts(pauses), rnAt, rn, waiters, nodeHold, waiter, settles, fn, callers, calls, spanOf, kids, holdNode: new Int32Array(0),
    resources: rec.resources.map(r => ({ ...r, inferred: false, site: -1 })), holds: rec.holds.slice(),
    resHolds: [], resEnd: [], handover: new Map(), callOf: new Int32Array(0), timed: new Map(), callsBy: new Map(), ioEst: new Float64Array(0), ioHow: new Uint8Array(N), ioTypical: new Float64Array(N), ioCount: new Int32Array(N), turns: threads.map((_, t) => trAt[t] < trAt[t + 1] && runs[trAt[t]].turn >= 0),
  };
  linkHolds(g); ioEnds(g); threadPool(g); handovers(g); timedCalls(g);
  g.holdNode = new Int32Array(g.holds.length).fill(-1);
  for (let i = 0; i < N; i++) if (nodeHold[i] >= 0) g.holdNode[nodeHold[i]] = i;
  const by: number[][] = g.resources.map(() => []);
  g.holds.forEach((h, i) => { if (h.grant >= 0) by[h.resource].push(i); });
  for (const list of by) {
    list.sort((a, b) => g!.holds[a].grant - g!.holds[b].grant);
    let m = -INF;
    g.resHolds.push(Int32Array.from(list));
    g.resEnd.push(Float64Array.from(list, i => m = Math.max(m, g!.holds[i].release < 0 ? INF : g!.holds[i].release)));
  }
  cache.set(rec, g);
  return g;
}

/** The innermost frame of the user's own code. A frame of the runtime or of a library is never a site: -1. */
export function site(rec: Recording, stack: Id): Id {
  const s = stack >= 0 ? rec.stacks[stack] : undefined;
  if (s) for (let i = s.length - 1; i >= 0; i--) if (rec.frames[s[i]].kind === 'own') return s[i];
  return -1;
}
/** The last part of a file's path. The script of a page is "(page)": with no brackets, since the text puts its own around it. */
const base = (file: string) => file.split('/').pop()!.replace(/^\((.*)\)$/, '$1');
export function frameText(rec: Recording, f: Id): string {
  const fr = rec.frames[f];
  return !fr ? '' : fr.file ? `${fr.name} (${base(fr.file)}:${fr.line})` : fr.name;
}
/** A name for a function in a sentence. One with no name is known by its place. */
export function fnName(rec: Recording, f: Id): string {
  const fr = rec.frames[f];
  return !fr ? '' : !/^\(?anonymous\)?$|^$|<anonymous>/.test(fr.name) ? fr.name : fr.file ? `the function at ${base(fr.file)}:${fr.line}` : 'a function with no name';
}
/** A frame by name and file, with no line number. */
export const frameKey = (rec: Recording, f: Id): string => { const fr = rec.frames[f]; return !fr ? '' : fr.file ? `${fr.name} ${fr.file.split('/').pop()}` : fr.name; };
/** A stack with a frame of the user's code for a node: its own, else that of the code that waits for it: the reaction that it
 *  triggers, or the promise that it settles (an async function that returns a promise). -1: none. */
export function stackOf(g: Graph, n: Id): Id {
  for (let i = 0; n >= 0 && i < 6; i++, n = g.waiter[n] >= 0 ? g.waiter[n] : g.settles[n]) if (site(g.rec, g.rec.nodes[n].stack) >= 0) return g.rec.nodes[n].stack;
  return -1;
}
/** Where in the user's code a stack is. A helper that several functions call hides the caller, so then the caller is named and the
 *  helper added: `loadUser → sleep (server.mjs:42)`. `frame` is the named frame. The CLI, the findings and the page all use this. */
export function spot(g: Graph, stack: Id, wait = false): { frame: Id; text: string; /** The same with no line number: it stays the same when the code moves. */ key: string } | undefined {
  const rec = g.rec, s = stack >= 0 ? rec.stacks[stack] : undefined;
  if (!s) return undefined;
  let i = s.length - 1;
  while (i >= 0 && rec.frames[s[i]].kind !== 'own') i--;
  if (i < 0) return undefined;
  const fn = g.fn, out = (k: number) => { let j = k - 1; while (j >= 0 && (rec.frames[s[j]].kind !== 'own' || fn[s[j]] === fn[s[k]])) j--; return j; };
  // A function with no name that one function calls (a callback written in place) stands for that function.
  for (let j = out(i); j >= 0 && NO_NAME.test(rec.frames[s[i]].name) && g.callers.get(fn[s[i]])?.size === 1; j = out(i)) i = j;
  const j = out(i);
  // For a wait, also a helper with one caller that calls no code of the user (`sleep`, a promise wrapper) gives way to its caller.
  const n = g.callers.get(fn[s[i]])?.size ?? 0, tiny = wait && n === 1 && !g.calls.has(fn[s[i]]) && j >= 0 && !NO_NAME.test(rec.frames[s[j]].name);
  if (j < 0 || (n < 2 && !tiny)) return { frame: fn[s[i]], text: frameText(rec, fn[s[i]]), key: frameKey(rec, s[i]) };
  const c = rec.frames[fn[s[j]]];
  return { frame: fn[s[j]], text: `${c.name} → ${rec.frames[s[i]].name} (${base(c.file)}:${c.line})`, key: `${c.name} > ${frameKey(rec, s[i])}` };
}
/** Where in the user's code a node was made, in words. '' when no frame of the user's code is known. */
export const where = (g: Graph, n: Id): string => n < 0 ? '' : spot(g, stackOf(g, n), g.rec.nodes[n].kind === 'timer' || g.rec.nodes[n].kind === 'io')?.text ?? '';
/** A sample that is not work: the thread was off the CPU. */
export const offCpu = (rec: Recording, stack: Id): boolean => { const s = rec.stacks[stack]; return !!s?.length && rec.frames[s[s.length - 1]].name === '(off CPU)'; };

/** How long the recorder itself had a thread between a and b. */
export function recorderIn({ recorder }: Recording, thread: Id, a: Us, b: Us): Us {
  let lo = 0, hi = recorder.length, us = 0;
  while (lo < hi) { const m = (lo + hi) >> 1, x = recorder[m]; if (x.thread < thread || (x.thread === thread && x.t <= a)) lo = m + 1; else hi = m; }
  for (; lo < recorder.length && recorder[lo].thread === thread && recorder[lo].t - recorder[lo].us < b; lo++) us += Math.min(recorder[lo].t, b) - Math.max(recorder[lo].t - recorder[lo].us, a);
  return us;
}

/** The last run of node n that starts before t. */
export function runBefore(g: Graph, n: Id, t: Us): Id {
  const { nr, nrAt } = g, runs = g.rec.runs;
  let lo = nrAt[n], hi = nrAt[n + 1];
  const first = lo;
  while (lo < hi) { const m = (lo + hi) >> 1; if (runs[nr[m]].t0 < t) lo = m + 1; else hi = m; }
  return lo > first ? nr[lo - 1] : -1;
}
/** The run of node n in which the instant t lies. An instant on a run's last edge belongs to that run. */
export function runHolding(g: Graph, n: Id, t: Us): Id {
  if (n < 0) return -1;
  const runs = g.rec.runs, r = runBefore(g, n, t);
  if (r >= 0 && runs[r].t1 >= t) return r;
  const next = runBefore(g, n, t + 1);
  return next >= 0 && runs[next].t0 === t ? next : -1;
}
export const firstRun = (g: Graph, n: Id): Id => g.nrAt[n] < g.nrAt[n + 1] ? g.nr[g.nrAt[n]] : -1;

/** First run of the thread that ends after t (runs of a thread do not overlap, so they are sorted by end too). */
export function runAfter(g: Graph, th: Id, t: Us): number {
  const runs = g.rec.runs;
  let lo = g.trAt[th], hi = g.trAt[th + 1];
  while (lo < hi) { const m = (lo + hi) >> 1; if (runs[m].t1 <= t) lo = m + 1; else hi = m; }
  return lo;
}
function turnAt(g: Graph, th: Id, turn: number): number {
  const runs = g.rec.runs;
  let lo = g.trAt[th], hi = g.trAt[th + 1];
  while (lo < hi) { const m = (lo + hi) >> 1; if (runs[m].turn < turn) lo = m + 1; else hi = m; }
  return lo;
}

/** Did a callback that was ready for `span` sit in the queue of its loop all that time, if the loop was idle for `idle` of it? A loop
 *  does not leave a ready callback while it sits idle. Short pauses between callbacks are the loop's own cost. The ledger and the
 *  replay both ask here, so that they say the same. */
/** A gap this short between two callbacks is the loop's own cost, not idle time. */
export const DUST = 50;
export const inQueue = (idle: Us, span: Us): boolean => idle < 1000 && idle <= 0.02 * span;

/** When run r of node n could first have run: between lo and hi. Both lie between the node's start and the run's start. */
export function ready(g: Graph, n: Id, r: Id): [Us, Us] {
  const { nodes, runs } = g.rec, nd = nodes[n], run = runs[r], t = run.t0;
  const at = g.nrAt[n], prev = g.nr[at] === r ? -1 : runBefore(g, n, t), floor = Math.max(nd.init, prev >= 0 ? runs[prev].t1 : -INF);
  // A timer that repeats is due one delay after its last callback began, and not before that callback ended.
  if (prev >= 0 && nd.kind === 'timer' && nd.delay >= 0) { const due = Math.min(t, Math.max(runs[prev].t0 + nd.delay, runs[prev].t1)); return [due, due]; }
  if (prev >= 0 && nd.kind !== 'io') return [t, t];
  let lo: number, hi: number;
  const h = g.nodeHold[n];
  // A job that runs while it has the hold (a thread of a pool runs it) was ready at the grant. Else the wait for I/O ends as I/O does.
  if (h >= 0 && g.holds[h].grant >= 0 && (!nd.io || g.holds[h].release < 0 || g.holds[h].release > t)) lo = hi = g.holds[h].grant;
  else if (nd.kind === 'reaction') { const s = nd.trigger >= 0 ? nodes[nd.trigger].settled : -1; lo = hi = s > nd.init ? s : nd.init; }
  else if (nd.kind === 'timer') {
    hi = nd.init + nd.delay; lo = hi;
    const c = runHolding(g, nd.creator, nd.init);
    if (c >= 0 && g.turns[runs[c].thread]) lo = runs[turnAt(g, runs[c].thread, runs[c].turn)].t0 + nd.delay;
  } else if (nd.kind === 'io') {
    if (nd.io?.done != null && nd.io.done >= 0 && prev < 0) lo = hi = nd.io.done;
    // A thread that is not a loop is blocked in the call itself. Nothing else can hold it, and the call returns when it is done.
    else if (!g.rec.threads[run.thread].loop) lo = hi = t;
    else if (g.turns[run.thread]) {
      hi = runs[turnAt(g, run.thread, run.turn)].t0;
      const k = turnAt(g, run.thread, run.turn - 1) - 1;
      lo = k >= g.trAt[run.thread] ? runs[k].t1 : floor;
    } else { hi = t; lo = floor; }
  } else lo = hi = nd.init; // also an entry: its start is when it came in, if the recorder knows
  hi = Math.min(Math.max(hi, floor), t); lo = Math.min(Math.max(lo, floor), hi);
  // The estimate of when the answer was there, inside what is known for sure.
  if (prev < 0 && g.ioEst.length && g.ioEst[n] === g.ioEst[n]) lo = hi = Math.min(Math.max(g.ioEst[n], lo), hi);
  return [lo, hi];
}

/** What thread `th` did in [a, b), in time order. kind 0: nothing recorded, 1: a run, 2: GC, 3: lost the GIL, 4: held by perfly. `id` is the run, or -1. */
export function pieces(g: Graph, th: Id, a: Us, b: Us): { t0: Us; t1: Us; kind: 0 | 1 | 2 | 3 | 4; id: Id }[] {
  const { runs, pauses } = g.rec, out: { t0: Us; t1: Us; kind: 0 | 1 | 2 | 3 | 4; id: Id }[] = [];
  if (b <= a) return out;
  let p = g.tpAt[th];
  const pEnd = g.tpAt[th + 1];
  if (pEnd - p > 8) { let lo = p, hi = pEnd; while (lo < hi) { const m = (lo + hi) >> 1; if (pauses[m].t1 <= a) lo = m + 1; else hi = m; } p = lo; }
  const add = (x: Us, y: Us, id: Id) => {
    while (x < y) {
      while (p < pEnd && pauses[p].t1 <= x) p++;
      const ps = p < pEnd ? pauses[p] : undefined;
      if (!ps || ps.t0 >= y) { out.push({ t0: x, t1: y, kind: id >= 0 ? 1 : 0, id }); return; }
      if (ps.t0 > x) out.push({ t0: x, t1: ps.t0, kind: id >= 0 ? 1 : 0, id });
      const e = Math.min(ps.t1, y);
      out.push({ t0: Math.max(ps.t0, x), t1: e, kind: ps.ours ? 4 : ps.kind === 'gc' ? 2 : 3, id });
      x = e;
    }
  };
  let c = a;
  for (let i = runAfter(g, th, a); i < g.trAt[th + 1] && runs[i].t0 < b; i++) {
    const x = Math.max(runs[i].t0, a), y = Math.min(runs[i].t1, b);
    if (x > c) add(c, x, -1);
    add(x, y, i); c = Math.max(c, y);
  }
  if (c < b) add(c, b, -1);
  return out;
}

/** Holds of a resource, other than `except`, that had it at some time in (a, b). */
export function holders(g: Graph, res: Id, a: Us, b: Us, except: Id): Id[] {
  const list = g.resHolds[res], end = g.resEnd[res], out: Id[] = [];
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (g.holds[list[m]].grant < b) lo = m + 1; else hi = m; }
  for (let i = lo - 1; i >= 0 && end[i] > a; i--) { const h = g.holds[list[i]]; if (list[i] !== except && (h.release < 0 || h.release > a)) out.push(list[i]); }
  return out;
}

/** The run of any thread, done for `root`, in which the instant t lies. */
export function runOfRoot(g: Graph, root: Id, t: Us): Id {
  const { runs, nodes } = g.rec;
  for (let th = 0; th < g.trAt.length - 1; th++) {
    const i = runAfter(g, th, t - 1);
    for (let j = Math.max(i - 1, g.trAt[th]); j < Math.min(i + 2, g.trAt[th + 1]); j++) if (runs[j].t0 <= t && t <= runs[j].t1 && nodes[runs[j].node].root === root) return j;
  }
  return -1;
}

/** Is code of a node at t a step of a timed call? What the call made and what runs after its answer is code of the program. */
export const inStep = (g: Graph, n: Id, t: Us): boolean => { const c = g.callOf[n]; return c >= 0 && g.rec.spans[c].t1 > t; };

/** Which nodes a timed call made. A call such as `readFile` is many steps of the runtime: four jobs for the thread pool, and a
 *  callback and some promise steps for each. They are the call, not code of the program: with no call, none of them runs.
 *  The call made the nodes that its run made from the call until it gave control back, and all that those
 *  made before the call ended. The code that awaits the call goes on after its end, so it is never inside. */
function timedCalls(g: Graph) {
  const { nodes, runs, spans } = g.rec, N = nodes.length, of = g.callOf = new Int32Array(N).fill(-1), by = g.callsBy;
  spans.forEach((s, i) => { if (s.attrs.io !== undefined && s.back !== undefined && s.node >= 0 && s.node < N && s.t1 > s.t0) { const l = by.get(s.node); if (l) l.push(i); else by.set(s.node, [i]); } });
  if (!by.size) return;
  for (const [n, l] of by) {
    l.sort((a, b) => spans[a].t0 - spans[b].t0);
    for (const i of l) { const s = spans[i], r = runHolding(g, n, s.t0); g.timed.set(i, { run: r, own: r < 0 ? 0 : Math.max(0, Math.min(s.back!, runs[r].t1, s.t1) - s.t0) }); }
  }
  const one = (n: Id): Id => {
    const nd = nodes[n], c = nd.creator, l = c >= 0 ? by.get(c) : undefined;
    if (l) {
      let lo = 0, hi = l.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (spans[l[m]].t0 <= nd.init) lo = m + 1; else hi = m; }
      const i = lo ? l[lo - 1] : -1, call = i >= 0 ? g.timed.get(i)! : undefined;
      if (call && call.run >= 0 && nd.init <= spans[i].t0 + call.own) return i;
    }
    const p = c >= 0 ? of[c] : -1;
    return p >= 0 && nd.init <= spans[p].t1 ? p : -1;
  };
  // A node comes after the node that made it, in nearly every recording. Where not, go again until nothing changes.
  for (let pass = 0, again = true; again && pass < 4; pass++) { again = false; for (let n = 0; n < N; n++) if (of[n] < 0) { const i = one(n); if (i >= 0) { of[n] = i; again ||= pass > 0 || nodes[n].creator > n; } } }
}

/** An I/O callback that came while its thread was busy says little about the I/O: the answer may have been there long before.
 *  Find when it was there. See `Graph.ioEst`. */
function ioEnds(g: Graph) {
  const { nodes, runs, roots } = g.rec, N = nodes.length, est = new Float64Array(N).fill(NaN);
  // The time in a..b in which a thread ran code or was paused: the union of its runs and pauses, with a running sum.
  const { pauses } = g.rec, idx = g.rec.threads.map((_, th) => {
    const iv: [Us, Us][] = [];
    for (let i = g.trAt[th]; i < g.trAt[th + 1]; i++) iv.push([runs[i].t0, runs[i].t1]);
    if (g.tpAt[th] < g.tpAt[th + 1]) { for (let p = g.tpAt[th]; p < g.tpAt[th + 1]; p++) iv.push([pauses[p].t0, pauses[p].t1]); iv.sort((x, y) => x[0] - y[0]); }
    const S: Us[] = [], E: Us[] = [], C: Us[] = [0];
    for (const [x, y] of iv) { const k = S.length - 1; if (k >= 0 && x <= E[k]) { if (y > E[k]) { C[k + 1] += y - E[k]; E[k] = y; } } else if (y > x) { S.push(x); E.push(y); C.push(C[C.length - 1] + y - x); } }
    return { S, E, C };
  });
  const busy = (th: Id, a: Us, b: Us) => {
    const { S, E, C } = idx[th];
    let lo = 0, hi = S.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (E[m] <= a) lo = m + 1; else hi = m; }
    const k0 = lo;
    for (hi = S.length; lo < hi;) { const m = (lo + hi) >> 1; if (S[m] < b) lo = m + 1; else hi = m; }
    return lo <= k0 ? 0 : C[lo] - C[k0] - Math.max(0, a - S[k0]) - Math.max(0, E[lo - 1] - b);
  };
  type W = { n: Id; r: Id; lo: Us; hi: Us; stall: Us; site: string; cls: string };
  const waits: W[] = [], clean = new Map<string, number[]>();
  for (let n = 0; n < N; n++) {
    const nd = nodes[n], r = firstRun(g, n);
    if (nd.kind !== 'io' || !nd.io || r < 0 || g.nodeHold[n] >= 0 || (nd.io.done != null && nd.io.done >= 0)) continue;
    const [lo, hi] = ready(g, n, r), stall = hi > lo ? busy(runs[r].thread, lo, hi) : 0, cls = `${nd.io.kind}|${nd.type}|${nd.io.detail.replace(/\d+/g, '?')}`, sp = spot(g, stackOf(g, n));
    const w = { n, r, lo, hi, stall, cls, site: sp ? `${cls}|${sp.key}` : '' };
    waits.push(w);
    // A wait with a free thread shows how long the call takes.
    if (stall <= Math.max(50, 0.05 * (hi - nd.init))) for (const k of [w.site, w.cls]) if (k) (clean.get(k) ?? clean.set(k, []).get(k)!).push(hi - nd.init);
  }
  for (const l of clean.values()) l.sort((a, b) => a - b);
  // A call that a recorded root of another process answered: that root's end.
  const answered = new Map<Id, Us>();
  for (const [p, kids] of g.kids) for (const k of kids) {
    const K = roots[k];
    if (K.t1 < 0) continue;
    let best = -1;
    for (let i = g.rnAt[p]; i < g.rnAt[p + 1]; i++) { const n = g.rn[i], nd = nodes[n], r = firstRun(g, n); if (nd.kind === 'io' && (nd.io?.kind === 'net' || nd.io?.kind === 'child') && r >= 0 && nd.init <= K.t0 && runs[r].t0 >= K.t1 && (best < 0 || nd.init > nodes[best].init)) best = n; }
    if (best >= 0) answered.set(best, K.t1);
  }
  for (const w of waits) {
    const nd = nodes[w.n], d = w.hi - nd.init;
    if (w.stall <= Math.max(50, 0.05 * d)) continue;
    const end = answered.get(w.n), same = clean.get(w.site), like = clean.get(w.cls), l = same && same.length >= 3 ? same : like && like.length >= 3 ? like : undefined;
    if (end !== undefined) { est[w.n] = end; g.ioHow[w.n] = 1; }
    else if (l) { g.ioTypical[w.n] = l[l.length >> 1]; g.ioCount[w.n] = l.length; est[w.n] = nd.init + l[l.length >> 1]; g.ioHow[w.n] = 2; }
    else {
      // The run that held the thread at the end of the wait. If it began before the wait did, or soon after, all of it may be queue.
      const i = runAfter(g, runs[w.r].thread, w.hi - 1), x = i < g.trAt[runs[w.r].thread + 1] ? runs[i] : undefined;
      if (x && x.t0 < w.hi && x.t0 <= nd.init + Math.max(1000, 0.1 * d)) { est[w.n] = Math.max(nd.init, x.t0); g.ioHow[w.n] = 3; }
    }
  }
  g.ioEst = est;
}

/** Thread-pool jobs have no start time in a stock app. Replay a first-come pool of 4 (the libuv default) to find who queued. */
function threadPool(g: Graph) {
  const { nodes, runs, threads } = g.rec, jobs = new Map<number, { n: Id; done: Us }[]>();
  for (let n = 0; n < nodes.length; n++) {
    const nd = nodes[n];
    if (nd.io?.kind !== 'threadpool' || g.nodeHold[n] >= 0) continue;
    const r = firstRun(g, n);
    if (r < 0) continue;
    const pid = threads[runs[r].thread].pid;
    if (!jobs.has(pid)) jobs.set(pid, []);
    jobs.get(pid)!.push({ n, done: ready(g, n, r)[1] });
  }
  for (const list of jobs.values()) {
    list.sort((a, b) => nodes[a.n].init - nodes[b.n].init);
    const free = [-INF, -INF, -INF, -INF], start: Us[] = [];
    let queued = false;
    for (const j of list) {
      let k = 0;
      for (let i = 1; i < 4; i++) if (free[i] < free[k]) k = i;
      const s = Math.min(Math.max(nodes[j.n].init, free[k]), j.done);
      free[k] = j.done; start.push(s); queued ||= s > nodes[j.n].init;
    }
    if (!queued) continue;
    const res = g.resources.push({ name: 'thread pool', kind: 'threads', capacity: 4, inferred: true, site: -1 }) - 1;
    list.forEach((j, i) => { g.nodeHold[j.n] = g.holds.push({ resource: res, root: nodes[j.n].root, request: nodes[j.n].init, grant: start[i], release: j.done, stack: nodes[j.n].stack, inferred: true }) - 1; });
  }
}

/** A recorded hold that waited, with no node that says who waited for it (a hold of the SDK: the lock is the program's own code).
 *  The grant was marked in the run that went on after the wait. That run's node waited for the hold, and it got the hold when its
 *  promise was settled: the holder before gave its place over then. */
function linkHolds(g: Graph) {
  const { nodes, runs } = g.rec, used = new Set<Id>(), rel: Us[][] = g.resources.map(() => []);
  for (const h of g.nodeHold) if (h >= 0) used.add(h);
  for (const hd of g.holds) if (hd.release >= 0) rel[hd.resource].push(hd.release);
  for (const l of rel) l.sort((a, b) => a - b);
  /** The last time before t at which a hold of the resource was given up. */
  const freed = (res: Id, t: Us) => { const l = rel[res]; let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m] <= t) lo = m + 1; else hi = m; } return lo ? l[lo - 1] : -1; };
  g.holds.forEach((hd, h) => {
    if (used.has(h) || hd.grant < 0) return;
    const r = runOfRoot(g, hd.root, hd.grant), n = r < 0 ? -1 : runs[r].node, nd = nodes[n], p = nd ? nd.trigger : -1;
    if (p < 0 || (nd.kind !== 'reaction' && nd.kind !== 'tick') || g.nodeHold[n] >= 0 || firstRun(g, n) !== r) return;
    const at = nodes[p].settled;
    if (at < hd.request || at > hd.grant || nodes[p].settler < 0) return;
    // The place was free when the holder before marked its release, a moment before it settled the promise.
    const f = freed(hd.resource, at);
    g.nodeHold[n] = h; g.holds[h] = { ...hd, grant: f >= hd.request ? f : at };
  });
}

/** A home-made lock or pool: a root makes a promise, and a run of another root settles it. Group these by the frame that waits for the
 *  promise. Two or more grants with one holder at a time prove a lock; holders that overlap prove a pool. One grant proves neither. */
function handovers(g: Graph) {
  const { nodes } = g.rec, groups = new Map<Id, { p: Id; from: Id; to: Id; begin: Us; at: Us }[]>();
  for (let n = 0; n < nodes.length; n++) {
    const nd = nodes[n], p = nd.trigger;
    if (p < 0 || nd.root < 0) continue;
    const pn = nodes[p], s = pn.settler;
    // A message from another process is never a hand-over: its cause is that process.
    if (s < 0 || pn.settled <= nd.init || pn.root !== nd.root || g.waiters[p] > 1 || pn.type === 'message' || g.nodeHold[n] >= 0 || g.nodeHold[p] >= 0) continue; // a recorded hold says it better
    const from = nodes[s].root, key = site(g.rec, stackOf(g, n) >= 0 ? stackOf(g, n) : pn.stack);
    if (from < 0 || from === nd.root || key < 0) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({ p, from, to: nd.root, begin: nd.init, at: pn.settled });
  }
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const got = new Map<Id, Us>(), edges: [Us, number][] = [];
    list.sort((a, b) => a.at - b.at);
    for (const h of list) {
      // The giver had the thing from its own grant, or at least since the one it gives to began to wait.
      edges.push([got.get(h.from) ?? h.begin, 1], [h.at, -1]);
      got.set(h.to, h.at);
    }
    edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let now = 0, max = 0;
    for (const e of edges) max = Math.max(max, now += e[1]);
    const res = g.resources.push({ name: g.rec.frames[key].name, kind: max > 1 ? 'pool' : 'lock', capacity: max, inferred: true, site: key }) - 1;
    for (const h of list) g.handover.set(h.p, res);
  }
}
