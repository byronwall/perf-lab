/** Ranked findings over the whole recording. Each one says what happened, how it is known, what a fix would save and what then
 *  limits the saving. The same finding in many roots is one finding. */
import { NEW_MEMORY, TO_RECORD, type Id, type Us, type Known } from '../recording.ts';
import { frameText, fnName, frameKey, runHolding, firstRun, spot, stackOf, runAfter, recorderIn, where as placeOf, offCpu, type Graph, type Cause } from './graph.ts';
import { waitCause, arrival, handed, type Ledger, type Seg } from './ledger.ts';
import { fnsIn, mix, ranIn } from './stalls.ts';
import { WHOLE, advice, blocked, hot, parts, start, type Where } from './hot.ts';
import type { Change, Replay, Verdict } from './replay.ts';
import { allocators, size } from '../memory.ts';
import { forInput, less, loads, loadsMain, needless, union, within, type Load } from './workers.ts';

export type Kind = 'arrival' | 'loop-blocked' | 'own-code' | 'many-waits' | 'serial-awaits' | 'lock-wait' | 'pool-wait' | 'other-root' | 'slow-branch' | 'threadpool-queue' | 'slow-wait' | 'gc' | 'off-path-cpu' | 'workers' | 'main-again' | 'unknown';
/** One line of proof. The ids say what to select on the page. */
export type Evidence = { text: string; root?: Id; node?: Id; t0?: Us; t1?: Us; resource?: Id; frame?: Id };
export type Finding = {
  /** F1, F2, ... by rank. `key` is made of names only (root, resource, function and file), so it is the same in another recording of the app. */
  id: string; key: string; kind: Kind;
  title: string;
  evidence: Evidence[];
  known: Known | 'none';
  /** The number of the finding (`saving.us` before a replay: the time in the ledgers of all its requests), by how each part of it
   *  is known. `known` is the weakest kind that is over 1% of it, or weaker when the finding itself rests on an inference. */
  certain: { measured: Us; inferred: Us; bound: Us };
  /** One sentence on how it is known. */
  how: string;
  saving: {
    /** Over all affected roots, and on the exemplar. */
    us: number; worst: number;
    /** The high ends, when the replay gives a range. `us` and `worst` are then its low ends. */
    most?: { us: number; worst: number };
    verdict: Verdict;
    /** True when a replay gave the numbers. False: they are the time in the ledgers, an upper bound. */
    replayed: boolean;
    text: string;
  };
  /** What takes up the time when the fix is in. */
  limits: string;
  next: string;
  /** Affected roots, worst first. */
  roots: Id[];
  /** The root to open, and the segment of its ledger to select. */
  exemplar: Id; at: [Us, Us];
  /** The change that `saving` replays. */
  change?: Change[];
  /** Under 5 ms and under a tenth of every affected root: noise, to fold away. */
  minor: boolean;
  /** The time of the finding in each affected root, largest first. */
  cost: { root: Id; us: Us }[];
  /** Own code: the CPU samples that the finding speaks of: all, those of one command, or one stretch of a request. */
  cpu?: 'whole' | Where;
  /** What the findings are ranked by: the saving, or for "each 10% off" findings half of the time. */
  weight: number;
};

export const CAUSE_TEXT: Record<Cause, string> = {
  run: 'own code', self: 'queue behind its own code', queued: 'queue behind other work', lock: 'lock wait', pool: 'pool wait', shared: 'shared work', request: 'another request', process: 'another process',
  timer: 'timer', net: 'network', fs: 'file system', db: 'database', dns: 'DNS', child: 'child process', threadpool: 'thread pool', io: 'other I/O', gc: 'garbage collection', recorder: 'perfly itself', unknown: 'unknown',
};
export function ms(us: number): string {
  const v = us / 1000, a = Math.abs(v);
  return `${a >= 100 ? Math.round(v).toLocaleString('en-US') : a >= 1 ? +v.toFixed(1) : +v.toFixed(2)} ms`;
}
/** A type name of the runtime, such as TCPWRAP or Timeout: no words for a person. */
export const RUNTIME = /^[A-Z0-9_]+$|^Timeout$|^Immediate$/;
const WAITS = new Set<Cause>(['timer', 'net', 'fs', 'db', 'dns', 'child', 'io', 'threadpool']);
const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** A function on the path of a root with all that it calls. `deep`: the function in it that has most of the time. `callers`: when several parts of the program call it, their names. */
type Part = { frame: Id; deep: Id; us: number; path: string; callers: string[]; /** Samples of the whole path: what the shares rest on. */ votes: number; /** Its time that it shares with other listed functions: they call it, or it calls them. */ parts: { frame: Id; us: number; calls: boolean }[]; /** Time that it shares with others and that is theirs, so not in `us`. `calls`: it calls the other one. */ inside: { frame: Id; us: number; calls: boolean }[] };
/** With fewer samples than this, a share says little: at 9 samples, half can be a third or two thirds. */
const FEW = 10;
type Group = { kind: Kind; key: string; /** Loop: for each root, each of its callbacks that ran late (by its run), and how long it waited behind this culprit. */ delays: Map<Id, Map<Id, Us>>; /** Loop: each wait of each root, as thread, start, end. */ wins: Map<Id, [Id, Us, Us, Id][]>; /** Steps: the root that answered each, or -1. */ ans: Map<Id, Id[]>; codes: Set<Id>; per: Map<Id, { us: number; seg: Seg }>; /** `total` by how it is known: measured, inferred, bound. */ kn: [Us, Us, Us]; total: number; set: Set<Id>; nodes: Map<Id, Id[]>; /** Many waits inside timed calls: for each root, those calls (spans). */ calls: Map<Id, Id[]>; doing: Map<Cause, number>; num: Map<Id, number[]>; /** For each waiting root: the time behind each other root. */ who: Map<Id, Map<Id, number>> };

