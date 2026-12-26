/** How one set of events of a kind differs from another: at the start, the slowest 5% from the middle. Each ledger sums to its elapsed
 *  time, so the differences by cause sum to the gap between the two means. */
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
  picked: number; base: number; diff: number;
  /** True when this cause sets the two apart. Else the difference is what chance, or the choice by time, gives. */
  clear: boolean;
  /** 95% interval of `diff`, from resampling both sets. Absent for sets that were chosen by time: each cause that adds to the time is
   *  larger in them, so the interval leaves out 0 when there is no cause at all. */
  range?: [number, number];
  /** Share of the picked roots where this cause alone is more than the median elapsed time of the base. */
  spread: number;
  culprits: { culprit: string; diff: number }[];
  /** Where the difference went inside the roots that answered these calls: `who` is the root that the time passed in, `cause` is
   *  from its own ledger. Largest difference first. */
  inside: { cause: string; base: number; picked: number; diff: number; who: string }[];
  /** The difference of those calls that no answering root explains: the time between the two processes. `diff` less `transit` and
   *  the `inside` differences is the part in calls that no recorded root answered. */
  transit: number;
};
export type Cohort = {
  name: string; n: number;
  /** few: there is no comparison, only `slowest`, and `why` says why. none: no cause sets the two apart. */
  verdict: 'difference' | 'none' | 'few'; why: string;
  /** All of one set took longer than all of the other, as when a range of time chose them. */
  byTime: boolean;
  picked: Id[]; base: Id[]; slowest: Id[];
  pickedMean: number; baseMean: number; gap: number;
  /** Largest difference first. The `diff` values sum to `gap`. */
  rows: CohortRow[];
  /** Values that the picked roots have more often than chance gives, and at least 5 of them have: P(value | picked) / P(value | all). */
  lift: { attr: string; value: string; lift: number; picked: number; all: number; count: number }[];
  /** With no sets chosen: the next 10% (p85 to p95) against the middle, when another cause is first there. */
  next?: Cohort;
};
/** Two sets of roots. With no `base`: the middle for a set that is all slower or all faster than it, else all the others. */
export type Sets = { picked: Id[]; base?: Id[] };

const LEAST = 40, LEAST_PICKED = 5;
const mean = (items: CohortItem[], f: (x: CohortItem) => number) => items.reduce((s, x) => s + f(x), 0) / (items.length || 1);
const at = (d: number[], p: number) => d[Math.min(d.length - 1, Math.max(0, Math.ceil(p * d.length) - 1))] ?? 0;
/** The chance of `k` or more of `n`, when each has the chance p. */
function tail(n: number, p: number, k: number): number {
  let term = Math.log(1 - p) * n, sum = 0;
  for (let i = 0; i <= n; i++) { if (i >= k) sum += Math.exp(term); term += Math.log((n - i) / (i + 1)) + Math.log(p / (1 - p)); }
  return sum;
}

export function cohort(name: string, items: CohortItem[], sets?: Sets): Cohort {
  const by = [...items].sort((a, b) => a.elapsed - b.elapsed), n = by.length, middle = by.slice(Math.floor(n * 0.4), Math.ceil(n * 0.6));
  if (sets) {
    const P = new Set(sets.picked), B = sets.base && new Set(sets.base), picked = by.filter(x => P.has(x.root)), others = by.filter(x => !P.has(x.root));
    const mid = middle.filter(x => !P.has(x.root));
    return compare(name, by, picked, B ? others.filter(x => B.has(x.root)) : apart(picked, mid) ? mid : others, LEAST_PICKED);
  }
  const out = compare(name, by, by.slice(n - Math.ceil(n * 0.05)), middle, 1);
  if (out.verdict === 'few') return out;
  // The slowest 5% can hide a cause that is not as bad and hits more: it is in the events just below.
  const next = compare(name, by, by.slice(Math.floor(n * 0.85), Math.floor(n * 0.95)), middle, LEAST_PICKED), first = next.rows.find(r => r.clear);
  if (next.verdict === 'difference' && first!.cause !== out.rows.find(r => r.clear)?.cause) out.next = next;
  return out;
}

/** Both lists are in the order of time. */
const apart = (a: CohortItem[], b: CohortItem[]) => a.length > 0 && b.length > 0 && (a[0].elapsed >= b[b.length - 1].elapsed || a[a.length - 1].elapsed <= b[0].elapsed);

