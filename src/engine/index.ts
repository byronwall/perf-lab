/** The analysis engine. `analyze(rec)` gives the CLI and the page the same answers. Nothing here reads a file or needs Node. */
import type { Recording, Id, Us } from '../recording.ts';
import { graph, where, CAUSES, type Cause } from './graph.ts';
import { ledger, without, deep, type Ledger, type Seg, type Deep } from './ledger.ts';
import { replayer, type Change, type Replay } from './replay.ts';
import { blame, type Blame } from './blame.ts';
import { cohort, type Cohort, type CohortItem, type Sets } from './cohort.ts';
import { whole, type Whole } from './whole.ts';
import { hot, type Hot } from './hot.ts';
import { findings, maybe, RUNTIME, CAUSE_TEXT, ms, type Finding } from './findings.ts';
import { mix, stalls, type Stall } from './stalls.ts';
import { again, type Asked } from './again.ts';

export { graph, site, frameText, fnName, spot, stackOf, where, CAUSES, ready, pieces } from './graph.ts';
export type { Cause, Graph, Res, Hd } from './graph.ts';
export { ledger, without, steps, deep, arrival, handed } from './ledger.ts';
export type { Ledger, Seg, Off, Culprit, Step, Deep } from './ledger.ts';
export { replayer } from './replay.ts';
export type { Change, Replay, Outcome, Verdict, Limit } from './replay.ts';
export { blame } from './blame.ts';
export type { Blame, BlameRow, BlameGroup, How } from './blame.ts';
export { cohort } from './cohort.ts';
export type { Whole, Place, Calls } from './whole.ts';
export type { Hot, HotRow, HotSelf, Where } from './hot.ts';
export { hot, advice, blocked, kinds, parts, shows, start, tags } from './hot.ts';
export type { Cohort, CohortRow, CohortItem, Sets } from './cohort.ts';
export { findings, CAUSE_TEXT, ms } from './findings.ts';
export type { Finding, Evidence, Kind } from './findings.ts';
export { stalls, fnsIn, mix, ranIn } from './stalls.ts';
export type { Stall } from './stalls.ts';
export type { Again, Asked } from './again.ts';

/** Roots of one name. Times are of the roots that ended. */
export type RootGroup = { name: string; roots: Id[]; open: number; failed: number; p50: Us; p95: Us; max: Us; /** Sum of every ledger, by cause. */ totals: Partial<Record<Cause, Us>> };

export type Pair = { /** Ids of two findings. */ a: string; b: string; alone: [Us, Us]; both: Us };
export type Analysis = ReturnType<typeof analyze>;