export function findings(g: Graph, ledgers: Ledger[], replay: (c: Change[]) => Replay, opts: { /** How many findings get a replay. Default: up to 12, fewer for a large recording (about 1.2 million runs in all). */ replays?: number } = {}): Finding[] {
  const rec = g.rec, { roots, nodes, runs, samples } = rec, groups = new Map<string, Group>();
  const elapsed = (i: Id) => roots[i].t1 - roots[i].t0;
  const label = (i: Id) => i < 0 ? 'code of no request' : `${roots[i].name} #${i}`;
  const KN = { measured: 0, inferred: 1, bound: 2, none: 2 } as const;
  type Kn = [Us, Us, Us];
  /** The time of one segment, by how it is known. */
  const kn1 = (s: Seg, us = s.t1 - s.t0): Kn => { const o: Kn = [0, 0, 0]; o[KN[s.known]] = us; return o; };
  /** Adds time to a group: `kn` is that time as measured, inferred and bound parts. There is no other way to give a time, so no
   *  caller can add a number without saying how each part of it is known. `seg` is only the place to show. */
  const hit = (kind: Kind, key: string, root: Id, seg: Seg, kn: Kn): Group => {
    const us = kn[0] + kn[1] + kn[2];
    const k = `${kind}|${key}`;
    let x = groups.get(k);
    if (!x) groups.set(k, x = { kind, key: k, per: new Map(), delays: new Map(), kn: [0, 0, 0], total: 0, set: new Set(), wins: new Map(), ans: new Map(), codes: new Set(), nodes: new Map(), calls: new Map(), doing: new Map(), num: new Map(), who: new Map() });
    const p = x.per.get(root);
    if (!p) x.per.set(root, { us, seg }); else { p.us += us; if (seg.t1 - seg.t0 > p.seg.t1 - p.seg.t0) p.seg = seg; }
    for (let j = 0; j < 3; j++) x.kn[j] += kn[j];
    x.total += us;
    return x;
  };

  // Samples of each thread, to name the function that ran in a window.
  const tsAt = new Int32Array(rec.threads.length + 1);
  for (const s of samples) tsAt[s.thread + 1]++;
  for (let i = 0; i < rec.threads.length; i++) tsAt[i + 1] += tsAt[i];
  const byRoot = new Map(ledgers.map(L => [L.root, L]));
  /** The longest run of segments around s that are next to each other and pass `ok`: one wait or one stretch of code, in one piece. */
  const stretch = (root: Id, s: Seg, ok: (x: Seg) => boolean): [Us, Us] => {
    const segs = byRoot.get(root)!.segs;
    let a = segs.indexOf(s), b = a;
    while (a > 0 && ok(segs[a - 1])) a--;
    while (b < segs.length - 1 && ok(segs[b + 1])) b++;
    return [segs[a].t0, segs[b].t1];
  };
  const fkey = (n: Id) => spot(g, stackOf(g, n))?.key ?? '';
  /** The timed calls that a segment is inside (see `graph.timed`), and how much of the segment is in each. A wait is inside the call
   *  that made its node. Code is looked up in the runs that the segment stands for, also when it is the sum of many: a run is inside
   *  the call that made its node, and the run that made a call is inside from the call on, until the call gave control back. */
  const inCall = (s: Seg): [Id, Us][] => {
    if (s.via || !g.timed.size) return [];
    const code = s.cause === 'run' || s.cause === 'self' || s.cause === 'recorder', whole = (n: Id): [Id, Us][] => { const c = n >= 0 ? g.callOf[n] : -1; return c >= 0 && rec.spans[c].t1 > s.t0 ? [[c, Math.min(s.t1, rec.spans[c].t1) - s.t0]] : []; };
    if (!code) return WAITS.has(s.cause) ? whole(s.node) : [];
    if (s.thread < 0) return whole(s.by.node);
    const { per, all } = split(s.thread, s.by.root, ...s.span ?? [s.t0, s.t1 + (s.ours ?? 0)], s.cause === 'recorder');
    return all > 0 ? [...per].map(([c, us]) => [c, (s.t1 - s.t0) * us / all]) : whole(s.by.node);
  };
  /** The runs of a root on a thread from a to b: how long they took, and how much of that is inside each timed call. The rest is the program's own code. */
  const split = (th: Id, root: Id, a: Us, b: Us, recorder: boolean) => {
    const per = new Map<Id, Us>(); let all = 0;
    // The recorder's own work is a segment of its own, so code is the time without it.
    const took = (x: Us, y: Us) => { const o = recorderIn(rec, th, x, y); return recorder ? o : y - x - o; }, add = (c: Id, x: Us, y: Us) => { if (y > x) per.set(c, (per.get(c) ?? 0) + took(x, y)); };
    for (let i = runAfter(g, th, a); i < g.trAt[th + 1] && runs[i].t0 < b; i++) {
      const r = runs[i], x = Math.max(r.t0, a), y = Math.min(r.t1, b), c = g.callOf[r.node];
      if (y <= x || nodes[r.node].root !== root) continue;
      all += took(x, y);
      if (c >= 0 && rec.spans[c].t1 > x) { add(c, x, Math.min(y, rec.spans[c].t1)); continue; }
      const l = g.callsBy.get(r.node); if (!l) continue;
      let lo = 0, hi = l.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (rec.spans[l[m]].t0 + g.timed.get(l[m])!.own <= x) lo = m + 1; else hi = m; }
      for (let end = x; lo < l.length && rec.spans[l[lo]].t0 < y; lo++) { const t = rec.spans[l[lo]].t0, z = Math.min(y, t + g.timed.get(l[lo])!.own); add(l[lo], Math.max(end, t), z); end = Math.max(end, z); }
    }
    return { per, all };
  };
  /** What a timed call is, such as `readFile`. */
  const api = (c: Id) => rec.spans[c].name.split(' ')[0].split('/').pop()!;
  const callKeys = new Map<string, string>();
  let same: Map<string, Id[]> | undefined;
  /** The timed calls of each root from each place. */
  const sameCalls = () => { if (!same) { same = new Map(); for (const c of g.timed.keys()) { const k = `${rec.spans[c].root}|${callKey(c)}`, l = same.get(k); if (l) l.push(c); else same.set(k, [c]); } } return same; };
  /** The frame of the user's code that made a call, at the line of the call. */
  const lineOf = (c: Id) => { const st = rec.stacks[rec.spans[c].stack ?? -1] ?? []; for (let j = st.length - 1; j >= 0; j--) if (rec.frames[st[j]].kind === 'own') return st[j]; return -1; };
  /** Calls of one kind from one line of the user's code are one group. The key has no line number, so that it stays the same when
   *  the code moves: a second line of the same function is `#2`. */
  const callKey = (c: Id) => {
    if (!callKeys.size) {
      const lines = new Map<string, Set<number>>(), of = (c: Id) => { const sp = rec.spans[c], fs = sp.attrs.io === 'fs' ? api(c) : ''; return `${sp.attrs.io}|call ${fs}|${sp.stack !== undefined ? spot(g, sp.stack, true)?.key ?? '' : ''}`; }, line = (c: Id) => rec.frames[lineOf(c)]?.line ?? 0, at = new Map<string, [string, number]>();
      for (const c of g.timed.keys()) { const id = idOf(c); if (at.has(id)) continue; const k = of(c), n = line(c); at.set(id, [k, n]); (lines.get(k) ?? lines.set(k, new Set()).get(k)!).add(n); }
      for (const [id, [k, n]] of at) { const j = [...lines.get(k)!].sort((a, b) => a - b).indexOf(n); callKeys.set(id, j ? `${k}#${j + 1}` : k); }
    }
    return callKeys.get(idOf(c))!;
  };
  const idOf = (c: Id) => { const sp = rec.spans[c]; return `${sp.attrs.io}|${sp.attrs.io === 'fs' ? api(c) : ''}|${sp.stack ?? -1}`; };
  /** For each root, the timed calls that have a finding: their steps are not own code. */
  const found = new Map<Id, Id[]>();
  const rkey = (r: Id) => `${g.resources[r].kind} ${g.resources[r].name}`;
  const topFn = (th: Id, t0: Us, t1: Us): { frame: Id; text: string; us: number } | undefined => {
    if (th < 0) return undefined;
    let lo = tsAt[th], hi = tsAt[th + 1];
    while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].t <= t0) lo = m + 1; else hi = m; }
    const sum = new Map<string, { frame: Id; text: string; us: number }>();
    for (; lo < tsAt[th + 1] && samples[lo].t - samples[lo].us < t1; lo++) {
      const f = offCpu(rec, samples[lo].stack) ? undefined : spot(g, samples[lo].stack), us = Math.min(samples[lo].t, t1) - Math.max(samples[lo].t - samples[lo].us, t0);
      if (f) { const x = sum.get(f.text); if (x) x.us += us; else sum.set(f.text, { ...f, us }); }
    }
    let best: { frame: Id; text: string; us: number } | undefined;
    for (const x of sum.values()) if (!best || x.us > best.us) best = x;
    return best;
  };
  /** Own code on the path of one root, by the user's function that samples show. Each entry is a function with all that it calls.
   *  From the top of the stacks, go down while one function has most of the time. Where the time splits, the function that holds all
   *  the parts is an entry, with its parts under it, unless it is nearly the whole program or one part is nearly all of it. Then each part is an entry. When the parts spend their time in one
   *  function that they all call, that function is the entry in place of them.
   *  A helper that several functions call gives way to its caller. */
  const paths = new Map<string, Part>();
  const byFunction = (L: Ledger, inCalls: (s: Seg) => Us): Part[] => {
    if (!samples.length) return [];
    const frame = [-1], parent: number[] = [-1], incl = [0], kids: number[][] = [[]], at = new Map<string, number>(), all = new Map<Id, number>(), seen = new Set<Id>(); let votes = 0;
    for (const s of L.segs) {
      if ((s.cause !== 'run' && s.cause !== 'self') || s.via || s.thread < 0) continue;
      const mine = 1 - Math.min(1, inCalls(s) / Math.max(1, s.t1 - s.t0));
      if (!mine) continue;
      // Time behind the root's own callbacks is its code too. A segment that is the sum of many runs has only the part of them that the ledger gives it.
      const wins = s.span ? ranIn(g, s.thread, s.by.root, ...s.span) : [{ t0: s.t0, t1: s.t1 + (s.ours ?? 0) }], ran = wins.reduce((a, w) => a + w.t1 - w.t0, 0), part = mine * (s.span && ran ? Math.min(1, (s.t1 - s.t0) / ran) : 1);
      for (const { t0, t1: end } of wins) {
        let lo = tsAt[s.thread], hi = tsAt[s.thread + 1];
        while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].t <= t0) lo = m + 1; else hi = m; }
        for (; lo < tsAt[s.thread + 1] && samples[lo].t - samples[lo].us < end; lo++) {
          if (offCpu(rec, samples[lo].stack) || (mains.has(L.root) && loadsMain(g, samples[lo].stack) >= 0)) continue;
          const us = part * (Math.min(samples[lo].t, end) - Math.max(samples[lo].t - samples[lo].us, t0));
          let v = 0;
          votes++; incl[0] += us;
          const st = rec.stacks[samples[lo].stack] ?? [];
          seen.clear();
          for (const x of st) if (rec.frames[x].kind === 'own' && !seen.has(g.fn[x])) { seen.add(g.fn[x]); all.set(g.fn[x], (all.get(g.fn[x]) ?? 0) + us); }
          for (const x of st) {
            const f = g.fn[x];
            if (rec.frames[x].kind !== 'own' || frame[v] === f) continue;
            const k = `${v}|${f}`;
            let c = at.get(k);
            if (c === undefined) { c = frame.push(f) - 1; parent.push(v); incl.push(0); kids.push([]); kids[v].push(c); at.set(k, c); }
            incl[c] += us; v = c;
          }
        }
      }
    }
    const T = incl[0], out: Part[] = []; // sampled time only: time with no sample is not shared out
    /** Adds the function at h. Its time is all of the function, from any caller. */
    const add = (h: number, deep: Id, callers: string[] = []) => {
      if (h <= 0 || out.some(o => o.frame === frame[h])) return;
      const path: string[] = [];
      for (let k = h; k > 0 && path.length < 3; k = parent[k]) path.unshift(rec.frames[frame[k]].name);
      out.push({ frame: frame[h], deep, us: all.get(frame[h])!, path: callers.length ? '' : path.join(' → '), callers, votes, parts: [], inside: [] });
    };
    /** The function in which most of the time of two or more of these parts is: the outermost one, and the parts that call it. */
    const shared = (parts: number[]): { v: number; us: number; from: number[] } | undefined => {
      const by = new Map<Id, { v: number; us: number; from: number[] }>();
      for (const p of parts) {
        const open = (v: number, above: Set<Id>) => {
          for (const c of kids[v]) {
            const f = frame[c], x = by.get(f) ?? by.set(f, { v: c, us: 0, from: [] }).get(f)!;
            if (!above.has(f)) { x.us += incl[c]; if (!x.from.includes(p)) x.from.push(p); if (incl[c] > incl[x.v]) x.v = c; }
            open(c, new Set(above).add(f));
          }
        };
        open(p, new Set([frame[p]]));
      }
      const sum = parts.reduce((a, c) => a + incl[c], 0);
      let best: { v: number; us: number; from: number[] } | undefined;
      for (const x of by.values()) if (x.from.length >= 2 && x.us >= 0.8 * sum && (!best || x.us > best.us)) best = x;
      return best;
    };
    const walk = (v: number, head: number) => {
      const dom = kids[v].find(c => incl[c] >= 0.8 * incl[v]), sig = kids[v].filter(c => incl[c] >= 0.05 * T);
      if (dom !== undefined) return walk(dom, head);
      if (sig.length >= 2 && sig.reduce((a, c) => a + incl[c], 0) >= 0.6 * incl[v]) {
        const h = head >= 0 ? head : v, one = shared(sig);
        if (h > 0 && incl[h] < WHOLE * T && (one?.us ?? Math.max(...sig.map(c => incl[c]))) < 0.8 * incl[h]) add(h, frame[v]);
        if (one) add(one.v, frame[one.v], one.from.map(c => fnName(rec, frame[c]))); else for (const c of sig) walk(c, c);
        return;
      }
      let h = head >= 0 ? head : v;
      while (head < 0 && parent[h] > 0 && (g.callers.get(frame[h])?.size ?? 0) >= 2) h = parent[h];
      add(h, frame[v]);
    };
    if (T > 0) walk(0, -1);
    // No time is in two findings. Of the listed functions on a stack, the one with the most time has it, and the others are parts of that one there.
    // A function that is nearly all of a larger one is listed in place of it.
    // All that is said of a finding comes from the stacks that it has, not from all stacks of its function.
    // `fns` has each function once, to divide the time. `at` is the place in the call tree, which keeps the repeats of a recursive call.
    type Stack = { fns: Id[]; us: Us; at: number };
    const on: Stack[] = [], among = new Set(out.map(p => p.frame));
    const down = (v: number, above: Id[]) => {
      const f = frame[v], fns = f < 0 || above.includes(f) ? above : [...above, f], us = incl[v] - kids[v].reduce((a, c) => a + incl[c], 0);
      if (us > 0 && fns.some(x => among.has(x))) on.push({ fns, us, at: v });
      for (const c of kids[v]) down(c, fns);
    };
    down(0, []); out.sort((a, b) => b.us - a.us);
    const both = (a: Part, b: Part) => on.reduce((s, x) => x.fns.includes(a.frame) && x.fns.includes(b.frame) ? s + x.us : s, 0);
    const top = out.filter((p, i) => !out.slice(i + 1).some(q => both(p, q) >= 0.8 * p.us)), has = new Map(top.map(p => [p, [] as Stack[]]));
    for (const x of on) { const p = top.find(p => x.fns.includes(p.frame)); if (p) has.get(p)!.push(x); }
    for (const p of top) {
      let l = has.get(p)!; p.us = l.reduce((s, x) => s + x.us, 0);
      const others = new Map<string, { frame: Id; us: Us; calls: boolean }>(), before = (x: Stack) => x.fns.slice(0, x.fns.indexOf(p.frame) + 1);
      for (const x of l) for (const q of top) if (q !== p && x.fns.includes(q.frame)) {
        const calls = x.fns.indexOf(q.frame) < x.fns.indexOf(p.frame), k = `${q.frame}|${calls}`; (others.get(k) ?? others.set(k, { frame: q.frame, us: 0, calls }).get(k)!).us += x.us;
      }
      p.parts = [...others.values()].filter(x => x.us >= 0.05 * p.us).sort((a, b) => b.us - a.us);
      p.callers = p.callers.filter(c => l.some(x => before(x).some(f => fnName(rec, f) === c)));
      // How the calls come to it, and the function below it that has most of the time.
      const ways = new Map<string, Us>();
      for (const x of l) {
        const way: string[] = []; let h = 0;
        for (let k = x.at; k > 0; k = parent[k]) if (frame[k] === p.frame) h = k; // its first call on this stack
        for (; h > 0 && way.length < 3; h = parent[h]) way.unshift(fnName(rec, frame[h]));
        const k = way.join(' → '); ways.set(k, (ways.get(k) ?? 0) + x.us);
      }
      p.path = p.callers.length ? '' : [...ways].find(x => x[1] >= 0.8 * p.us)?.[0] ?? '';
      p.deep = p.frame;
      for (let d = 1; ; d++) {
        const by = new Map<Id, Us>(); for (const x of l) { const f = x.fns[x.fns.indexOf(p.frame) + d]; if (f !== undefined) by.set(f, (by.get(f) ?? 0) + x.us); }
        const most = [...by].find(x => x[1] >= 0.8 * p.us)?.[0]; if (most === undefined) break;
        p.deep = most; l = l.filter(x => x.fns[x.fns.indexOf(p.frame) + d] === most);
      }
    }
    for (const p of top) p.inside = top.flatMap(q => q.parts.filter(x => x.frame === p.frame).map(x => ({ frame: q.frame, us: x.us, calls: x.calls })));
    return top.sort((a, b) => b.us - a.us);
  };
  /** The sampled time of one function, with what it calls, on the path between two times. */
  const timeIn = (L: Ledger, fn: Id, from: Us, to: Us, guess = false): Us => {
    let us = 0;
    for (const s of L.segs) {
      const a = Math.max(s.t0, from), b = Math.min(s.t1, to); if (s.cause !== 'run' || s.via || s.thread < 0 || b <= a || (guess && !s.guess)) continue;
      let lo = tsAt[s.thread], hi = tsAt[s.thread + 1]; while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].t <= a) lo = m + 1; else hi = m; }
      for (; lo < tsAt[s.thread + 1] && samples[lo].t - samples[lo].us < b; lo++) if (rec.stacks[samples[lo].stack]?.some(x => g.fn[x] === fn)) us += Math.min(samples[lo].t, b) - Math.max(samples[lo].t - samples[lo].us, a);
    }
    return us;
  };
  /** The library that takes most of the CPU on the path of a native program, when its own functions do not: its file, its time, and its function with the most time that has a name. */
  const library = (L: Ledger): { file: string; us: Us; fn: string; fnUs: Us; all: Us } | undefined => {
    const files = new Map<string, { us: Us; fns: Map<string, Us> }>(); let all = 0;
    for (const s of L.segs) {
      if (s.cause !== 'run' || s.via || s.thread < 0 || rec.threads[s.thread].runtime !== 'native') continue;
      let lo = tsAt[s.thread], hi = tsAt[s.thread + 1];
      while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].t <= s.t0) lo = m + 1; else hi = m; }
      for (; lo < tsAt[s.thread + 1] && samples[lo].t - samples[lo].us < s.t1; lo++) {
        if (offCpu(rec, samples[lo].stack)) continue;
        const us = Math.min(samples[lo].t, s.t1) - Math.max(samples[lo].t - samples[lo].us, s.t0), st = rec.stacks[samples[lo].stack] ?? [];
        all += us;
        const x = st.findLast(i => rec.frames[i].kind !== 'sys'), f = x === undefined ? undefined : rec.frames[x];
        if (f?.kind !== 'lib') continue;
        const e = files.get(f.file) ?? { us: 0, fns: new Map() }; e.us += us; files.set(f.file, e);
        if (!f.name.startsWith('0x')) e.fns.set(f.name, (e.fns.get(f.name) ?? 0) + us);
      }
    }
    const [file, e] = [...files].sort((a, b) => b[1].us - a[1].us)[0] ?? [], [fn, fnUs] = [...e?.fns ?? []].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
    return file && e!.us >= 0.5 * all ? { file, us: e!.us, fn, fnUs, all } : undefined;
  };
  /** The run that began a wait, and the run that began that one: `Promise.all` starts each branch in one run, `asyncio.gather` in one run each. */
  const began = (n: Id): Id[] => { const c = nodes[n].creator, r = runHolding(g, c, nodes[n].init), up = c >= 0 ? runHolding(g, nodes[c].creator, nodes[c].init) : -1; return [r, up].filter(x => x >= 0); };
  const where = (n: Id) => placeOf(g, n);
  const mid = (t: string) => t.length <= 120 ? t : `${t.slice(0, 70)} … ${t.slice(-45)}`; // a long command or path keeps its two ends
  /** A wait of a native program: a thread does no work in it, and not only the request. */
  const ranOn = (s: Seg) => { const r = firstRun(g, s.node); return r >= 0 ? rec.threads[runs[r].thread]?.runtime : undefined; }, native = (s: Seg) => ranOn(s) === 'native', inPython = (s: Seg) => ranOn(s) === 'python';
  const call = (s: Seg) => native(s) && s.cause === 'io' ? 'wait' : `${CAUSE_TEXT[s.cause]} call`;
  const what = (n: Id) => mid((g.spanOf.has(n) ? rec.spans[g.spanOf.get(n)!].name : '') || nodes[n].io?.detail || '') || where(n) || (RUNTIME.test(nodes[n].type) ? `a ${CAUSE_TEXT[waitCause(g, n)]} call with no name` : nodes[n].type);
  /** What a recorded root that answered a call did, in a few words. */
  const inside = (k: Id): string => {
    const L = byRoot.get(k), top = L ? Object.entries(L.totals).sort((a, b) => b[1]! - a[1]!).slice(0, 3).filter(([, us]) => us! >= 0.1 * (L.t1 - L.t0)) : [];
    return top.length ? ` Inside, ${label(k)} spent ${top.map(([c, us]) => `${ms(us!)} in ${CAUSE_TEXT[c as Cause]}`).join(', ')}.` : '';
  };

  /** Which of the functions of one name in one file this is, in the order of the source: 1, 2 and so on. */
  const nth = new Map<Id, number>(), named = new Map<string, Id[]>();
  for (const f of new Set(g.fn)) if (f >= 0 && rec.frames[f].kind === 'own') { const k = frameKey(rec, f), l = named.get(k); if (l) l.push(f); else named.set(k, [f]); }
  for (const l of named.values()) l.sort((a, b) => rec.frames[a].line - rec.frames[b].line || (rec.frames[a].col ?? 0) - (rec.frames[b].col ?? 0)).forEach((f, k) => nth.set(f, k + 1));

  // The command root of a server lasts as long as the server. When the recording has requests, clicks or jobs, they are the subject.
  const pid = roots.map(r => { const x = r.first >= 0 ? firstRun(g, r.first) : -1; return x < 0 ? -1 : rec.threads[runs[x].thread].pid; }), busy = new Set(roots.flatMap((r, i) => r.kind === 'command' ? [] : [pid[i]]));
  const pidOf = (i: Id) => pid[i] < 0 ? undefined : pid[i] as number, first = new Map<number, Id>(); roots.forEach((r, i) => { if (r.kind === 'command' && pid[i] >= 0 && !first.has(pid[i]!)) first.set(pid[i]!, i); });
  /** What each process loaded again of its parent's main file. Its time has one finding, and is in no other. */
  const base = (f: string) => f.split(/[\\/]/).pop()!, byFile = new Map<string, Load[]>();
  for (const l of loads(g, p => first.get(p), byRoot)) if (byRoot.has(l.root)) { const k = `${base(l.file)}|${roots[l.root].name}`; byFile.set(k, [...byFile.get(k) ?? [], l]); }
  for (const [k, l] of byFile) if (l.reduce((u, x) => u + x.t1 - x.t0, 0) < 20_000) byFile.delete(k); // too short for a finding, so the time stays where it is
  const mains = new Map<Id, Load>([...byFile.values()].flat().map(l => [l.root, l])), loadsOf = (p: Id) => union((g.kids.get(p) ?? []).flatMap(k => mains.has(k) ? [[mains.get(k)!.t0, mains.get(k)!.t1] as [Us, Us]] : [])), { needless: idle, helpers } = needless(g, byRoot, pidOf), again = (n: Id) => n >= 0 && loadsMain(g, nodes[n].stack) >= 0;
  /** What each process waited for while it loaded that file. */ const alsoWaited = new Map<Id, Map<string, Us>>();
  const server = (i: Id) => roots[i].kind === 'command' && (busy.has(pid[i]) || (pid[i] < 0 && busy.size > 0));
  for (const L of ledgers) {
    const i = L.root, E = L.t1 - L.t0, name = roots[i].name;
    if (L.open || E <= 0 || server(i)) continue;
    let longest: Seg | undefined;
    const waits: Seg[] = [], taken = new Set<Id>(), loops = new Map<string, { us: number; nodes: Map<Id, number>; seg: Seg; most: number; kn: [Us, Us, Us]; /** For input from another process. */ input: boolean; /** While processes that it started worked, while its parent ran its own code, and while one of the two was so. */ kids: Us; boss: Us; told: Us; /** What `main-again` has of these waits. */ cut: Us }>(), pipes = new Map<number, { us: number; kn: Kn; seg: Seg; nodes: Set<Id> }>();
    // What explains a wait: processes that it started and that work. For input from another process also a parent that runs its own code.
    const load = loadsOf(i), up = roots[i].kind === 'command' ? byRoot.get(roots[i].parent ?? -1) : undefined, helped = helpers(i), ran = up ? union(up.segs.flatMap(y => y.cause === 'run' || y.cause === 'self' ? [[y.t0, y.t1] as [Us, Us]] : [])) : [];
    const explain = (input: boolean) => { const cut = input ? union([...load, ...idle(i)].map(([a, b]) => [a, b] as [Us, Us])) : load, boss = input ? less(ran, cut) : [], kids = less(helped, cut); return { cut, kids, boss, told: union([...kids, ...boss].map(([a, b]) => [a, b] as [Us, Us])) }; }, plain = explain(false), fed = explain(true);
    /** One node for all the waits for one child. */
    const one = (n: Id): Id => { const c = nodes[n]?.io?.child, m = c === undefined ? undefined : pipes.get(c); return m ? m.nodes.values().next().value! : n; };
    // Time of the path inside timed calls, by the place that calls. `code`: the part that is runs. `ours`: the recorder's own work there, which is not in `us`. `each`: the time inside each call.
    const inside = new Map<string, { us: Us; waited: Us; code: Us; ours: Us; each: Map<Id, Us>; nodes: Set<Id>; seg: Seg; kn: Kn }>(), segIn = new Map<Seg, [string, Us][]>();
    for (const s of L.segs) {
      if (s.cause === 'process') continue; // a message from another process: see `workers`
      const wait = WAITS.has(s.cause) && s.by.resource < 0, parts = s.root === i && s.cause !== 'queued' && s.by.resource < 0 ? inCall(s) : [];
      for (const [call, in1] of parts) if (in1 > 0) {
        const k = callKey(call), m = inside.get(k) ?? inside.set(k, { us: 0, waited: 0, code: 0, ours: 0, each: new Map(), nodes: new Set(), seg: s, kn: [0, 0, 0] }).get(k)!;
        if (s.cause === 'recorder') { m.ours += in1; continue; }
        m.us += in1; m.kn[KN[s.known]] += in1; m.each.set(call, (m.each.get(call) ?? 0) + in1); segIn.set(s, [...segIn.get(s) ?? [], [k, in1]]);
        if (wait) { m.waited += in1; m.nodes.add(s.node); if (s.t1 - s.t0 > m.seg.t1 - m.seg.t0 || !WAITS.has(m.seg.cause)) m.seg = s; } else if (s.cause === 'run' || s.cause === 'self') m.code += in1;
      }
      if (s.via) {
        const x = hit(s.cause === 'lock' ? 'lock-wait' : s.cause === 'pool' ? 'pool-wait' : 'other-root', s.by.resource >= 0 ? rkey(s.by.resource) : `${s.cause}|${roots[s.via.root].name}`, i, s, kn1(s));
        x.set.add(s.via.root); x.doing.set(s.doing!, (x.doing.get(s.doing!) ?? 0) + s.t1 - s.t0);
      } else if (s.cause === 'queued') {
        if (s.by.node < 0 || s.by.root === i) continue;
        // Code of no request is one finding, whatever function it is: the functions are its breakdown.
        const x = hit('loop-blocked', s.by.root >= 0 ? roots[s.by.root].name : '|code of no request', i, s, kn1(s)), w = x.who.get(i) ?? x.who.set(i, new Map()).get(i)!;
        w.set(s.by.root, (w.get(s.by.root) ?? 0) + s.t1 - s.t0);
        if (s.by.root >= 0) x.set.add(s.by.root); else x.codes.add(s.by.node);
        // One wait is one callback of the victim that ran late: its run that came after this time in the queue.
        let late = -1 - s.node;
        for (let j = g.nrAt[s.node]; j < g.nrAt[s.node + 1]; j++) if (runs[g.nr[j]].t0 >= s.t1) { late = g.nr[j]; break; }
        const dl = x.delays.get(i) ?? x.delays.set(i, new Map()).get(i)!;
        dl.set(late, (dl.get(late) ?? 0) + s.t1 - s.t0);
        // The culprit's runs that this time stands for, each as it is: thread, start, end, and its chain of runs. Never a stretch
        // from the first to the last: other code runs between them.
        const l = x.wins.get(i) ?? x.wins.set(i, []).get(i)!, ran = ranIn(g, s.thread, s.by.root, s.span?.[0] ?? s.t0, s.span?.[1] ?? s.t1);
        if (ran.length) for (const y of ran) l.push([s.thread, y.t0, y.t1, y.chain]); else l.push([s.thread, s.t0, s.t1, -1 - l.length]);
      } else if (s.cause === 'lock' || s.cause === 'pool') { if (s.by.root >= 0) hit(`${s.cause}-wait`, rkey(s.by.resource), i, s, kn1(s)).set.add(s.by.root); else hit(`${s.cause}-wait`, rkey(s.by.resource), i, s, kn1(s)); }
      else if (s.cause === 'threadpool' && s.by.resource >= 0) hit('threadpool-queue', rkey(s.by.resource), i, s, kn1(s));
      else if (s.cause === 'gc' && mains.has(i) && s.t0 >= mains.get(i)!.t0 && s.t1 <= mains.get(i)!.t1) { /* a part of the load: see `mains` */ }
      else if (s.cause === 'gc') hit('gc', '', i, s, kn1(s));
      else if (s.cause === 'unknown') hit('unknown', name, i, s, kn1(s));
      else if (s.cause === 'run' && s.root === i) { /* the longest: below, when the calls are known */ }
      else if (WAITS.has(s.cause) && s.root === i && s.by.resource < 0) {
        if (mains.has(i) && again(s.node)) { const k = what(s.node), m = alsoWaited.get(i) ?? alsoWaited.set(i, new Map()).get(i)!; m.set(k, (m.get(k) ?? 0) + s.t1 - s.t0); continue; }
        const input = s.cause === 'io' && forInput(nodes[s.node]?.io?.detail), why = input ? fed : plain, needed = s.cause === 'io' || s.cause === 'child' ? s.t1 - s.t0 - within(why.cut, s.t0, s.t1) : s.t1 - s.t0;
        if (needed < 0.1 * (s.t1 - s.t0)) continue; // it is in `main-again`, or nobody waits for this process then
        const c = nodes[s.node]?.io?.child;
        if (c !== undefined) { // waits for the output or the end of one child: one wait for that child, in parts
          const d = needed, m = pipes.get(c) ?? pipes.set(c, { us: 0, kn: [0, 0, 0], seg: s, nodes: new Set() }).get(c)!;
          m.us += d; m.kn[KN[s.known]] += d; m.nodes.add(s.node); if (d > m.seg.t1 - m.seg.t0) m.seg = s;
        }
        const w = waits[waits.length - 1];
        if (input) { /* another process ends it: no step of this one */ } else if (w && w.node === s.node && w.t1 === s.t0) w.t1 = s.t1; else waits.push({ ...s }); // a wait and its late end are one wait
        const k = `${s.cause}|${fkey(s.node)}${input ? '|input' : ''}`, m = loops.get(k) ?? loops.set(k, { us: 0, nodes: new Map(), seg: s, most: 0, kn: [0, 0, 0] as [Us, Us, Us], input, kids: 0, boss: 0, told: 0, cut: 0 }).get(k)!;
        const d = Math.max(0, needed - s.stall), mine = (m.nodes.get(one(s.node)) ?? 0) + d; // not the part that may be time in the queue of a busy loop
        m.us += d; m.kn[KN[s.known]] += d; m.nodes.set(one(s.node), mine); m.cut += s.t1 - s.t0 - needed;
        if (s.cause === 'io') { m.kids += within(why.kids, s.t0, s.t1); m.boss += within(why.boss, s.t0, s.t1); m.told += Math.min(d, within(why.told, s.t0, s.t1)); }
        if (mine > m.most) { m.most = mine; m.seg = s; }
      }
    }
    // One call for each item, where the recorder timed the call: `readFile` is four waits and many steps of the runtime, and all of
    // them are the call. The time of the path inside the calls is one finding, and it is not own code of the program.
    const called = new Set<string>();
    let callCode = 0;
    for (const [k, m] of inside) if (m.each.size >= 8 && m.nodes.size > 0 && m.us >= Math.max(5000, 0.05 * E)) {
      const x = hit('many-waits', `${name}|${k}`, i, m.seg, m.kn);
      // The fix is for every such call of the request, also those that the path did not wait for: side by side, another one is last.
      const cs = sameCalls().get(`${i}|${k}`)!; x.calls.set(i, cs); found.set(i, [...found.get(i) ?? [], ...cs]); x.nodes.set(i, [...m.nodes]); x.num.set(i, [m.waited, m.each.size, m.ours]);
      called.add(k); callCode += m.code; for (const n of m.nodes) taken.add(n);
    }
    // The same wait from one place, many times: a yield in a loop, or one call for each item.
    for (const [k, m] of loops) {
      let us = m.us;
      for (const [n, d] of m.nodes) if (taken.has(n)) { us -= d; m.nodes.delete(n); }
      if (m.nodes.size < 8 && !(m.input && us >= 0.5 * E) || us < Math.max(5000, 0.05 * E)) continue;
      // What explains most of it is a part of the key: two requests with the same wait can have it for different reasons.
      const told = m.told * us / m.us, form = told >= 0.5 * us ? m.kids >= m.boss ? 1 : 2 : m.input ? 3 : 0, x = hit('many-waits', `${name}|${k}${['', '|kids', '|parent', ''][form]}`, i, m.seg, m.kn.map(v => v * us / m.us) as Kn);
      x.nodes.set(i, [...m.nodes.keys()]); x.num.set(i, [m.most, form, told, m.cut]); for (const n of m.nodes.keys()) taken.add(n);
    }
    for (const m of pipes.values()) if (m.us >= Math.max(2000, 0.5 * E)) { for (const n of m.nodes) taken.add(n); hit('slow-wait', `${name}|pipe|${nodes[m.seg.node].io!.detail.replace(/\d+/g, '?')}|${fkey(m.seg.node)}`, i, m.seg, m.kn).nodes.set(i, [m.seg.node, ...[...m.nodes].filter(n => n !== m.seg.node)]); }
    /** How much of a segment is inside a call of a finding above. */
    const inCalls = (y: Seg) => { let us = 0; for (const [k, d] of segIn.get(y) ?? []) if (called.has(k)) us += d; return us; };
    for (const y of L.segs) if (y.cause === 'run' && !y.via && y.root === i && inCalls(y) < 0.5 * (y.t1 - y.t0) && (!longest || y.t1 - y.t0 > longest.t1 - longest.t0)) longest = y;
    const loaded = mains.get(i), reload = loaded ? L.segs.reduce((u, y) => u + ((y.cause === 'run' && !y.via) || y.cause === 'self' ? Math.max(0, Math.min(y.t1, loaded.t1) - Math.max(y.t0, loaded.t0)) : 0), 0) : 0;
    const ownUs = L.cpuOnPath + (L.totals.self ?? 0) - callCode - reload, ownKn: Kn = [0, 0, 0];
    // Its own code is its runs on the path and the time behind its own callbacks: each as the ledger knows it. Samples only divide it.
    for (const y of L.segs) if ((y.cause === 'run' && !y.via) || y.cause === 'self') ownKn[KN[y.known]] += y.t1 - y.t0 - inCalls(y);
    const ownAll = Math.max(1, ownKn[0] + ownKn[1] + ownKn[2]);
    if (longest && ownUs >= 2000 && ownUs >= 0.25 * E) {
      const fns = byFunction(L, inCalls).filter(f => f.us >= Math.max(2000, 0.05 * E)).slice(0, 3);
      for (const f of fns) { const k = nth.get(f.frame) ?? 1, x = hit('own-code', `${name}|${frameKey(rec, f.frame)}${k > 1 ? ` ${k}` : ''}`, i, longest, [0, f.us * (ownKn[0] + ownKn[1]) / ownAll, f.us * ownKn[2] / ownAll]); x.num.set(i, [f.frame, f.deep, ownUs]); paths.set(`${i}|${f.frame}`, f); }
      if (!fns.length) hit('own-code', name, i, longest, [ownUs * ownKn[0] / ownAll, ownUs * ownKn[1] / ownAll, ownUs * ownKn[2] / ownAll]);
    }

    // Waits that ran one after the other: each began when the one before was done.
    let chain: Seg[] = [], best: Seg[] = [], bestUs = 0;
    const close = () => { const d = chain.map(s => s.t1 - s.t0), us = d.reduce((a, b) => a + b, 0) - Math.max(0, ...d); if (chain.length > 1 && us > bestUs) { best = chain; bestUs = us; } };
    for (const s of waits) {
      const a = chain[chain.length - 1];
      if (s.t1 - s.t0 < 1000 || taken.has(s.node) || nodes[s.node].type === 'frame') continue; // the wait for the browser's next frame is not a step
      if (a && a.node !== s.node && one(a.node) === one(s.node)) continue; // the next answer of the same child is not another step
      if (a && s.node !== a.node && nodes[s.node].init >= a.t1 && s.t0 - a.t1 <= Math.max(500, 0.2 * Math.min(s.t1 - s.t0, a.t1 - a.t0))) chain.push(s);
      else { close(); chain = [s]; }
    }
    close();
    if (bestUs >= Math.max(1000, 0.05 * E)) {
      const top1 = best.reduce((a, b) => b.t1 - b.t0 > a.t1 - a.t0 ? b : a);
      const x = hit('serial-awaits', `${name}|${best.map(s => fkey(s.node)).join()}`, i, top1, best.reduce<Kn>((o, y) => { if (y !== top1) o[KN[y.known]] += y.t1 - y.t0; return o; }, [0, 0, 0]));
      x.nodes.set(i, best.map(s => s.node)); x.num.set(i, best.map(s => s.t1 - s.t0)); x.ans.set(i, best.map(s => s.inside ?? -1));
      for (const s of best) taken.add(s.node);
    }
    // One branch of a fan-out that the others wait for: work off the path, made in the same run, that was done much sooner.
    for (const s of waits) {
      const nd = nodes[s.node], mine = began(s.node), d = s.t1 - s.t0;
      if (!mine.length || d < 1000 || !L.off.length) continue;
      const sibs = L.off.filter(o => o.slack >= 0 && o.t1 >= 0 && nodes[o.node].init <= nd.init + 0.1 * d && began(o.node).some(r => mine.includes(r)));
      const next = Math.max(0, ...sibs.map(o => o.t1 - o.t0));
      if (!sibs.length || taken.has(s.node) || d < 2 * next || d - next < Math.max(1000, 0.05 * E) || taken.has(s.node)) continue;
      const x = hit('slow-branch', `${name}|${fkey(s.node)}`, i, s, s.known === 'bound' ? [0, 0, d - next] : [0, d - next, 0]);
      x.nodes.set(i, [s.node]); x.num.set(i, [d, next, sibs.length]); x.ans.set(i, [s.inside ?? -1]); taken.add(s.node);
    }
    // A call that a recorded root answered is not a finding of the caller: the cause is in that root, and its own findings say it.
    for (const s of waits) if ((s.cause !== 'timer' || native(s)) && s.inside === undefined && !taken.has(s.node) && s.t1 - s.t0 >= Math.max(2000, 0.5 * E)) {
      // One call can be several nodes, such as a child process and its pipes: I/O of the same kind that the same run began. A run
      // that began two child processes began two calls: each process node starts a new one, and its pipes come after it.
      const nd = nodes[s.node], run = runHolding(g, nd.creator, nd.init), all = [s.node];
      for (let k = g.rnAt[i]; k < g.rnAt[i + 1]; k++) { const m = g.rn[k]; if (m !== s.node && nodes[m].io?.kind === nd.io?.kind && nodes[m].creator === nd.creator && firstRun(g, m) >= 0 && runHolding(g, nd.creator, nodes[m].init) === run) all.push(m); }
      all.sort((a, b) => nodes[a].init - nodes[b].init || a - b);
      const lead = (m: Id) => nodes[m].type === 'PROCESSWRAP', at = all.indexOf(s.node);
      let lo = 0, hi = all.length;
      if (all.filter(lead).length > 1) { for (lo = at; lo > 0 && !lead(all[lo]); lo--); for (hi = at + 1; hi < all.length && !lead(all[hi]); hi++); }
      const mates = [s.node, ...all.slice(lo, hi).filter(m => m !== s.node)];
      hit('slow-wait', `${name}|${s.cause}|${(nodes[s.node].io?.detail ?? '').replace(/\d+|'[^']*'|"[^"]*"/g, '?')}|${fkey(s.node)}`, i, s, kn1(s)).nodes.set(i, mates);
    }
  }

  // A request that was at the server before the server could read it: its caller is recorded, and the server's loop ran other code
  // between the call and the start of the request. The server's own time for the request does not show this.
  for (const L of ledgers) for (const s of L.segs) {
    const k = s.inside;
    if (k === undefined || L.open || roots[k].t1 < 0) continue;
    const q = arrival(g, k, s.t0), us = q.reduce((a, y) => a + y.t1 - y.t0, 0);
    if (us < Math.max(5000, 0.1 * elapsed(k))) continue;
    const top = q.reduce((a, y) => y.t1 - y.t0 > a.t1 - a.t0 ? y : a), by = nodes[top.node];
    const x = hit('arrival', roots[k].name, k, { ...s, t0: q[0].t0, t1: roots[k].t0, cause: 'queued', node: roots[k].first, thread: top.thread, root: k, by: { root: by.root, node: top.node, stack: by.stack, resource: -1 }, known: 'inferred', stall: 0, inside: undefined }, [0, us, 0]);
    x.num.set(k, [L.root, roots[k].t0 - s.t0, s.t1 - s.t0]); x.wins.set(k, q.map((y, j) => [y.thread, y.t0, y.t1, -1 - j]));
    for (const y of q) if (nodes[y.node].root >= 0) x.set.add(nodes[y.node].root); else x.codes.add(y.node);
  }
  // With no recorded caller, some recorders give the most that a request can have waited in the kernel before the server read it.
  rec.roots.forEach((R, i) => {
    const most = +(R.attrs?.kernel_wait_max_us ?? 0);
    if (R.t1 < 0 || (R.parent ?? -1) >= 0 || !(most >= Math.max(5000, 0.1 * elapsed(i)))) return;
    hit('arrival', `${R.name}|kernel`, i, { t0: R.t0, t1: R.t0 + 1, cause: 'queued', node: R.first, thread: -1, root: i, by: { root: -1, node: -1, stack: -1, resource: -1 }, known: 'bound', stall: 0 }, [0, 0, most]).num.set(i, [-1, most, 0]);
  });

  // An I/O call that began and ended inside one run of a loop is synchronous (readFileSync, a DatabaseSync statement): the run did
  // not give the loop back, so all that was ready waited behind the call itself.
  const syncs = rec.spans.flatMap(sp => {
    const busy = +(sp.attrs?.us ?? sp.t1 - sp.t0); // a loop of one statement is one span, with the code between them
    if (!sp.attrs?.io || busy < 5000) return [];
    const r = runHolding(g, sp.node, sp.t0);
    return r >= 0 && runs[r].t0 <= sp.t0 && sp.t1 <= runs[r].t1 && rec.threads[runs[r].thread]?.loop !== false ? [{ thread: runs[r].thread, t0: sp.t0, t1: sp.t1, name: sp.name, node: sp.node, io: sp.attrs.io, part: busy / (sp.t1 - sp.t0), n: +(sp.attrs.times ?? 1) }] : [];
  }).sort((a, b) => a.t0 - b.t0);
  /** The synchronous call that takes the most of these waits on a thread: its name, the time in the waits, and the number of calls. */
  const syncIn = (thread: Id, wins: number[][]) => {
    if (!syncs.length) return undefined;
    const m = new Map<string, { name: string; us: Us; n: number; node: Id; t0: Us; t1: Us; io: string | number }>();
    for (const c of syncs) {
      if (c.thread !== thread) continue;
      let us = 0;
      for (const w of wins) if (w[0] === thread) us += c.part * Math.max(0, Math.min(c.t1, w[2]) - Math.max(c.t0, w[1]));
      if (!us) continue;
      const v = m.get(c.name);
      if (v) { v.us += us; v.n += c.n; } else m.set(c.name, { name: c.name, us, n: c.n, node: c.node, t0: c.t0, t1: c.t1, io: c.io });
    }
    return [...m.values()].sort((a, b) => b.us - a.us)[0];
  };

  /** The pieces with none twice: two waits of one request can be behind the same run. */
  const uniq = (l: [Id, Us, Us, Id][]) => { const o = [...l].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]); let k = 0; for (const w of o) { const e = o[k - 1]; if (k && e[0] === w[0] && w[1] < e[2]) { if (w[2] > e[2]) o[k++] = [w[0], e[2], w[2], w[3]]; } else o[k++] = w; } o.length = k; return o; };
  const out: Finding[] = [], tenth = new Set<Finding>(), waiters = new Set<Finding>(), follows = new Map<Finding, [all: Us, worst: Us]>(), judge = new Map<Finding, { ex: Id; roots: Id[] }>(), doubt = new Map<Finding, number>(); // doubt: the share of the time that is on the path only by a guess
  // judge: the requests that a replay is read on, when they are not those of the finding
  for (const x of groups.values()) {
    const list = [...x.per].sort((a, b) => b[1].us - a[1].us), rootIds = list.map(p => p[0]);
    if (x.total < 500 || (x.kind === 'unknown' && !list.some(([r, p]) => p.us >= 0.1 * elapsed(r)))) continue;
    const [ex, top] = list[0], s = top.seg, E = elapsed(ex), name = roots[ex].name, n = list.length;
    const many = n > 1 ? `${plural(n, 'request')} waited ${ms(x.total)} in all.` : '';
    const f: Finding = {
      id: '', key: x.key, kind: x.kind, title: '', evidence: [], known: s.known, how: '', limits: '', next: '', roots: rootIds, exemplar: ex, at: [s.t0, s.t1],
      certain: { measured: x.kn[0], inferred: x.kn[1], bound: x.kn[2] },
      minor: !list.some(([r, p]) => p.us >= 5000 || p.us >= 0.1 * elapsed(r)), cost: list.map(([root, p]) => ({ root, us: p.us })), weight: 0,
      saving: { us: x.total, worst: top.us, verdict: 'bound', replayed: false, text: '' },
    };
    const ev = (text: string, more: Partial<Evidence> = {}) => { if (text) f.evidence.push({ text, ...more }); };
    const res = s.by.resource >= 0 ? g.resources[s.by.resource] : undefined;
    switch (x.kind) {
      case 'arrival': {
        const [from, lead, seen] = x.num.get(ex)!;
        if (from < 0) {
          f.title = `${name} may have waited up to ${ms(top.us)} before the server could read it.`;
          ev(`${label(ex)} took ${ms(E)} by the server's own clock. Its thread was busy for up to ${ms(lead)} just before, so the request can have been there that long.`, { root: ex });
          ev(many);
          f.known = 'bound'; f.how = 'The recorder timed how long the thread was busy before it read the request. The caller is not recorded.';
          f.saving = { us: 0, worst: 0, verdict: 'bound', replayed: false, text: `Up to ${ms(top.us)} for the caller, if the thread reads the request at once.` };
          f.next = 'Record the caller with the server to see the true wait.';
          break;
        }
        const wins = x.wins.get(ex) ?? [], fns = fnsIn(g, s.thread, wins.map(w => [w[1], w[2]])).slice(0, 3), who = s.by.root;
        f.title = `${name} waited ${ms(top.us)} before the server could read it.`;
        ev(`${label(from)} sent the request ${ms(lead)} before ${label(ex)} began. For ${ms(top.us)} of that, the server's loop ran other code: mostly ${label(who)}${fns.length ? ` (${fns.map(y => `${y.text} ${ms(y.us)}`).join(', ')})` : ''}.`, { root: who, node: s.by.node, t0: s.t0, t1: s.t1, frame: fns[0]?.frame });
        ev(`By the server's own clock the request took ${ms(E)}. The caller waited ${ms(seen)}.`, { root: from });
        ev(many);
        f.known = 'inferred'; f.how = 'The caller recorded when it sent the request. Both processes are on one machine, so the two clocks agree to about 0.1 ms.';
        f.change = [...[...x.set].map(root => ({ away: { root } })), ...[...x.codes].map(code => ({ away: { code } }))];
        f.saving.text = `${ms(top.us)} for the caller, if that code leaves the loop.`;
        judge.set(f, { ex: from, roots: [...new Set([...x.num.values()].map(v => v[0]))] });
        f.next = `Move ${fns[0] ? rec.frames[fns[0].frame].name : 'that code'} off the loop, so that the server can take new requests.`;
        break;
      }
      case 'loop-blocked': {
        // The whole wait in the queue, also when GC or other runs cut it into pieces.
        const [a, b] = f.at = stretch(ex, s, y => y.node === s.node && !y.via && (y.cause === 'queued' || y.cause === 'self' || y.cause === 'gc'));
        // The waits are the victim's late callbacks. The culprit's run pieces say only who ran, and what.
        const who = s.by.root, wins = uniq(x.wins.get(ex) ?? []), chain = x.delays.get(ex) ?? new Map<Id, Us>();
        // A wait under 50 us is the loop's own cost between two callbacks, not a wait to count.
        let long = 0, count = 0; for (const v of chain.values()) { if (v > long) long = v; if (v >= 50) count++; }
        // The functions that samples show over all the waits, not in the one example.
        // A function is named as the thing to move only if it, with what it calls, is at least half of that code. Else the parts say what it was.
        const mx = mix(g, s.thread, wins.filter(w => w[0] === s.thread).map(w => [w[1], w[2]])), fn = mx.name, gcTop = mx.parts[0]?.text === 'garbage collection';
        const shown = mx.parts.length ? `Of the ${ms(mx.total)} that this code ran: ${mx.parts.slice(0, 4).map(y => `${y.text} ${ms(y.us)}`).join(', ')}.${rec.samples.length && mx.votes < 30 ? ` This rests on ${plural(mx.votes, 'sample')}.` : ''}` : '';
        const others = [...(x.who.get(ex) ?? [])].sort((p, q) => q[1] - p[1]), crowd = others.length >= 3 && others[0][1] < 0.5 * top.us;
        const sync = syncIn(s.thread, wins);
        const itself = () => { if (sync) ev(`${mid(sync.name)} blocks the loop itself: ${ms(sync.us)} of ${wins.length > 1 ? 'these waits' : 'this wait'}${sync.n > 1 ? `, in ${plural(sync.n, 'call')}` : ''}. A synchronous call does not give the loop back before it ends.`, { node: sync.node, t0: sync.t0, t1: sync.t1 }); };
        f.title = crowd ? `The loop was busy with ${others.length} other requests for ${ms(top.us)} of ${name} (${ms(E)}).`
          : `${who < 0 ? 'Code of no request' : roots[who].name === name ? `Another ${name}` : roots[who].name} blocked the loop for ${ms(top.us)} of ${name} (${ms(E)})${count > 1 ? `, in ${plural(count, 'wait')}` : ''}.`;
        if (crowd) {
          ev(`${label(ex)} waited in the queue of the loop ${ms(top.us)} in all. The longest wait is ${ms(b - a)}.`, { root: ex, t0: a, t1: b });
          ev(`No one request is most of it. The largest is ${label(others[0][0])}: ${ms(others[0][1])}.`, { root: others[0][0] });
          ev(shown, { frame: fn?.frame });
          itself();
          ev(many);
          f.how = 'The recorder timed each run on the thread.';
          f.change = [...[...x.set].map(root => ({ away: { root } })), ...[...x.codes].map(code => ({ away: { code } }))];
          f.saving.text = `${ms(top.us)} on this request, with the loop to itself.`;
          f.next = gcTop ? 'Make these requests allocate less: most of that time is garbage collection.' : fn ? `Make ${fnName(rec, fn.frame)} shorter or move it off the loop. Many requests run it.` : 'Find the code that all of them run. Make it shorter, or move it off the loop.';
          break;
        }
        if (count > 1) ev(`${label(ex)} waited in the queue of the loop ${count.toLocaleString('en-US')} times, behind ${who < 0 ? 'code that belongs to no request' : plural(new Set([...x.set].filter(r => x.who.get(ex)?.has(r))).size, 'request')}. The longest wait is ${ms(long)}. The others add up to ${ms(top.us - long)}.`, { root: ex, t0: a, t1: b });
        else ev(`${label(ex)} was ready ${ms(a - roots[ex].t0)} after its start. Its code ran ${ms(b - a)} later.`, { root: ex, t0: a, t1: b });
        ev(`In ${count > 1 ? 'those waits' : 'between'}, the loop ran ${label(who)}${shown ? `. ${shown}` : where(s.by.node) ? `: ${where(s.by.node)}.` : '.'}`, { root: who, node: s.by.node, t0: a, t1: b, frame: fn?.frame });
        // The wait was for I/O with no recorded end. Say how the end is known.
        const io = CAUSE_TEXT[waitCause(g, s.node)];
        if (s.est === 1) ev(`The ${io} answer was there ${ms(b - a)} before its callback ran: the process that sent it had ended.`, { node: s.node });
        if (s.est === 2) ev(`The same ${io} call takes ${g.ioTypical[s.node] < 100 ? 'under 0.1 ms' : ms(g.ioTypical[s.node])} when the loop is free, in ${plural(g.ioCount[s.node], 'call')}. Here its callback came ${ms(b - nodes[s.node].init)} after the call.`, { node: s.node });
        if (s.est === 3) ev(`One run held the loop for the whole ${io} call. The call took between 0 ms and ${ms(b - nodes[s.node].init)}.`, { node: s.node });
        itself();
        ev(many);
        f.how = s.est === 1 ? 'The runs on the thread are timed. The end of the answering process is recorded.' : s.est ? 'The runs on the thread are timed. When the I/O ended is an estimate.' : s.known === 'measured' ? 'The recorder timed each run on the thread.' : 'Samples of the thread show it.';
        f.change = [...[...x.set].map(root => ({ away: { root } })), ...[...x.codes].map(code => ({ away: { code } }))];
        f.saving.text = `${ms(top.us)} on this request, if that code leaves the loop.`;
        if (gcTop) ev(`Garbage collection is the largest part: ${ms(mx.gc)} of the ${ms(mx.total)}. Code that allocates less is the fix, more than code that runs elsewhere.`);
        f.next = sync && sync.us >= 0.5 * top.us ? `${sync.io === 'db' ? 'Make the statement faster, such as with an index' : sync.io === 'child' ? 'Start the command with a call that does not wait for it' : `Use the asynchronous form of ${sync.name.split(' ')[0]}`}, or move the call to a worker thread.`
          : gcTop ? `Make ${who < 0 ? 'that code' : roots[who].name} allocate less: most of its time on the loop is garbage collection.`
          : `Move ${fn ? fnName(rec, fn.frame) : who < 0 ? 'that code' : `the code of ${roots[who].name}`} off the loop: a worker thread, or smaller pieces.`;
        break;
      }
      case 'many-waits': {
        const cs = x.calls.get(ex);
        if (cs) {
          const done = cs.filter(c => !rec.spans[c].atEnd), sp = rec.spans[cs[0]], thing = sp.attrs.io === 'fs' ? api(cs[0]) : `one ${CAUSE_TEXT[s.cause]} call`, [waited, onPath, ours] = x.num.get(ex)!, took = done.map(c => rec.spans[c].t1 - rec.spans[c].t0), line = lineOf(cs[0]), many = cs.some(c => rec.frames[lineOf(c)]?.line !== rec.frames[line]?.line);
          f.title = `${name} awaits ${thing} ${cs.length.toLocaleString('en-US')} times: ${ms(top.us)} of ${ms(E)}.`;
          const text = (sp.stack !== undefined && spot(g, sp.stack, true)?.text) || where(s.node) || what(s.node);
          ev(`The calls come from ${line >= 0 && !many ? text.replace(/\([^()]*\)$/, frameText(rec, line).match(/\([^()]*\)$/)?.[0] ?? '$&') : text}.`, { root: ex, node: s.node, t0: s.t0, t1: s.t1, frame: line >= 0 ? line : undefined });
          ev(took.length ? `Each takes ${ms(took.reduce((a, b) => a + b, 0) / took.length)} on average. The longest takes ${ms(took.reduce((a, b) => Math.max(a, b), 0))}.` : '');
          ev(took.length < cs.length ? `${(cs.length - took.length).toLocaleString('en-US')} of the calls had no answer when the recording ended.` : '');
          ev(onPath < cs.length ? `The path of the request goes through ${onPath.toLocaleString('en-US')} of the calls. The others ran beside them.` : '');
          ev(`The waits inside the calls are ${ms(waited)}. The rest is the steps of the runtime for each call.${ours >= 1000 ? ` perfly itself worked for ${ms(ours)} more inside them, which only the high end of a range has.` : ''}`);
          ev(n > 1 ? `${plural(n, 'request')} spent ${ms(x.total)} in such calls in all.` : '');
          f.known = 'measured'; f.how = 'The recorder timed each call, from the call to its answer.';
          f.change = rootIds.map(r => ({ gone: x.calls.get(r)! }));
          f.saving.text = `${ms(top.us)} on this request, with those calls gone.`;
          f.limits = `The rest of the path: ${ms(E - top.us)}.`;
          f.next = 'Do one call for all the items, or start the calls together.';
          break;
        }
        const [, form, told, cut] = x.num.get(ex)!;
        if (form) {
          const kin = (g.kids.get(ex) ?? []).filter(k => roots[k].kind === 'command' && byRoot.has(k)), boss = roots[ex].parent ?? -1, left = Math.max(0, top.us - told), all = list.reduce((u, [r, p]) => u + Math.max(0, p.us - x.num.get(r)![2]), 0), input = x.key.includes('|input');
          f.title = form === 1 ? `${name} waits ${ms(top.us)} of ${ms(E)}, most of it while ${kin.length === 1 ? 'the process that it started works' : `the ${kin.length} processes that it started work`}.`
            : form === 2 ? `${name} waits ${ms(top.us)} of ${ms(E)} for input, most of it while its parent runs its own code.` : `${name} waits ${ms(top.us)} of ${ms(E)} for input from another process.`;
          ev(`The waits come from ${where(s.node) || what(s.node)}.`, { root: ex, node: s.node, t0: s.t0, t1: s.t1 });
          if (form === 1) {
            const kinds = new Map<string, Id[]>(); for (const k of kin) kinds.set(roots[k].name, [...kinds.get(roots[k].name) ?? [], k]);
            const long = (l: Id[]) => l.reduce((u, k) => u + elapsed(k), 0), most = [...kinds].sort((a, b) => long(b[1]) - long(a[1]))[0], did = new Map<Cause, Us>(); let sum = 0;
            for (const k of most[1]) for (const [c, us] of Object.entries(byRoot.get(k)!.totals) as [Cause, Us][]) { did.set(c, (did.get(c) ?? 0) + us); sum += us; }
            ev(`In ${ms(told)} of it at least one of them worked. ${most[1].length} × ${mid(most[0])}, of their time: ${[...did].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, us]) => `${CAUSE_TEXT[c]} ${Math.round(100 * us / sum)}%`).join(', ')}.`, { root: most[1].reduce((a, k) => elapsed(k) > elapsed(a) ? k : a) });
          } else if (form === 2) ev(`In ${ms(told)} of it ${label(boss)} ran its own code.`, { root: boss });
          const away = input ? 0 : x.nodes.get(ex)!.reduce((u, k) => { const at = byRoot.get(ex)!.segs.filter(y => y.node === k); return u + at.reduce((v, y) => v + within(less(idle(ex), helpers(ex)), y.t0, y.t1), 0); }, 0);
          if (away > 0.05 * top.us) ev(`In ${ms(away)} of the rest, ${label(boss)} waited for another process that worked. If this one only waited for its next job then, that time is no saving.`, { root: boss });
          ev(n > 1 ? `${plural(n, 'request')} waited ${ms(x.total)} in all.` : '');
          f.known = 'inferred'; f.how = form === 1 ? 'The times are measured. That it waits for those processes is not.' : 'The times are measured. Which process writes the input is not known.';
          f.change = undefined; follows.set(f, [all, left]);
          f.saving.text = left < 0.05 * top.us ? `None by itself: ${form === 1 ? 'what those processes do' : 'the code of its parent'} takes the time.` : `Up to ${ms(left)} on this request${input ? ', if the input is there sooner' : form === 1 ? ': the part in which none of them worked' : ''}.`;
          f.limits = `The rest of the path: ${ms(E - top.us)}.`;
          f.next = form === 1 ? `Look at the findings of those processes.${left >= 0.05 * top.us && !input ? ' Then see if it looks for their end too late.' : ''}` : form === 2 ? `If the input is work, make ${roots[boss].name} give it out sooner.` : 'Look at the process that writes the input.';
          break;
        }
        const ns = x.nodes.get(ex)!, timer = s.cause === 'timer', asked = timer ? ns.map(m => nodes[m].delay).sort((p, q) => p - q)[ns.length >> 1] : 0, mean = top.us / ns.length;
        f.title = `${name} awaits ${timer ? `a ${ms(asked)} timer` : `one ${call(s)}`} ${ns.length.toLocaleString('en-US')} times: ${ms(top.us)} of ${ms(E)}.`;
        ev(`The waits come from ${where(s.node) || what(s.node)}.`, { root: ex, node: s.node, t0: s.t0, t1: s.t1 });
        ev(timer && mean > 1.2 * asked ? `Each asks for ${ms(asked)} and takes ${ms(mean)} on average. The thread was idle: each wake-up came late.` : `Each takes ${ms(mean)} on average. The longest takes ${ms(x.num.get(ex)![0])}.`);
        ev(n > 1 ? `${plural(n, 'request')} waited ${ms(x.total)} in all.` : '');
        f.known = 'measured'; f.how = 'The recorder timed each wait.';
        f.change = rootIds.flatMap(r => x.nodes.get(r)!.map(node => ({ speed: { node }, k: Infinity })));
        f.saving.text = `${ms(top.us)} on this request, with those waits removed.`;
        if (cut > 0.1 * top.us) f.change = undefined; // a replay would save what `main-again` has too
        f.limits = `The rest of the path: ${ms(E - top.us)}.`;
        f.next = timer && asked <= 1000 ? 'Yield with setImmediate or a MessageChannel, or yield less often.' : timer ? 'Wait once for the whole loop, or wait less often.'  : 'Do one call for all the items, or start the calls together.';
        break;
      }
      case 'own-code': {
        const split = x.num.get(ex);
        if (split) {
          const [fr, deep, ownUs] = split, fname = fnName(rec, fr);
          f.title = `${name} spends ${ms(top.us)} of ${ms(E)} in ${fname}.`;
          ev(`${frameText(rec, fr)} and the code that it calls are ${Math.round(100 * top.us / ownUs)}% of the own code on the path.`, { root: ex, frame: fr });
          ev(deep !== fr ? `Most of that is in ${frameText(rec, deep)}.` : '', { frame: deep });
          const { path, callers, votes, parts, inside } = paths.get(`${ex}|${fr}`)!;
          for (const p of parts.filter(p => !p.calls).slice(0, 3)) ev(`${ms(p.us)} of it is in ${frameText(rec, p.frame)}.`, { frame: p.frame });
          if (!callers.length && !path.includes('→')) for (const p of parts.filter(p => p.calls).slice(0, 3)) ev(`${ms(p.us)} of it is in calls from ${frameText(rec, p.frame)}.`, { frame: p.frame });
          for (const p of inside.slice(0, 2)) ev(`${p.calls ? `It also calls ${fnName(rec, p.frame)}, for ${ms(p.us)}` : `It has ${ms(p.us)} more inside ${fnName(rec, p.frame)}`}. That time is in the finding for ${fnName(rec, p.frame)}.`, { frame: p.frame });
          ev(votes < FEW ? `This rests on ${plural(votes, 'sample')}, so the share is rough. Record more of the same work to be sure.` : '');
          ev(callers.length ? `${callers.slice(0, 3).join(', ')}${callers.length > 3 ? ` and ${callers.length - 3} more` : ''} call it, directly or through others.` : path.includes('→') ? `The calls go ${path}.` : '');
          const h = handed(rec, byRoot.get(ex)!).find(w => timeIn(byRoot.get(ex)!, fr, w.t0, w.t1) >= 0.5 * top.us);
          ev(h ? `${h.who} waited ${ms(h.t1 - h.t0)} while it ran: ${h.what}.` : '', h ? { root: ex, node: h.node, t0: h.t0, t1: h.t1 } : undefined);
          ev(n > 1 ? `${plural(n, 'request')} spend ${ms(x.total)} there in all.` : '');
          f.known = 'inferred'; f.how = 'The recorder timed each run on the path. Samples divide that time between functions.';
          f.change = [{ speed: { fn: fr, but: rootIds.flatMap(r => found.get(r) ?? []) }, k: 10 / 9 }];
          f.saving.text = `${ms(top.us / 10)} on this request for each 10% off ${fname}.`; tenth.add(f);
          f.limits = `The rest of the path: ${ms(E - top.us)}.`;
          f.next = `Make ${fname} do less, or call it less often. CPU is the path here.`;
          const mem = rec.frames.findIndex(f => f.name === NEW_MEMORY), paged = mem < 0 ? 0 : timeIn(byRoot.get(ex)!, mem, byRoot.get(ex)!.t0, byRoot.get(ex)!.t1);
          if (paged >= 0.3 * top.us) {
            ev(`For about ${ms(paged)} of its path the kernel worked and the program made no call to it. That is mostly page faults: the first touch of new memory.`);
            f.next = `Use the same memory again in ${fname} in place of new memory each time, or touch less of it.`;
          }
          // The walk came to this code through a thread of a native pool whose work no record ties to one thread. Then it is the likely cause, and not a known one.
          const L = byRoot.get(ex)!, at = L.segs.findLast(g => g.guess)?.t1 ?? -1;
          const by = at < 0 ? 0 : Math.min(top.us, timeIn(L, fr, L.t0, L.t1, true)), sure = top.us - by;
          if (by >= 1000) {
            doubt.set(f, by / top.us);
            f.title = sure < 0.5 * top.us ? `${name} may spend ${ms(top.us)} of ${ms(E)} in ${fname}: the path to it is a guess.` : `${name} spends ${ms(sure)} of ${ms(E)} in ${fname}, and may spend ${ms(by)} more: the path to that part is a guess.`;
            ev(`After ${ms(at - L.t0)} a thread of the pool got work, and no record says which thread gave it. The path before that goes on through what that thread did before, which is a guess. Other code that ran before then can be the cause in place of this.`, { root: ex, t0: L.t0, t1: at });
            f.how = 'Samples divide the time between functions. Which code is on the path before the guess is not known.';
            f.next = `Find what gives the pool its work at that time. If it is this code, make ${fname} do less.`;
          }
          break;
        }
        // One stretch of code, also when GC or a new callback cuts it into pieces.
        const [a, b] = f.at = stretch(ex, s, y => !y.via && (y.cause === 'run' || y.cause === 'self' || y.cause === 'gc' || y.cause === 'recorder'));
        const fn = topFn(s.thread, a, b);
        const lib = library(byRoot.get(ex)!);
        f.title = lib ? `${name} runs code for ${ms(top.us)} of ${ms(E)}, most of it in the library ${lib.file}.` : `${name} runs its own code for ${ms(top.us)} of ${ms(E)}.`;
        ev(lib ? `Samples put ${Math.round(100 * lib.us / lib.all)}% of the CPU time on the path in ${lib.file}.${lib.fnUs >= 0.05 * lib.us ? ` Its function with the most is ${lib.fn}, ${Math.round(100 * lib.fnUs / lib.all)}%.` : ''}` : '');
        ev(fn ? `The longest stretch with no wait is ${ms(b - a)}. Samples put ${ms(fn.us)} of it in ${fn.text}.` : `The longest stretch with no wait is ${ms(b - a)}${where(s.node) ? `, from ${where(s.node)}` : ''}.`, { root: ex, node: s.node, t0: a, t1: b, frame: fn?.frame });
        ev(n > 1 ? `${plural(n, 'request')} ran ${ms(x.total)} of own code in all.` : '');
        f.known = 'measured'; f.how = 'The recorder timed each run on the path.';
        f.change = rootIds.map(root => ({ speed: { root, but: found.get(root) }, k: 10 / 9 }));
        f.saving.text = `${ms(top.us / 10)} on this request for each 10% off its code.`; tenth.add(f);
        f.limits = `The rest of the path: ${ms(E - top.us)}.`;
        // The recording has the samples of a CPU profile. A command is its whole recording; a request is its longest stretch of code.
        const whole = roots[ex].kind === 'command', threads = whole ? rec.threads.flatMap((t, i) => t.pid === rec.threads[s.thread].pid ? [i] : []) : [s.thread];
        const part: Finding['cpu'] = !whole ? { threads, t0: a, t1: b } : threads.length === rec.threads.length ? 'whole' : { threads, t0: 0, t1: rec.meta.end }, h = hot(g, part === 'whole' ? undefined : part), at = start(h), big = at ? [] : parts(h);
        const of = part === 'whole' ? 'of the recording' : whole ? 'of this command' : 'of that stretch', list = (l: typeof big) => l.map(r => `${r.where} ${Math.round(100 * r.share)}%`).join(', ');
        if (h.rows.length) f.cpu = part;
        if (at) ev(`Samples put ${Math.round(100 * at.share)}% of the CPU time ${of} in ${at.where}${at.pack ? `, in ${at.pack}` : ''}.`);
        else if (big.length) ev(`Samples split the CPU time ${of}: ${list(big)}.`);
        if (h.recorder && h.recorder >= 0.05 * h.sampled) ev(`perfly itself worked for ${ms(h.recorder)} ${whole ? of : 'in that stretch'}. That is not counted as own code.`);
        // Samples that the stretch has: with none or a few, no function can be named.
        const n0 = samples.filter(y => threads.includes(y.thread) && y.t > (whole ? 0 : a) && y.t <= (whole ? rec.meta.end : b)).length, few = n0 >= FEW ? 'No function of the program is in the samples of this code.' : `Record more of the same work, such as many times in one run. This one has ${n0 ? `only ${plural(n0, 'sample')}` : 'no samples'} of this code, too few to name a function.`;
        if (n0 && n0 < FEW && (at || big.length)) ev(`This rests on ${plural(n0, 'sample')}, so the shares are rough. Record more of the same work to be sure.`);
        const narrow = fn && fn.us >= 0.5 * (b - a) ? `Make ${fnName(rec, fn.frame)} do less, or call it less often. CPU is the path here.` : '', first = at ?? big[0];
        // In Python a thread that waits for work is off the CPU too, so there only the stretch of own code counts.
        const python = rec.threads[s.thread].runtime === 'python', wait = blocked(g, s.thread, whole && !python ? 0 : a, whole && !python ? rec.meta.end : b);
        if (wait && wait.us >= 0.05 * top.us) ev(`The thread waited for ${ms(wait.us)} in ${wait.where}. That is in this time, and it is not CPU time.`);
        f.next = wait && wait.us > (first?.us ?? fn?.us ?? 0) ? `Shorten the wait in ${wait.where}. The thread does no work there for ${ms(wait.us)}.` : !whole && narrow || (first ? advice(first) : narrow || few);
        // A child that only waits, such as for a line from its parent, holds nobody up. Less code in it saves nothing.
        if (python && whole && roots[ex].parent >= 0 && wait && wait.us >= 0.9 * top.us) {
          f.title = `${name} only waits: ${ms(wait.us)} of ${ms(E)} in ${wait.where}.`; f.how = 'The samples say that the thread had no CPU. No record says what it waited for.';
          f.change = undefined; tenth.delete(f); waiters.add(f); f.saving.text = 'Not known. Less code in it saves nothing.'; f.next = `Look at what ${wait.where} waits for, if something waits for this process.`;
        }
        break;
      }
      case 'serial-awaits': {
        const ns = x.nodes.get(ex)!, d = x.num.get(ex)!;
        f.title = `${name} awaits ${ns.length} steps one after the other: ${d.map(v => +(v / 1000).toFixed(1)).join(' + ')} = ${ms(d.reduce((a, b) => a + b, 0))}.`;
        ns.forEach((node, k) => ev(`Step ${k + 1}: ${native(s) && waitCause(g, node) === 'io' ? 'a wait of' : CAUSE_TEXT[waitCause(g, node)]} ${ms(d[k])}, ${what(node)}.${x.ans.get(ex)![k] >= 0 ? inside(x.ans.get(ex)![k]) : ''}`, { root: ex, node }));
        ev('Each step began when the step before was done.');
        ev(n > 1 ? `${plural(n, 'request')} do the same.` : '');
        f.known = 'inferred'; f.how = 'Times are measured. Nothing measures that the steps are independent.';
        f.change = rootIds.map(r => ({ parallel: x.nodes.get(r)! }));
        f.saving.text = `${ms(top.us)} on this request, if the steps start together and are independent.`;
        f.limits = `The longest step: ${ms(Math.max(...d))}.`;
        f.next = `Start them together${native(s) ? ', each on its own thread or task' : inPython(s) ? ', such as with asyncio.gather or in a pool of threads' : ' with Promise.all'}, if no step needs the result of another.`;
        break;
      }
      case 'slow-branch': {
        const [d, next, k] = x.num.get(ex)!, node = x.nodes.get(ex)![0];
        f.title = `One branch of a fan-out sets the time of ${name}: ${ms(d)}. The next takes ${ms(next)}.`;
        ev(`The slow branch is ${CAUSE_TEXT[s.cause]} ${ms(d)}, ${what(node)}.${x.ans.get(ex)![0] >= 0 ? inside(x.ans.get(ex)![0]) : ''}`, { root: ex, node, t0: s.t0, t1: s.t1 });
        ev(`${k} other ${k === 1 ? 'branch' : 'branches'} from the same code ended at least ${ms(d - next)} sooner.`);
        ev(n > 1 ? `${plural(n, 'request')} do the same.` : '');
        f.known = 'inferred'; f.how = 'Times are measured. That the path waits for all branches is inferred.';
        f.change = rootIds.map(r => ({ speed: { node: x.nodes.get(r)![0] }, k: Infinity }));
        f.saving.text = `Up to ${ms(top.us)} on this request. Then the next branch sets the time.`;
        f.limits = `The next branch: ${ms(next)}.`;
        f.next = 'Make this branch faster, or return before it ends.';
        break;
      }
      case 'lock-wait': case 'pool-wait': case 'threadpool-queue': {
        const lock = x.kind === 'lock-wait', pool = x.kind === 'pool-wait', holder = s.via ? s.via.root : s.by.root;
        const thing = !res ? (lock ? 'a lock' : 'a pool') : lock ? `the lock ${res.name}` : pool ? `the pool ${res.name} (size ${res.capacity})` : `the thread pool (size ${res.capacity})`;
        f.title = pool || lock ? `${name} waited ${ms(top.us)} of ${ms(E)} for ${thing}.` : `${name} waited ${ms(top.us)} of ${ms(E)} in the queue of ${thing}.`;
        ev(res && res.site >= 0 ? `It waits at ${frameText(rec, res.site)}. ${lock ? 'One request has it at a time.' : `Up to ${res.capacity} requests have it at a time.`}` : '', { resource: s.by.resource, frame: res?.site });
        if (holder === ex) ev(`${label(ex)} started ${g.holds.filter(h => h.resource === s.by.resource && h.root === ex).length} jobs at one time. The pool runs ${res!.capacity} at a time.`, { root: ex, resource: s.by.resource });
        else if (holder >= 0) ev(`${label(holder)} had it while ${label(ex)} waited.`, { root: holder, t0: s.t0, t1: s.t1, resource: s.by.resource });
        const did = [...x.doing].sort((a, b) => b[1] - a[1])[0];
        if (did) ev(`The holders spent ${Math.round(100 * did[1] / x.total)}% of that time in ${CAUSE_TEXT[did[0]]}.`);
        ev(many);
        f.known = !res || res.inferred ? 'inferred' : 'measured';
        f.how = !res ? '' : !res.inferred ? 'The recorder saw each request, grant and release.' : res.kind === 'threads' ? '4 threads is the libuv default. The recorder does not see when a job starts.' : `A run of the holder settled the promise of each waiter${lock ? ', one at a time' : ''}.`;
        if (res) f.change = [{ capacity: s.by.resource, n: 1e9 }];
        f.saving.text = `Up to ${ms(top.us)} on this request, with no wait for it.`;
        f.limits = res?.kind === 'threads' ? 'The CPU cores: more threads do not make more of them.' : 'How long each holder keeps it, and what the holders wait for.';
        f.next = lock ? 'Keep the lock for less time, or guard less with it.' : pool ? 'Give the pool more room, or keep each item for less time.' : res?.inferred ? 'Raise UV_THREADPOOL_SIZE, or start fewer jobs at one time.' : 'Give the pool more threads, or start fewer jobs at one time.';
        break;
      }
      case 'other-root': {
        const from = s.via!.root;
        f.title = s.cause === 'shared' ? `${name} waited ${ms(top.us)} for a promise that other requests share.` : `${name} waited ${ms(top.us)} for work of another request.`;
        ev(`${label(from)} settled the promise that ${label(ex)} waited for.`, { root: from, node: s.node, t0: s.t0, t1: s.t1 });
        const did = [...x.doing].sort((a, b) => b[1] - a[1])[0];
        ev(`That work was ${Math.round(100 * did[1] / x.total)}% ${CAUSE_TEXT[did[0]]}.`);
        ev(many);
        f.known = 'measured'; f.how = 'The recorder saw which run settled the promise.';
        f.saving = { us: 0, worst: 0, verdict: 'bound', replayed: false, text: 'None from the wait itself: the work is needed once.' };
        f.limits = 'How long the shared work takes.';
        f.next = 'Make the shared work faster, or start it sooner.';
        break;
      }
      case 'slow-wait': {
        const node = x.nodes.get(ex)![0], pipe = nodes[node].io?.child !== undefined, reads = x.nodes.get(ex)!.length;
        f.title = s.cause === 'timer' ? `${name} sleeps ${ms(top.us)} of ${ms(E)}${where(node) ? ` in ${where(node)}` : ''}.` : `${name} waits ${ms(top.us)} of ${ms(E)} ${native(s) && s.cause === 'io' ? `in ${where(node) || 'one place'}` : `for one ${pipe ? 'child process' : call(s)}`}.`;
        const at = where(node), said = what(node);
        ev(s.cause === 'timer' ? 'No code runs in a sleep.' : pipe ? `The child is ${what(node)}.${reads > 1 ? ` It waited for it in ${reads} calls.` : ''}` : native(s) && said.startsWith('waits') ? `${at || 'A thread'} ${said}.` : `The call is ${said}.${native(s) && at && at !== said ? ` It comes from ${at}.` : ''}`, { root: ex, node, t0: s.t0, t1: s.t1 });
        ev(s.stall >= 0.01 * top.us ? `Up to ${ms(s.stall)} of it may be time in a busy loop's queue.` : '');
        ev(s.cause === 'net' ? 'No recorded process answered this call, so what it did inside is not known. Record the server with it to see.' : '');
        ev(n > 1 ? `${plural(n, 'request')} waited ${ms(x.total)} in all.` : '');
        f.how = s.known === 'bound' ? 'The end of the wait is known only as an interval.' : 'The recorder timed the call.';
        f.change = rootIds.flatMap(r => x.nodes.get(r)!.map(node => ({ speed: { node }, k: 10 / 9 })));
        f.saving.text = `${ms(top.us / 10)} on this request for each 10% off ${pipe ? 'the child' : 'the call'}.`; tenth.add(f);
        f.limits = `The rest of the path: ${ms(E - top.us)}.`;
        f.next = s.cause === 'timer' ? 'Wait for the event itself, not for a fixed time, or sleep less.' : pipe ? 'Make the child faster, or do other work while it runs.' : 'Make the call faster, keep its result, or start it sooner.';
        break;
      }
      case 'gc': {
        f.title = `Garbage collection paused ${name} for ${ms(top.us)} of ${ms(E)}.`;
        ev(`The longest pause on its path is ${ms(s.t1 - s.t0)}.`, { root: ex, t0: s.t0, t1: s.t1 });
        ev(n > 1 ? `${plural(n, 'request')} lost ${ms(x.total)} in all.` : '');
        f.known = 'measured'; f.how = 'The runtime reports each pause.';
        f.saving.text = `Up to ${ms(top.us)} on this request, with no pauses.`;
        f.limits = 'Some pauses stay while the code allocates.';
        const made = allocators(rec), who = made.list[0]; // over the whole recording: a collection is the work of all that was allocated before it
        if (who) ev(`${frameText(rec, who.f)} made the most new objects in the recording: ${size(who.bytes)}, ${Math.round(who.bytes / made.sum * 100)}% of all.`, { frame: who.f });
        f.next = who ? `Allocate less, first in ${frameText(rec, who.f)}` : 'Take a heap profile. Allocate less on this path.';
        break;
      }
      default: {
        f.title = `The recorder cannot explain ${ms(top.us)} (${Math.round(100 * top.us / E)}%) of ${name}.`;
        ev(`The longest gap is ${ms(s.t1 - s.t0)}${where(s.node) ? `, after ${where(s.node)}` : ''}.`, { root: ex, node: s.node, t0: s.t0, t1: s.t1 });
        // Time in which a callback was ready and its thread ran nothing is not a wait of the program.
        const idle = byRoot.get(ex)!.segs.reduce((v, y) => v + (y.cause === 'unknown' && y.idle ? y.t1 - y.t0 : 0), 0);
        if (idle > 0) ev(`For ${ms(Math.min(idle, top.us))} of it, a callback was ready and its thread ran nothing. The machine gave the thread no CPU then, or the runtime ran code that the recorder does not see.`);
        for (const gap of rec.meta.gaps.slice(0, 2)) ev(gap);
        ev(n > 1 ? `${plural(n, 'request')} have ${ms(x.total)} of unknown time in all.` : '');
        f.known = 'none'; f.how = 'No recorded event says what ended this wait.';
        f.saving = { us: 0, worst: 0, verdict: 'bound', replayed: false, text: 'Unknown.' };
        const todo = rec.meta.gaps.find(g => g.includes(TO_RECORD))?.split(TO_RECORD)[1].replace(/\. Only the length.*$/, '');
        f.next = todo ? `${todo[0].toUpperCase()}${todo.slice(1)}.` : idle >= 0.5 * top.us ? 'Record again while the machine does nothing else.' : 'Name the call with the SDK, or record the library that it uses.';
      }
    }
    // Nothing says that this code or call can be faster, so the saving is given for each 10%. It ranks as if half could go.
    if (waiters.has(f)) f.saving.us = f.saving.worst = 0;
    if (tenth.has(f)) { f.saving.us = x.total / 10; f.saving.worst = top.us / 10; }
    const left = follows.get(f); if (left) [f.saving.us, f.saving.worst] = left;
    // A wait that other processes explain ranks by what is left, and low, but not last, by the rest.
    f.weight = left ? left[0] + (x.total - left[0]) / 10 : tenth.has(f) || x.kind === 'gc' ? x.total / 2 : f.saving.us; // no fix takes all of the code or all of the pauses away: they rank by the same part
    const up = roots[ex].parent ?? -1;
    if (up >= 0 && x.kind !== 'unknown' && byRoot.get(up)?.segs.some(y => y.inside === ex)) ev(`${label(up)} waited for this request.`, { root: up });
    // The number is a sum over all the requests. It is as well known as its weakest part that is over 1% of it.
    const [km, ki, kb] = x.kn, weak = kb > 0.01 * x.total ? 'bound' : ki > 0.01 * x.total ? 'inferred' : 'measured', rank = { measured: 0, inferred: 1, bound: 2, none: 3 };
    if (rank[weak] > rank[f.known]) f.known = weak;
    if (+(km > 0) + +(ki > 0) + +(kb > 0) > 1 && x.kind !== 'unknown') f.how += ` Of the ${ms(x.total)}${n > 1 ? ' in all' : ''}: ${[[km, 'measured'], [ki, 'inferred'], [kb, 'at most']].filter(y => +y[0] > 0).map(y => `${ms(+y[0])} ${y[1]}`).join(', ')}.`;
    out.push(f);
  }
  const off = offPath(g, ledgers);
  if (off) out.push(off);

  // Processes of `multiprocessing` that loaded the main file of their parent before their work. Python does it without a word, so nobody looks there.
  for (const [k, l] of byFile) {
    const file = base(l[0].file), n = l.length, kname = roots[l[0].root].name, cpu = l.reduce((u, x) => u + x.cpu, 0), wall = l.reduce((u, x) => u + x.t1 - x.t0, 0), all = l.reduce((u, x) => u + elapsed(x.root), 0);
    // The most that it can have cost a parent. All that a process does comes later by its load, so the parent can lose the time in a later wait for it too. For
    // processes that were there at the same time: what their loads took, and not more than the parent waited, from the first load to the last end.
    const by = new Map<Id, Load[]>(); for (const x of l) { const p = roots[x.root].parent ?? -1; by.set(p, [...by.get(p) ?? [], x]); }
    const cost = [...by].filter(([p]) => byRoot.has(p)).map(([p, xs]) => {
      const pids = new Set(xs.map(x => pidOf(x.root))), took = union(xs.map(x => [x.t0, x.t1])), there = union(xs.map(x => [x.t0, roots[x.root].t1 < 0 ? x.t1 : roots[x.root].t1]));
      // Not a sleep, and not a wait for another child.
      const open = union(byRoot.get(p)!.segs.flatMap(y => { const c = nodes[y.node]?.io?.child; return y.cause === 'process' || y.cause === 'io' || y.cause === 'unknown' || y.cause === 'child' && (c === undefined || pids.has(c)) ? [[y.t0, y.t1] as [Us, Us]] : []; }));
      return { root: p, us: there.reduce((u, [a, b]) => u + Math.min(within(took, a, b), within(open, a, b)), 0) };
    }).sort((a, b) => b.us - a.us);
    const W = cost.reduce((u, c) => u + c.us, 0), top = cost[0], slow = l.reduce((a, x) => x.t1 - x.t0 > a.t1 - a.t0 ? x : a);
    const lines = new Map<string, { at: number; frame: Id; calls: Id; imports: boolean; cpu: Us }>(); for (const x of l) for (const [k, y] of x.lines) { const z = lines.get(k); if (z) z.cpu += y.cpu; else lines.set(k, { ...y }); }
    const big = [...lines.values()].map((y): [number, typeof y] => [y.at, y]).filter(([, y]) => y.cpu >= 0.1 * cpu).sort((a, b) => b[1].cpu - a[1].cpu).slice(0, 3), ran = big.filter(([, y]) => !y.imports), also = new Map<string, Us>(); for (const x of l) for (const [t, us] of alsoWaited.get(x.root) ?? []) also.set(t, (also.get(t) ?? 0) + us);
    const main = [...also].sort((a, b) => b[1] - a[1]).filter(([, us]) => us >= 0.05 * wall).slice(0, 2);
    const parents = [...new Set(cost.map(c => roots[c.root].name))], what = (at: number, y: { calls: Id; imports: boolean }) => y.imports ? `line ${at}, an import` : y.calls >= 0 ? `line ${at}, which calls ${fnName(rec, y.calls)}` : `line ${at}`;
    out.push({
      id: '', key: `main-again|${k}`, kind: 'main-again', certain: { measured: 0, inferred: 0, bound: W }, roots: [...cost.map(c => c.root), ...l.map(x => x.root)], exemplar: top?.root ?? l[0].root, at: [slow.t0, slow.t1], minor: false, cost, weight: W,
      title: `${n === 1 ? `1 process loaded ${file} again` : `${n.toLocaleString('en-US')} processes each loaded ${file} again`} before ${n === 1 ? 'its' : 'their'} work: ${ms(cpu)} of CPU${n > 1 ? ' in all' : ''}.`,
      evidence: [
        { text: `${file} is the main file of the process that started them${parents.length ? ` (${mid(parents[0])})` : ''}. With the start methods spawn and forkserver, multiprocessing runs that file again in the new process.`, root: l[0].root },
        { text: `${n === 1 ? `That is ${mid(kname)}. It` : `They are ${n.toLocaleString('en-US')} × ${mid(kname)}. This`} took ${ms(wall / n)}${n > 1 ? ' of each on average' : ''}, ${Math.round(100 * wall / all)}% of ${n === 1 ? 'its' : 'their'} time.`, root: slow.root, t0: slow.t0, t1: slow.t1 },
        ...(big.length ? [{ text: `Most of that CPU time is in ${big.map(([at, y]) => `${what(at, y)}: ${ms(y.cpu)}`).join('; ')}.`, frame: big[0][1].frame }] : []),
        ...(main.length ? [{ text: `While it loaded, it also waited for ${main.map(([t, us]) => `${t}, ${ms(us)}${n > 1 ? ' in all' : ''}`).join('; ')}.` }] : []),
        ...(W > 0 ? [{ text: `${cost.length === 1 ? label(top.root) : `The ${cost.length} processes that started them`} can have lost up to ${ms(W)}${cost.length === 1 ? '' : ' in all'} by it: their waits for these processes took at least that long.`, root: top.root }] : []),
      ],
      known: 'bound', how: 'The samples say what ran. perfly does not know which part of the file the work needs.',
      saving: { us: W, worst: top?.us ?? 0, verdict: 'bound', replayed: false, text: W > 0 ? `Up to ${ms(top.us)} on this request, if the new processes load nothing that they do not need.` : `None on a path that something waited for. Up to ${ms(cpu)} of CPU.` },
      limits: `The work of the new processes: ${ms(Math.max(0, all - wall) / n)}${n > 1 ? ' of each on average' : ''}.`,
      // The script of an installed tool, such as `pytest`, is not the user's to change.
      next: !/\.pyw?$/.test(file) ? `If ${file} is the script of a tool, start it as python -m ${file}, when it can. multiprocessing does not load the main file of a package again.` : ran.length ? `Put the code of line ${[...new Set(ran.map(([at]) => at))].join(' and line ')} under if __name__ == "__main__":, so that only the main program runs it.${ran.length < big.length ? ' Move imports that the work does not need there too.' : ''}` : 'Move the imports that only the main program needs under if __name__ == "__main__":, or into the function that uses them.',
    });
  }

  // A root that began two or more worker processes of one name. Who waited for whom says if more workers can help.
  for (const [p, kids] of g.kids) {
    const L = byRoot.get(p), names = new Map<string, Id[]>();
    for (const k of kids) if (roots[k].t1 >= 0) names.set(roots[k].name, [...(names.get(roots[k].name) ?? []), k]);
    for (const [kname, ks] of names) {
      if (!L || L.open || ks.length < 2) continue;
      const set = new Set(ks), E = L.t1 - L.t0, name = roots[p].name, did = new Map<Cause, number>();
      let idle = 0, work = 0, W = 0, a = Infinity, b = 0;
      for (const k of ks) {
        const K = byRoot.get(k)!;
        a = Math.min(a, K.t0); b = Math.max(b, K.t1); work += K.t1 - K.t0;
        for (const s of K.segs) if (s.cause === 'process' && s.via!.root === p) { idle += s.t1 - s.t0; did.set(s.doing!, (did.get(s.doing!) ?? 0) + s.t1 - s.t0); }
      }
      for (const s of L.segs) if (s.cause === 'process' && set.has(s.via!.root)) W += s.t1 - s.t0;
      if (idle + W <= 0) continue; // the ledgers do not show who waited for whom
      work -= idle;
      const own = (L.totals.run ?? 0) + (L.totals.self ?? 0), top = [...did].sort((x, y) => y[1] - x[1])[0], serial = own >= 0.5 * E;
      out.push({
        id: '', key: `workers|${name}|${kname}`, kind: 'workers', certain: { measured: W, inferred: 0, bound: 0 }, roots: [p, ...ks], exemplar: p, at: [a, b], minor: false, cost: [{ root: p, us: W }], weight: W,
        title: serial ? `More workers cannot make ${name} much faster: ${ms(own)} of ${ms(E)} is its own code.` : `${ks.length} workers of ${name} work ${(work / (b - a)).toFixed(1)} at a time on average.`,
        evidence: [
          { text: `${ks.length} workers ran for ${ms(b - a)}. On average ${(work / (b - a)).toFixed(1)} of them worked at one time.`, root: p, t0: a, t1: b },
          { text: idle > 0 ? `The workers sat idle for ${ms(idle)} in all, with no work from the parent.${top ? ` For ${Math.round(100 * top[1] / idle)}% of that, the parent was in ${CAUSE_TEXT[top[0]]}.` : ''}` : 'The workers did not wait for the parent.', root: ks[0] },
          { text: `The parent waited ${ms(W)} for the workers. No number of workers can save more than that.`, root: p },
        ],
        known: 'measured', how: 'The recorder paired each message between the processes.',
        saving: { us: W, worst: W, verdict: 'bound', replayed: false, text: `Up to ${ms(W)} on this request, with any number of workers.` },
        limits: `The parent's own code: ${ms(own)}.`,
        next: serial ? "Make the parent's own code faster, or move it into the workers." : idle > work ? 'Give each worker more work in one message, so that it waits less.' : 'Add workers, up to the number of CPU cores.',
      });
    }
  }

  // An action of a page whose jobs ran in its web workers. `best` is the time with the longest jobs first, each to the worker that is free first: an order that can be had.
  const page = rec.threads.map(t => t.runtime === 'browser' && t.name !== 'page');
  if (page.some(Boolean)) {
    const jobs = new Map<Id, Map<string, { th: Id; t0: Us; t1: Us; us: Us }>>(); // the work of one turn of a worker is one job
    for (const r of runs) if (page[r.thread]) { const i = nodes[r.node].root; if (i < 0) continue; const m = jobs.get(i) ?? jobs.set(i, new Map()).get(i)!, k = `${r.thread} ${r.turn}`, j = m.get(k); if (j) { j.t1 = r.t1; j.us += r.t1 - r.t0; } else m.set(k, { th: r.thread, t0: r.t0, t1: r.t1, us: r.t1 - r.t0 }); }
    for (const [i, m] of jobs) {
      const R = roots[i], list = [...m.values()].filter(j => j.t0 < R.t1), n = new Set(list.filter(j => j.us >= 1000).map(j => j.th)).size; if (R.t1 < 0 || n < 2 || !byRoot.has(i)) continue;
      const work = list.reduce((s, j) => s + j.us, 0), long = list.reduce((x, j) => j.us > x.us ? j : x), a = Math.min(...list.map(j => j.t0)), b = Math.max(...list.map(j => j.t1)), free = new Array<number>(n).fill(0); for (const j of [...list].sort((x, y) => y.us - x.us)) free[free.indexOf(Math.min(...free))] += j.us;
      const best = Math.max(...free), over = b - a - best;
      if (over < 20_000 || over < 0.1 * (R.t1 - R.t0)) continue;
      const mine = new Map<Id, Us>(); for (const s of rec.samples) if (s.thread === long.th && s.t > long.t0 && s.t <= long.t1) { const f = [...rec.stacks[s.stack]].reverse().find(f => rec.frames[f].kind === 'own'); if (f !== undefined) mine.set(f, (mine.get(f) ?? 0) + s.us); }
      const top = [...mine].sort((x, y) => y[1] - x[1])[0], fr = top && rec.frames[top[0]], late = long.t0 - a, last = long.t1 > b - 0.1 * (b - a);
      out.push({
        id: '', key: `workers|${R.name}|threads`, kind: 'workers', certain: { measured: 0, inferred: 0, bound: over }, roots: [i], exemplar: i, at: [long.t0, long.t1], minor: false, cost: [{ root: i, us: over }], weight: over / 2, // the jobs may not all be there at the start
        title: `${R.name} shares its jobs badly between ${n} workers: ${ms(b - a)} for ${ms(work)} of work.`,
        evidence: [
          { text: `${ms(work)} of work divided by ${n} workers is ${ms(work / n)}. With the longest jobs first, all are done after ${ms(best)}.`, root: i, t0: a, t1: b },
          { text: `The longest job takes ${ms(long.us)}. It began ${ms(late)} after the first one${last ? ', and it is among the last to end' : ''}.${fr ? ` Most of its own time is in ${fr.name === '(anonymous)' ? 'the function' : fr.name} at ${fr.file}:${fr.line}.` : ''}`, root: i, t0: long.t0, t1: long.t1 },
        ],
        known: 'bound', how: 'The jobs are measured. How well another order works is not.',
        saving: { us: over, worst: over, verdict: 'bound', replayed: false, text: `Up to ${ms(over)} on this request, with the same work in the same workers.` },
        limits: long.us > work / n ? `The longest job alone: ${ms(long.us)}. More workers do not help until it is split.` : `The best order: ${ms(best)}.`,
        next: last && late > 0.1 * (b - a) ? 'Start the longest jobs first.' : long.us > work / n ? 'Split the longest job.' : 'Give each worker its next job as soon as it is free.',
      });
    }
  }

  // A replay costs about one pass over all runs. Give it to the findings with the most to save.
  const rank = (a: Finding, b: Finding) => +a.minor - +b.minor || b.weight - a.weight || (a.kind === 'off-path-cpu' ? -1 : 0);
  out.sort(rank);
  // By the size of the recording, not by the clock: the same recording gives the same findings each time.
  let left = opts.replays ?? Math.max(2, Math.min(12, Math.floor(1.2e6 / Math.max(1, runs.length))));
  for (const f of out) {
    if (!f.change || f.minor || left-- <= 0) continue;
    const on = judge.get(f) ?? { ex: f.exemplar, roots: f.roots }, r = replay(f.change), o = r.of(on.ex), guess = doubt.has(f);
    /** What the change saves on a request. With a guess on the path the least is nothing, so it is the most that the replay allows. */
    const saves = (x: typeof o) => Math.max(0, guess && x.verdict === 'bound' ? x.was - x.low : x.saves);
    if (o.verdict === 'invalid') { f.limits = o.why; continue; }
    if (o.verdict === 'bound' && f.change.some(c => 'capacity' in c) && o.was - o.low < 0.01 * o.was) continue; // the replay cannot show it: the time in the ledger stays, as the most
    // The sum over the requests counts each saved time once: a caller (a page load) saves what the request that it called saves,
    // so it adds only what it saves above that.
    const total = (of: (x: typeof o) => Us) => {
      const got = new Map<Id, Us>(), under = new Map<Id, Us>(); let us = 0;
      for (const i of on.roots) { const x = r.of(i); if (x.verdict !== 'invalid') got.set(i, Math.max(0, of(x))); }
      for (const [i, v] of got) { const p = roots[i].parent ?? -1; if (p >= 0 && got.has(p)) under.set(p, Math.max(under.get(p) ?? 0, v)); }
      for (const [i, v] of got) us += Math.max(0, v - (under.get(i) ?? 0));
      return us;
    };
    const us = total(saves), most = o.verdict === 'bound' ? total(x => x.verdict === 'bound' ? x.was - x.low : x.saves) : us;
    const more = us > 1.05 * f.cost.reduce((v, c) => v + c.us, 0);
    // A bound: the time lies between two replays. "Up to" names the better one.
    const best = o.verdict === 'bound' ? Math.max(0, o.was - o.low) : o.saves;
    const range = !guess && o.verdict === 'bound' && o.saves > 0 && best > 1.05 * o.saves;
    // The unchanged replay of this request is a little off: the saving is good to about that much.
    const about = o.verdict === 'replay' && o.off > 0.01 * o.was;
    // The replay can show no gain for the example request, or a small loss: other work takes the time that is free.
    if (best <= 0) f.saving = { us: Math.max(us, 0), worst: 0, verdict: o.verdict, replayed: true, text: us > 0 ? `None on this request in the replay: other work takes the free time. ${ms(us)} over all requests.` : 'None in the replay: other work takes the free time.' };
    else f.saving = { us: Math.max(us, 0), worst: o.saves > 0 && !guess ? o.saves : best, verdict: o.verdict, replayed: true, text: f.saving.text.replace(/^(Up to )?[\d,.]+ ms/, range ? `Between ${ms(o.saves)} and ${ms(best)}` : `${o.verdict === 'bound' ? 'Up to ' : about ? 'About ' : ''}${ms(best)}`) + (about ? ` The replay of this request is ${Math.round(100 * o.off / o.was)}% off.` : '') };
    if (most > 1.05 * us) f.saving.most = { us: most, worst: best };
    f.weight = Math.max(0, (tenth.has(f) ? 5 * f.saving.us : f.saving.us) - (about ? o.off : 0));
    if (o.verdict === 'bound') f.limits = o.why;
    else if (runs.length <= 200_000) { const lim = r.limit(on.ex); if (lim && lim.now >= 0.1 * o.now) f.limits = `Then ${CAUSE_TEXT[lim.cause]} takes ${ms(lim.now)} of the ${ms(o.now)}${lim.now > 1.01 * lim.was ? `. It was ${ms(lim.was)}` : ''}.`; }
    // More than the time in the ledgers: a request that waited behind another late request also runs sooner.
    if (more) f.limits = `${f.limits} Over all requests the fix can save more than the time lost here: a request that waited behind another late request also runs sooner.`.trim();
  }
  // What is on the path only by a guess can save nothing. So each number of such a finding is the most, and it ranks as if half of the guess is right.
  for (const [f, share] of doubt) {
    f.weight *= 1 - share / 2; if (f.saving.worst <= 0) continue;
    f.saving.verdict = 'bound'; f.saving.text = `Up to ${f.saving.text.replace(/^(Up to |About )/, '')} ${share > 0.5 ? 'It can be nothing: the path to this code is a guess.' : 'It can be less: the path to a part of this code is a guess.'}`;
  }
  // With no replay, a time is the time in the ledgers: the most that a fix can save. Say so.
  for (const f of out) if (!f.saving.replayed && f.saving.us > 0 && /^[\d,.]+ ms/.test(f.saving.text)) { f.saving.text = `Up to ${f.saving.text}`; f.saving.verdict = 'bound'; }
  out.sort(rank);
  // Code that is known to be on the path goes before code that is there by a guess, when it takes more than the known part of that code and at least half of all of it.
  for (const [f, share] of doubt) if (!f.minor) {
    const at = out.indexOf(f), us = (x: Finding) => x.cost.reduce((a, c) => a + c.us, 0), to = out.findLastIndex(x => x.kind === 'own-code' && !x.minor && !doubt.has(x) && us(x) >= us(f) * Math.max(0.5, 1.05 * (1 - share)));
    if (to > at) { out.splice(at, 1); out.splice(to, 0, f); }
  }
  out.forEach((f, i) => f.id = `F${i + 1}`);
  return out;
}

