/** How the slow 5% of one kind of root differ from the middle. Each ledger sums to its elapsed time, so the differences by cause
 *  sum to the gap between the two means. */
import type { Id } from '../recording.ts';

export type CohortItem = {
  root: Id; elapsed: number;
  totals: Record<string, number>;
  /** By cause, then by culprit: the same time, split. */
  parts?: Record<string, Record<string, number>>;
  /** By cause, for the calls that another recorded root answered: the time inside that root, by `who\ncause` from its own
   *  ledger, and the time outside it as `\ntransit`. */
  inner?: Record<string, Record<string, number>>;
  attrs?: Record<string, string | number>;
};
export type CohortRow = {
  cause: string;
  slow: number; mid: number; diff: number;
  /** 95% interval of `diff`, from resampling both groups. */
  range: [number, number];
  /** Share of the slow roots where this cause alone is more than the middle's median elapsed time. */
  spread: number;
  culprits: { culprit: string; diff: number }[];
  /** Where the difference went inside the roots that answered these calls: `who` is the root that the time passed in, `cause` is
   *  from its own ledger. Largest difference first. */
  inside: { cause: string; middle: number; slow: number; diff: number; who: string }[];
  /** The difference of those calls that no answering root explains: the time between the two processes. `diff` less `transit` and
   *  the `inside` differences is the part in calls that no recorded root answered. */
  transit: number;
};
export type Cohort = {
  name: string; n: number;
  /** False below 40 roots: there is no comparison, only `slowest`. */
  enough: boolean;
  slow: Id[]; mid: Id[]; slowest: Id[];
  slowMean: number; midMean: number; gap: number;
  /** Largest difference first. The `diff` values sum to `gap`. */
  rows: CohortRow[];
  /** Values that the slow roots have more often: P(value | slow) / P(value | all). */
  lift: { attr: string; value: string; lift: number; slow: number; all: number }[];
};

const mean = (items: CohortItem[], f: (x: CohortItem) => number) => items.reduce((s, x) => s + f(x), 0) / (items.length || 1);

export function cohort(name: string, items: CohortItem[]): Cohort {
  const by = [...items].sort((a, b) => a.elapsed - b.elapsed), n = by.length;
  const out: Cohort = { name, n, enough: n >= 40, slow: [], mid: [], slowest: by.slice(-3).reverse().map(x => x.root), slowMean: 0, midMean: 0, gap: 0, rows: [], lift: [] };
  if (!out.enough) return out;
  const S = by.slice(n - Math.ceil(n * 0.05)), M = by.slice(Math.floor(n * 0.4), Math.ceil(n * 0.6));
  out.slow = S.map(x => x.root); out.mid = M.map(x => x.root);
  out.slowMean = mean(S, x => x.elapsed); out.midMean = mean(M, x => x.elapsed); out.gap = out.slowMean - out.midMean;
  const causes = new Set<string>();
  for (const x of [...S, ...M]) for (const c in x.totals) causes.add(c);
  const median = M[M.length >> 1].elapsed;
  // The same resamples for every cause, so that the resampled differences also sum to the resampled gap.
  let seed = 12345;
  const rand = (k: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 4294967296 * k); };
  const picks = Array.from({ length: 200 }, () => [S.map(() => S[rand(S.length)]), M.map(() => M[rand(M.length)])]);
  for (const c of causes) {
    const get = (x: CohortItem) => x.totals[c] ?? 0, slow = mean(S, get), mid = mean(M, get);
    const d = picks.map(([s, m]) => mean(s, get) - mean(m, get)).sort((a, b) => a - b);
    const culprits = new Set<string>();
    for (const x of [...S, ...M]) for (const k in x.parts?.[c]) culprits.add(k);
    const keys = new Set<string>();
    for (const x of [...S, ...M]) for (const k in x.inner?.[c]) if (k !== '\ntransit') keys.add(k);
    const inside = [...keys].map(k => {
      const [who, cause] = k.split('\n'), at = (x: CohortItem) => x.inner?.[c]?.[k] ?? 0, sl = mean(S, at), mi = mean(M, at);
      return { cause, middle: mi, slow: sl, diff: sl - mi, who };
    }).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    out.rows.push({
      inside, transit: mean(S, x => x.inner?.[c]?.['\ntransit'] ?? 0) - mean(M, x => x.inner?.[c]?.['\ntransit'] ?? 0),
      cause: c, slow, mid, diff: slow - mid, range: [d[4], d[194]], spread: S.filter(x => get(x) > median).length / S.length,
      culprits: [...culprits].map(k => ({ culprit: k, diff: mean(S, x => x.parts?.[c]?.[k] ?? 0) - mean(M, x => x.parts?.[c]?.[k] ?? 0) })).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)),
    });
  }
  out.rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  const count = (list: CohortItem[]) => { const m = new Map<string, number>(); for (const x of list) for (const k in x.attrs) { const key = `${k}\n${x.attrs[k]}`; m.set(key, (m.get(key) ?? 0) + 1); } return m; };
  const inS = count(S), inAll = count(by);
  for (const [k, v] of inS) { const [attr, value] = k.split('\n'), slow = v / S.length, all = inAll.get(k)! / n; out.lift.push({ attr, value, lift: slow / all, slow, all }); }
  out.lift.sort((a, b) => b.lift - a.lift);
  return out;
}