/** Everything is made at first use and kept. One ledger costs time in proportion to its path; the replay plan is made once. */
export function analyze(rec: Recording) {
  const g = graph(rec), kept: Ledger[] = [], raw: Ledger[] = [], R = replayer(rec, i => raw[i] ??= ledger(rec, i)); // the recorder's work is in the length of a run, and the replay needs that whole
  const of = (i: Id, end?: Us): Ledger => end === undefined ? kept[i] ??= without(g, ledger(rec, i)) : without(g, ledger(rec, i, end));
  let all: Ledger[] | undefined, bl: Blame | undefined, fs: Finding[] | undefined, gs: RootGroup[] | undefined, st: Stall[] | undefined, ag: Asked | undefined, wh: Whole | undefined, ho: Hot | undefined;
  const ledgers = () => all ??= rec.roots.map((_, i) => of(i));
  /** Who or what a segment blames, in words: a root's name, a resource, a call, a place in the code. */
  const culprit = (s: Seg): string => {
    const nd = s.node >= 0 ? rec.nodes[s.node] : undefined;
    if (s.by.resource >= 0) return g.resources[s.by.resource].name;
    if (s.via) return rec.roots[s.via.root].name;
    if (s.cause === 'queued' || s.cause === 'self') return s.by.root >= 0 ? rec.roots[s.by.root].name : s.by.node >= 0 ? 'code of no request' : 'nothing recorded';
    if (s.inside !== undefined) return rec.roots[s.inside].name;
    if (s.cause === 'recorder') return 'perfly';
    // Code that ran is the function that the samples name, or the place where it was made: not the call that it made or waited for.
    if (s.cause === 'run') return (s.t1 - s.t0 >= 1000 && s.thread >= 0 && mix(g, s.thread, [[s.t0, s.t1 + (s.ours ?? 0)]]).name?.text) || where(g, s.node);
    // Never a type name of the runtime (TCPWRAP): the cause says as much in plain words.
    return (g.spanOf.has(s.node) ? rec.spans[g.spanOf.get(s.node)!].name : '') || nd?.io?.detail || where(g, s.node) || (nd && !RUNTIME.test(nd.type) && nd.type !== nd.kind ? nd.type : '');
  };
  const groups = (): RootGroup[] => {
    if (gs) return gs;
    const by = new Map<string, RootGroup>();
    rec.roots.forEach((r, i) => {
      let x = by.get(r.name);
      if (!x) by.set(r.name, x = { name: r.name, roots: [], open: 0, failed: 0, p50: 0, p95: 0, max: 0, totals: {} });
      x.roots.push(i);
      if (r.failed) x.failed++;
      if (r.t1 < 0) { x.open++; return; }
      const t = of(i).totals;
      for (const c of CAUSES) if (t[c]) x.totals[c] = (x.totals[c] ?? 0) + t[c]!;
    });
    for (const x of by.values()) {
      const d = x.roots.filter(i => rec.roots[i].t1 >= 0).map(i => rec.roots[i].t1 - rec.roots[i].t0).sort((a, b) => a - b);
      const q = (p: number) => d.length ? d[Math.min(d.length - 1, Math.ceil(p * d.length) - 1)] : 0;
      x.p50 = q(0.5); x.p95 = q(0.95); x.max = d[d.length - 1] ?? 0;
    }
    return gs = [...by.values()].sort((a, b) => b.p95 - a.p95);
  };
  /** The story for the top of the page, in at most 3 sentences: the kind of request that people waited for longest in all, where
   *  most of that time went (also inside the requests that it called), and the first finding that touches it. */
  const headline = (): { text: string; finding?: string }[] => {
    const server = new Set(rec.roots.flatMap((r, i) => r.kind !== 'command' ? [rec.threads[rec.runs[g.nrAt[r.first] < g.nrAt[r.first + 1] ? g.nr[g.nrAt[r.first]] : 0]?.thread ?? 0]?.pid] : []));
    let top: RootGroup | undefined, most = 0;
    for (const x of groups()) {
      // What a person waits for: a root that no other root began. Not the command of a server that has requests.
      const ids = x.roots.filter(i => { const r = rec.roots[i]; return r.t1 >= 0 && (r.parent ?? -1) < 0 && !(r.kind === 'command' && server.size > 0); });
      const sum = ids.reduce((a, i) => a + rec.roots[i].t1 - rec.roots[i].t0, 0);
      if (sum > most) { most = sum; top = { ...x, roots: ids }; }
    }
    if (!top) return [];
    const n = top.roots.length, out: { text: string; finding?: string }[] = [], parts = new Map<string, { us: number; text: string; cause: Cause; at: Set<Id> }>(), touched = new Set<Id>(top.roots);
    const mid = (t: string) => t.length <= 80 ? t : `${t.slice(0, 45)} … ${t.slice(-30)}`;
    for (const i of top.roots) for (const x of deep(of(i), of, [], g)) {
      for (const k of x.in) touched.add(k);
      const c = mid(culprit(x)), who = x.in.length ? rec.roots[x.in[x.in.length - 1]].name : '', by = x.cause;
      const what = x.wire ? 'time between the two processes' : by === 'run' ? 'its own code' : by === 'self' ? 'its own code, one piece in the queue behind another' : by === 'queued' ? `time in the queue of the loop, behind ${c}`
        : by === 'gc' ? 'garbage collection' : by === 'recorder' ? 'the work of perfly itself, not of the program' : by === 'unknown' ? 'time that the recording cannot explain' : by === 'timer' ? `a timer${c ? ` (${c})` : ''}` : by === 'lock' || by === 'pool' || by === 'threadpool' ? `a wait for the ${by === 'threadpool' ? 'thread pool' : `${by} ${c}`}`
        : by === 'shared' || by === 'request' || by === 'process' ? `a wait for work of ${c}` : `a wait for ${CAUSE_TEXT[by]}${c ? ` (${c})` : ''}`;
      const text = who ? `inside ${who}, which it calls: ${what}` : what, e = parts.get(text);
      const at = x.in.length ? x.in[x.in.length - 1] : i;
      if (e) { e.us += x.t1 - x.t0; e.at.add(at); } else parts.set(text, { us: x.t1 - x.t0, text, cause: by, at: new Set([at]) });
    }
    out.push({ text: n === 1 ? `${top.name} took ${ms(most)}.` : `${top.name} ran ${n.toLocaleString('en-US')} times and took ${ms(most)} in all: ${ms(top.p50)} at the middle, ${ms(top.p95)} for the slowest 5%.` });
    const big = [...parts.values()].sort((a, b) => b.us - a.us)[0];
    if (big) out.push({ text: `${ms(big.us)} of that (${Math.round(100 * big.us / most)}%) is ${big.text}.` });
    // The finding that is about that part, if there is one. Else the first that touches these requests.
    const kinds = !big || big.cause === 'recorder' ? '' : big.cause === 'run' ? 'own-code' : big.cause === 'queued' || big.cause === 'self' ? 'loop-blocked' : big.cause === 'lock' || big.cause === 'pool' ? `${big.cause}-wait` : big.cause === 'threadpool' ? 'threadpool-queue'
      : big.cause === 'gc' || big.cause === 'unknown' ? big.cause : big.cause === 'shared' || big.cause === 'request' ? 'other-root' : big.cause === 'process' ? 'workers' : 'slow-wait many-waits serial-awaits slow-branch';
    const ok = (x: Finding) => !x.minor && x.kind !== 'off-path-cpu';
    const f = fnd().find(x => ok(x) && kinds.split(' ').includes(x.kind) && x.roots.some(r => big!.at.has(r))) ?? fnd().find(x => ok(x) && x.roots.some(r => touched.has(r)));
    if (f) out.push({ text: `${f.title} Saving: ${f.saving.text}`, finding: f.id });
    return out;
  };
  const fnd = (): Finding[] => fs ??= findings(g, ledgers(), R.replay);
  /** Fixes that do not add up. For each two of the first 6 findings with a change to replay: the saving of each alone and of both,
   *  over the requests of the two, when the two alone differ from both by over 10%. Less than the sum: they hide the same wait, or the second
   *  waits behind the first. More: each alone only moves the wait to the other. The number of replays goes by the size of the recording, not by the clock: the answer is the same each time. */
  let prs: Pair[] | undefined;
  const pairs = (): Pair[] => {
    if (prs) return prs;
    // k findings cost k replays alone and k(k-1)/2 in pairs.
    const n = Math.floor(2.4e6 / Math.max(1, rec.runs.length)), k = n >= 21 ? 6 : n >= 15 ? 5 : n >= 10 ? 4 : n >= 6 ? 3 : n >= 3 ? 2 : 0;
    const top = fnd().filter(f => f.change && !f.minor).slice(0, k), out: Pair[] = [];
    // Each saving is over the requests of the two findings, the same set for all three replays. A request that gets slower counts as 0.
    // A finding whose replay is not valid on its example has no number to add.
    const reps = top.map(f => { const r = R.replay(f.change!); return r.of(f.exemplar).verdict === 'invalid' ? undefined : r; });
    const over = (r: Replay, ids: Set<Id>) => { let us = 0; for (const i of ids) { const o = r.of(i); if (o.verdict !== 'invalid') us += Math.max(0, o.saves); } return us; };
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) {
      const A = reps[i], B = reps[j];
      if (!A || !B) continue;
      const ids = new Set([...top[i].roots, ...top[j].roots]), AB = R.replay([...top[i].change!, ...top[j].change!]);
      if (AB.of(top[i].exemplar).verdict === 'invalid' || AB.of(top[j].exemplar).verdict === 'invalid') continue;
      const alone: [Us, Us] = [over(A, ids), over(B, ids)], both = over(AB, ids), sum = alone[0] + alone[1];
      if (Math.abs(both - sum) > 0.1 * Math.max(both, sum) && Math.abs(both - sum) >= 1000) out.push({ a: top[i].id, b: top[j].id, alone, both });
    }
    return prs = out.sort((x, y) => Math.abs(y.both - y.alone[0] - y.alone[1]) - Math.abs(x.both - x.alone[0] - x.alone[1]));
  };
  /** The roots of one name that can be compared, and how many cannot. */
  const sort = (name: string) => {
    const x = { in: [] as Id[], out: { failed: 0, open: 0, nested: 0 } };
    rec.roots.forEach((r, i) => {
      if (r.name !== name) return;
      let up = r.parent ?? -1; for (let k = 0; k < 100 && up >= 0 && rec.roots[up].name !== name; k++) up = rec.roots[up].parent ?? -1;
      if (r.t1 < 0) x.out.open++; else if (r.failed) x.out.failed++; else if (up >= 0 && up !== i) x.out.nested++; else x.in.push(i);
    });
    return x;
  };
  return {
    headline, pairs,
    rec, graph: g,
    /** Recorded resources and holds, then the inferred ones. Segments and changes index these. */
    resources: g.resources, holds: g.holds,
    ledger: of, ledgers, culprit, groups,
    /** The ledger of a root with each call that another recorded process answered opened: that root's own segments in its place. */
    deep: (i: Id): Deep[] => deep(of(i), r => of(r), [], g),
    /** Where the time of the whole recording is: code by CPU, and calls for files and commands. */
    whole: (): Whole => wh ??= whole(g),
    /** Where the CPU time of the whole recording is, in every kind of code. */
    hot: (): Hot => ho ??= hot(g),
    blame: () => bl ??= blame(g, ledgers()),
    /** Each stretch in which one culprit held a thread while others were ready, by time waited. Their sum is the loop part of `blame()`. */
    stalls: (): Stall[] => st ??= stalls(g, ledgers()),
    /** One set of roots of one name against another: the slowest 5% against the middle, or the sets that the caller picks. Left out: roots
     *  that failed or did not end, and a root that another of the same name began, since its time is a part of that one's. */
    cohort: (name: string, sets?: Sets): Cohort => cohort(name, sort(name).in.map((i): CohortItem => {
      const r = rec.roots[i];
      const L = of(i), parts: Record<string, Record<string, number>> = {}, inner: Record<string, Record<string, number>> = {};
      for (const s of L.segs) {
        const p = parts[s.cause] ??= {}, k = culprit(s); p[k] = (p[k] ?? 0) + s.t1 - s.t0;
        if (s.inside === undefined) continue;
        // The call was answered by a recorded root: its ledger says where the time went. Time on the wire stays with this cause.
        const q = inner[s.cause] ??= {};
        for (const x of deep({ ...L, segs: [s] }, of, [], g)) { if (!x.in.length && !x.wire) continue; const key = x.wire ? '\ntransit' : `${rec.roots[x.in[x.in.length - 1]].name}\n${x.cause}`; q[key] = (q[key] ?? 0) + x.t1 - x.t0; }
      }
      return { root: i, elapsed: r.t1 - r.t0, totals: L.totals, parts, inner, attrs: r.attrs };
    }), sets),
    /** Why roots of one name are not in `cohort`. */
    left: (name: string) => sort(name).out,
    findings: (opts?: { replays?: number }): Finding[] => opts ? findings(g, ledgers(), R.replay, opts) : fs ??= findings(g, ledgers(), R.replay),
    /** What was asked for many times. A list apart from `findings()`: its rank is by calls, and the findings stay as they are. */
    again: (): Asked => ag ??= again(g),
    /** Times of each thread in which its code can be on the path of these roots, and the recording does not know it. */
    maybe: (ids: Id[]) => maybe(g, ids.map(i => of(i))),
    replay: (changes: Change[]): Replay => R.replay(changes),
    replayer: R,
    /** How far the unchanged replay of a root is from its recorded time: `off` in microseconds, `share` of that time. */
    gate: R.gate,
  };
}