/** A wait of a native thread that another thread or process can end, with no record of who did. A sleep and a call to the disk end by themselves. */
function unended(g: Graph, s: Seg): boolean {
  const n = s.node < 0 ? undefined : g.rec.nodes[s.node], th = !n || s.thread >= 0 ? -1 : g.rec.runs[firstRun(g, s.node)]?.thread ?? -1;
  return th >= 0 && g.rec.threads[th].runtime === 'native' && (s.cause === 'io' || s.cause === 'net' || s.cause === 'child' || (n!.io?.detail ?? n!.type).endsWith('[inferred]'));
}

/** For each thread, the times in which its code can be on a path and the recording does not know it: a time that nothing explains, a wait
 *  for an answer that may have been there while the thread was busy, a native wait that nobody is seen to end, and a time in no run, such as a module that the runtime starts with
 *  no step around it. Before a job of a pool thread on the path, all other code can be what gave it that job. Nobody can say that such code saves nothing. The findings and the page both ask here. */
export function maybe(g: Graph, ledgers: Ledger[]): [Us, Us][][] {
  const { runs, threads } = g.rec, out: [Us, Us][][] = threads.map(() => []);
  for (const L of ledgers) {
    const job = L.segs.filter(s => s.thread >= 0 && threads[s.thread].pool).reduce((t, s) => Math.max(t, s.t1), -1);
    if (job >= 0) for (const w of out) w.push([L.segs.reduce((t, s) => Math.min(t, s.t0), Infinity), job]);
  }
  for (const L of ledgers) for (const s of L.segs) {
    const [a, b] = s.span ?? [s.t0, s.t1];
    if (s.cause === 'unknown' || s.guess || unended(g, s)) for (const w of out) w.push([a, b]); else if (s.stall > 0) out[runs[firstRun(g, s.node)].thread].push([a, b]);
  }
  threads.forEach((x, th) => { if (!x.loop) return; let t = 0; for (let i = g.trAt[th]; i < g.trAt[th + 1]; i++) { if (runs[i].t0 > t) out[th].push([t, runs[i].t0]); t = Math.max(t, runs[i].t1); } out[th].push([t, Infinity]); });
  return out;
}