function compare(name: string, all: CohortItem[], P: CohortItem[], B: CohortItem[], least: number): Cohort {
  const n = all.length;
  const out: Cohort = { name, n, verdict: 'few', why: '', byTime: apart(P, B), picked: P.map(x => x.root), base: B.map(x => x.root), slowest: all.slice(-5).reverse().map(x => x.root), pickedMean: mean(P, x => x.elapsed), baseMean: mean(B, x => x.elapsed), gap: 0, rows: [], lift: [] };
  out.gap = out.pickedMean - out.baseMean;
  if (n < LEAST) { out.why = `A comparison needs ${LEAST} events: the slowest 5% of fewer is at most two.`; out.picked = out.base = []; return out; }
  if (P.length < least || B.length < least) { out.why = `A comparison needs ${least} events in each set. These have ${P.length} and ${B.length}.`; return out; }
  const causes = new Set<string>(), inP = new Set(P.map(x => x.root)), rest = all.filter(x => !inP.has(x.root));
  for (const x of [...P, ...B]) for (const c in x.totals) causes.add(c);
  const median = B[B.length >> 1].elapsed, big = Math.max(out.pickedMean, out.baseMean);
  // The same resamples for every cause, so that the resampled differences also sum to the resampled gap.
  let seed = 12345;
  const rand = (k: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 4294967296 * k); };
  const picks = out.byTime ? [] : Array.from({ length: 200 }, () => [P.map(() => P[rand(P.length)]), B.map(() => B[rand(B.length)])]);
  for (const c of causes) {
    const get = (x: CohortItem) => x.totals[c] ?? 0, picked = mean(P, get), base = mean(B, get), diff = picked - base;
    const culprits = new Set<string>();
    for (const x of [...P, ...B]) for (const k in x.parts?.[c]) culprits.add(k);
    const keys = new Set<string>();
    for (const x of [...P, ...B]) for (const k in x.inner?.[c]) if (k !== '\ntransit') keys.add(k);
    const inside = [...keys].map(k => {
      const [who, cause] = k.split('\n'), of = (x: CohortItem) => x.inner?.[c]?.[k] ?? 0, p = mean(P, of), b = mean(B, of);
      return { cause, base: b, picked: p, diff: p - b, who };
    }).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    let clear: boolean, range: [number, number] | undefined;
    if (out.byTime) {
      // Slow events have more of each cause that varies, because that is what makes them slow. A cause sets them apart only when they have more
      // of it than its own ordinary spread gives: the upper quarter of the other events, or the lower one, which a cause that many
      // events have does not widen. The limits come from random worlds with no cause and with one (TASK-0256). Two events prove less than fifty.
      const d = rest.map(get).sort((a, b) => a - b), mid = at(d, 0.5), sign = Math.sign(diff), floor = 0.01 * out.baseMean, few = 1 + 1 / P.length;
      const near = Math.max(floor, (sign > 0 ? at(d, 0.75) - mid : mid - at(d, 0.25)) / 0.674), far = Math.max(floor, (sign > 0 ? mid - at(d, 0.25) : at(d, 0.75) - mid) / 0.674);
      clear = Math.abs(out.gap) >= 0.1 * out.baseMean && diff / out.gap >= 0.2 && (Math.abs(diff) > 4 * few * near || Math.abs(diff) > 10 * few * far);
    } else {
      const d = picks.map(([p, b]) => mean(p, get) - mean(b, get)).sort((a, b) => a - b), var1 = (l: CohortItem[]) => { const m = mean(l, get); return mean(l, x => (get(x) - m) ** 2); };
      range = [d[4], d[194]];
      // Three standard errors. A few events do not show how much they vary, so the spread of all events counts when it is larger.
      const every = var1(all), se = Math.sqrt(Math.max(var1(P), every) / P.length + Math.max(var1(B), every) / B.length);
      clear = Math.abs(diff) >= 0.05 * big && Math.abs(diff) > 3 * (1 + 3 / Math.min(P.length, B.length)) * se;
    }
    out.rows.push({
      inside, transit: mean(P, x => x.inner?.[c]?.['\ntransit'] ?? 0) - mean(B, x => x.inner?.[c]?.['\ntransit'] ?? 0),
      cause: c, picked, base, diff, clear, ...(range ? { range } : {}), spread: P.filter(x => get(x) > median).length / P.length,
      culprits: [...culprits].map(k => ({ culprit: k, diff: mean(P, x => x.parts?.[c]?.[k] ?? 0) - mean(B, x => x.parts?.[c]?.[k] ?? 0) })).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)),
    });
  }
  out.rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  out.verdict = out.rows.some(r => r.clear) ? 'difference' : 'none';
  const count = (list: CohortItem[]) => { const m = new Map<string, number>(); for (const x of list) for (const k in x.attrs) { const key = `${k}\n${x.attrs[k]}`; m.set(key, (m.get(key) ?? 0) + 1); } return m; };
  const had = count(P), inAll = count(all);
  for (const [k, v] of had) {
    const cut = k.indexOf('\n'), picked = v / P.length, share = inAll.get(k)! / n;
    // Each value is one more chance to be wrong.
    if (v >= 5 && share < 1 && picked >= 1.5 * share && tail(P.length, share, v) * had.size < 0.01) out.lift.push({ attr: k.slice(0, cut), value: k.slice(cut + 1), lift: picked / share, picked, all: share, count: v });
  }
  out.lift.sort((a, b) => b.lift - a.lift);
  return out;
}
