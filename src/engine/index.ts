/** The analysis engine. `analyze(rec)` gives the CLI and the page the same answers. Nothing here reads a file or needs Node. */
import type { Recording, Id, Us } from '../recording.ts';
import { graph, where, CAUSES, type Cause } from './graph.ts';
import { ledger, deep, type Ledger, type Seg, type Deep } from './ledger.ts';
import { replayer, type Change, type Replay } from './replay.ts';
import { blame, type Blame } from './blame.ts';
import { cohort, type Cohort, type CohortItem } from './cohort.ts';
import { findings, RUNTIME, type Finding } from './findings.ts';
import { stalls, type Stall } from './stalls.ts';

export { graph, site, frameText, spot, stackOf, where, CAUSES, ready, pieces } from './graph.ts';
export type { Cause, Graph, Res, Hd } from './graph.ts';
export { ledger, steps, deep } from './ledger.ts';
export type { Ledger, Seg, Off, Culprit, Step, Deep } from './ledger.ts';
export { replayer } from './replay.ts';
export type { Change, Replay, Outcome, Verdict, Limit } from './replay.ts';
export { blame } from './blame.ts';
export type { Blame, BlameRow, BlameGroup, How } from './blame.ts';
export { cohort } from './cohort.ts';
export type { Cohort, CohortRow, CohortItem } from './cohort.ts';
export { findings, CAUSE_TEXT, ms } from './findings.ts';
export type { Finding, Evidence, Kind } from './findings.ts';
export { stalls, fnsIn } from './stalls.ts';
export type { Stall } from './stalls.ts';

/** Roots of one name. Times are of the roots that ended. */
export type RootGroup = { name: string; roots: Id[]; open: number; failed: number; p50: Us; p95: Us; max: Us; /** Sum of every ledger, by cause. */ totals: Partial<Record<Cause, Us>> };

export type Analysis = ReturnType<typeof analyze>;

/** Everything is made at first use and kept. One ledger costs time in proportion to its path; the replay plan is made once. */
export function analyze(rec: Recording) {
  const g = graph(rec), kept: Ledger[] = [], R = replayer(rec, i => of(i));
  const of = (i: Id, end?: Us): Ledger => end === undefined ? kept[i] ??= ledger(rec, i) : ledger(rec, i, end);
  let all: Ledger[] | undefined, bl: Blame | undefined, fs: Finding[] | undefined, gs: RootGroup[] | undefined, st: Stall[] | undefined;
  const ledgers = () => all ??= rec.roots.map((_, i) => of(i));
  /** Who or what a segment blames, in words: a root's name, a resource, a call, a place in the code. */
  const culprit = (s: Seg): string => {
    const nd = s.node >= 0 ? rec.nodes[s.node] : undefined;
    if (s.by.resource >= 0) return g.resources[s.by.resource].name;
    if (s.via) return rec.roots[s.via.root].name;
    if (s.cause === 'queued' || s.cause === 'self') return s.by.root >= 0 ? rec.roots[s.by.root].name : s.by.node >= 0 ? 'code of no request' : 'nothing recorded';
    if (s.inside !== undefined) return rec.roots[s.inside].name;
    // Never a type name of the runtime (TCPWRAP): the cause says as much in plain words.
    return (g.spanOf.has(s.node) ? rec.spans[g.spanOf.get(s.node)!].name : '') || nd?.io?.detail || where(g, s.node) || (nd && !RUNTIME.test(nd.type) ? nd.type : '');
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
  return {
    rec, graph: g,
    /** Recorded resources and holds, then the inferred ones. Segments and changes index these. */
    resources: g.resources, holds: g.holds,
    ledger: of, ledgers, culprit, groups,
    /** The ledger of a root with each call that another recorded process answered opened: that root's own segments in its place. */
    deep: (i: Id): Deep[] => deep(of(i), r => of(r)),
    blame: () => bl ??= blame(g, ledgers()),
    /** Each stretch in which one culprit held a thread while others were ready, by time waited. Their sum is the loop part of `blame()`. */
    stalls: (): Stall[] => st ??= stalls(g, ledgers()),
    /** The slow 5% of the roots of one name against the middle. Failed and unfinished roots are left out. `ids`: only these roots. */
    cohort: (name: string, ids?: Id[]): Cohort => cohort(name, (ids ?? rec.roots.map((_, i) => i)).flatMap((i): CohortItem[] => {
      const r = rec.roots[i];
      if (!r || r.name !== name || r.t1 < 0 || r.failed) return [];
      const L = of(i), parts: Record<string, Record<string, number>> = {}, inner: Record<string, Record<string, number>> = {};
      for (const s of L.segs) {
        const p = parts[s.cause] ??= {}, k = culprit(s); p[k] = (p[k] ?? 0) + s.t1 - s.t0;
        if (s.inside === undefined) continue;
        // The call was answered by a recorded root: its ledger says where the time went. Time on the wire stays with this cause.
        const q = inner[s.cause] ??= {};
        for (const x of deep({ ...L, segs: [s] }, of)) { if (!x.in.length && !x.wire) continue; const key = x.wire ? '\ntransit' : `${rec.roots[x.in[x.in.length - 1]].name}\n${x.cause}`; q[key] = (q[key] ?? 0) + x.t1 - x.t0; }
      }
      return [{ root: i, elapsed: r.t1 - r.t0, totals: L.totals, parts, inner, attrs: r.attrs }];
    })),
    findings: (opts?: { replays?: number }): Finding[] => opts ? findings(g, ledgers(), R.replay, opts) : fs ??= findings(g, ledgers(), R.replay),
    replay: (changes: Change[]): Replay => R.replay(changes),
    /** True when the unchanged replay gives back the recorded time of the root within 1%. */
    gate: R.gate,
  };
}