/** CPU that no root waited for: not on a path as own code, and not ahead of a root in a queue. A faster version saves nothing. */
function offPath(g: Graph, ledgers: Ledger[]): Finding | undefined {
  const rec = g.rec, { samples, runs, nodes } = rec, T = rec.threads.length;
  const wins: [Us, Us][][] = Array.from({ length: T }, () => []);
  let n = 0;
  for (const L of ledgers) { if (!L.open) n++; for (const s of L.segs) if (s.thread >= 0 && s.by.node >= 0 && (s.cause === 'run' || s.cause === 'self' || s.cause === 'queued' || s.doing === 'run')) wins[s.thread].push(s.span ? [s.span[0], s.span[1]] : [s.t0, s.t1 + (s.ours ?? 0)]); }
  maybe(g, ledgers).forEach((l, th) => { for (const w of l) wins[th].push(w); });
  for (const w of wins) { w.sort((a, b) => a[0] - b[0]); let k = 0; for (const x of w) { if (k && x[0] <= w[k - 1][1]) w[k - 1][1] = Math.max(w[k - 1][1], x[1]); else w[k++] = x; } w.length = k; }
  const total = new Map<Id, number>(), on = new Map<Id, number>(), at = new Int32Array(T);
  let all = 0;
  const add = (th: Id, fn: Id, t0: Us, t1: Us) => {
    const w = wins[th];
    while (at[th] < w.length && w[at[th]][1] <= t0) at[th]++;
    let o = 0;
    for (let k = at[th]; k < w.length && w[k][0] < t1; k++) o += Math.min(w[k][1], t1) - Math.max(w[k][0], t0);
    all += t1 - t0;
    if (fn < 0) return;
    total.set(fn, (total.get(fn) ?? 0) + t1 - t0); on.set(fn, (on.get(fn) ?? 0) + o);
  };
  if (samples.length) { for (const s of samples) if (!offCpu(rec, s.stack)) add(s.thread, spot(g, s.stack)?.frame ?? -1, s.t - s.us, s.t); }
  else for (const r of runs) add(r.thread, spot(g, stackOf(g, r.node))?.frame ?? -1, r.t0, r.t1);
  let best = -1;
  for (const [fn, us] of total) if (us >= 0.05 * all && us >= 5000 && on.get(fn)! <= 0.02 * us && (best < 0 || us > total.get(best)!)) best = fn;
  if (!n) return undefined;
  // Work of no request, such as a timer, holds the loop of a server. No recorded request came in that time. One that does waits for it.
  // Code that loads the program before its first request is not that: the server does not listen yet.
  const first = Math.min(...rec.roots.filter(r => r.kind !== 'command').map(r => r.t0)), starts = (r: typeof runs[0]) => nodes[r.node].kind === 'entry' || nodes[r.node].kind === 'reaction' && r.t1 <= first;
  const long: Id[] = [];
  if (rec.roots.some(r => r.kind !== 'command')) runs.forEach((r, i) => {
    const d = r.t1 - r.t0, root = nodes[r.node].root;
    if (d < 50_000 || !rec.threads[r.thread].loop || root >= 0 && rec.roots[root].kind !== 'command' || starts(r)) return;
    if (wins[r.thread].reduce((s, w) => s + Math.max(0, Math.min(w[1], r.t1) - Math.max(w[0], r.t0)), 0) <= 0.02 * d) long.push(i);
  });
  // The longest first. One with no code of the program in it names nothing to change.
  for (const i of long.sort((a, b) => runs[b].t1 - runs[b].t0 - runs[a].t1 + runs[a].t0)) {
    // From the start of the run, go down while one function has most of it. A helper that several functions call gives way to its caller.
    const r = runs[i], block = r.t1 - r.t0, path: Id[] = [];
    let l = samples.filter(s => s.thread === r.thread && s.t > r.t0 && s.t - s.us < r.t1 && !offCpu(rec, s.stack)).map(s => ({ us: s.us, fns: [...new Set((rec.stacks[s.stack] ?? []).filter(f => rec.frames[f].kind === 'own').map(f => g.fn[f]))] }));
    const sum = l.reduce((s, x) => s + x.us, 0);
    for (;;) {
      const by = new Map<Id, number>(); for (const x of l) if (path.length < x.fns.length) by.set(x.fns[path.length], (by.get(x.fns[path.length]) ?? 0) + x.us);
      const most = [...by].find(x => x[1] >= 0.8 * sum)?.[0]; if (most === undefined) break;
      l = l.filter(x => x.fns[path.length] === most); path.push(most);
    }
    while (path.length > 1 && (g.callers.get(path.at(-1)!)?.size ?? 0) >= 2) path.pop();
    const fn = path.at(-1);
    if (fn !== undefined) {
      const name = fnName(rec, fn), cpu = samples.reduce((s, x) => s + (!offCpu(rec, x.stack) && rec.stacks[x.stack]?.some(f => g.fn[f] === fn) ? x.us : 0), 0);
      return {
        id: '', key: `off-path-cpu|${frameKey(rec, fn)}`, kind: 'off-path-cpu', certain: { measured: block, inferred: 0, bound: 0 }, roots: [], exemplar: -1, at: [r.t0, r.t1], cost: [], weight: block / 10,
        title: `${name} held the event loop for ${ms(block)}, and no recorded request waited for it.`,
        evidence: [{ text: `${frameText(rec, fn)} and the code that it calls used ${ms(cpu)} of CPU in all, ${Math.round(100 * cpu / all)}% of it.`, frame: fn }],
        known: 'measured', how: 'The recorder timed the longest run of no request that has code of the program. Samples name its function.', minor: false,
        saving: { us: 0, worst: 0, verdict: 'replay', replayed: false, text: `0 ms for the recorded requests. One that comes in that time waits up to ${ms(block)}.` },
        limits: 'How often a request comes in that time is not known.', next: `Divide ${name} into short parts, or move it to a worker thread.`,
      };
    }
  }
  if (best < 0) return undefined;
  const us = total.get(best)!, name = fnName(rec, best);
  return {
    id: '', key: `off-path-cpu|${frameKey(rec, best)}`, kind: 'off-path-cpu', certain: { measured: samples.length ? 0 : total.get(best)!, inferred: samples.length ? total.get(best)! : 0, bound: 0 }, roots: [], exemplar: -1, at: [0, 0], cost: [], weight: 0,
    title: `Do not optimize ${name}. It is ${Math.round(100 * us / all)}% of CPU and on no critical path.`,
    evidence: [{ text: `${frameText(rec, best)} used ${ms(us)} of CPU.`, frame: best }, { text: `${ms(on.get(best)!)} of that is on the path of any of ${plural(n, 'request')}.` }],
    known: samples.length ? 'inferred' : 'measured', how: samples.length ? 'Samples are joined to the runs of each ledger.' : 'Runs are joined to each ledger.', minor: false,
    saving: { us: 0, worst: 0, verdict: 'replay', replayed: false, text: '0 ms for every recorded request, at any speed-up.' },
    limits: 'No recorded request waits for this code.', next: 'None, if the time of requests is what matters. Ignore its rank in the flame graph.',
  };
}
