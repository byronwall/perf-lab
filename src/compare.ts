/** Two recordings of one program: what changed for each kind of event and for each thing that costs time, and whether the machine alone can explain it.
 *
 *  A verdict is a claim about the code, so it rests only on time for which the machine has a limit (checked on recordings of the same code, with and without other programs beside them):
 *  - Own code and the queues behind it, waits for something outside, and the program's own timers. The limit of code and waits is how much longer two fixed pieces of work took on one side than on the other, at the same place of the two spreads, times `SLACK`. A timer is on time.
 *  - The disk, the thread pool, child processes and unknown time have no limit: one other program that writes to the disk made the same save 10 times longer. They are taken to be the same on both sides, so a change in them gives no verdict, and a change in the code beside them still does.
 *  - A queue has no limit either when the machine was not calm: near its limit a program that is 1.3 times slower queued 65 times longer. A whole kind that has less than half of its time in queues is not near it, and there a queue counts as code: to hold it back hid most real fixes.
 *  - In a very busy recording code is put off its core and queues feed on themselves: one pace measured 28 times more time for the same code. So only waits for something outside and timers count there, and with less than half of its time in them it proves nothing.
 *  - A wait for something outside is taken to have the limit of the machine. A database on this machine that waits for a busy disk has not, and no recording of the program shows that. */
import { offCpu } from './engine/graph.ts';
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Cause, type Finding, type Seg } from './engine/index.ts';

export type Verdict = 'faster' | 'slower' | 'no clear difference' | 'the machine can explain it' | 'machine not measured' | 'too few to say' | 'runs less often' | 'runs more often' | 'only before' | 'only after' | 'the load differs' | 'fails more often' | 'fails less often' | 'all failed';
/** A ratio is after / before. */
export type Range = [number, number];
type Judged = {
  verdict: Verdict;
  /** 95% range of the ratio. Absent with too few events. */
  range?: Range;
  /** What the machine alone can make of the ratio. The high end is -1 when there is no limit. */
  machine?: Range;
  /** The change would be clear, but it is in time that other programs can make longer without a limit. */
  shared?: true;
  /** With `shared`: calls to the disk, the thread pool and child processes for each root. A count says something on a busy machine too. */
  calls?: [number, number];
};
export type Change = Judged & {
  name: string;
  /** Roots that ended without a failure. The times are of these. */
  count: [number, number]; failed: [number, number];
  p50: [number, number]; p95: [number, number];
  /** How the times lie: `[step, number of roots]` for each step of a log scale with `STEPS` steps for each factor of 10. */
  bins: [[number, number][], [number, number][]];
  /** Mean time per root by cause, before and after, largest change first. They add up to the mean time of a root. */
  causes: { cause: Cause; was: number; now: number }[];
  mean: [number, number];
};
/** One thing that costs time, such as the queue behind one kind of request. Findings point at it. Its time comes from every ledger, so it does not
 *  depend on which findings passed their limits: a finding that has another key in the second recording is not gone. */
export type Lost = Judged & {
  key: string; name: string; cause: Cause;
  /** Over all roots, or for each root from outside when the two recordings do not have the same number of them. */
  cost: [number, number];
  /** The kind that makes or has this time, when that kind ran a very different number of times: the real reason. */
  ran?: { name: string; count: [number, number]; failed: [number, number] };
  /** The largest finding about it on each side. */
  found: [{ id: string; title: string } | undefined, { id: string; title: string } | undefined];
};
export type Comparison = {
  /** How much longer the same piece of work took on the machine in the second recording. 1 is the same, 0 is not measured. */
  pace: number;
  /** For each recording: how much longer that work took than on the quiet machine. Over `BUSY`, only waits for something outside count. */
  busy: [number, number]; slow: number;
  /** Roots that no other root began, and how many more failed. */
  outside: [number, number]; failedOutside: [number, number]; /** The costs are for each of them. */ each: boolean;
  changes: Change[]; lost: Lost[];
};

export const STEPS = 32, BUSY = 1.4;
/** Under this pace the time in a queue of the program is taken to grow no more than the code does. Over it, a program near its limit can queue without end. */
const CALM = 1.15;
/** A change under this is no change to speak of, however sure it is. */
const SMALL = 0.05;
/** How much more than the two fixed pieces of work a program can feel the machine: its own code, and a wait for a service, which can have a queue of its own. */
const SLACK = { code: 1.2, wait: 1.5 };
const LEAST = 8, ROUNDS = 1000, BLOCKS = 20;
const at = (d: number[], p: number) => d.length ? d[Math.min(d.length - 1, Math.ceil(p * d.length) - 1)] : 0;
const sorted = (d: number[]) => [...d].sort((x, y) => x - y);
const mean = (d: number[]) => d.reduce((s, x) => s + x, 0) / (d.length || 1);

/** A time, and the parts of it that a busy machine can make longer only up to a limit: own code, waits for another machine or service, the program's own timers up to their delay, and queues of the program itself.
 *  The rest has no limit: the disk, the thread pool, child processes and unknown time. Another program can hold each of them up for as long as it likes. */
type Part = [all: number, code: number, wait: number, timer: number, queue: number];
const none = (): Part => [0, 0, 0, 0, 0], add = (to: Part, p?: Part) => { if (p) for (let i = 0; i < to.length; i++) to[i] += p[i]; };
/** `n`: calls of the root to the disk, the thread pool and child processes. */
type One = { t: number; v: number; of: Part; n: number };
/** Draws one side again and again: its time, and the least time `low` that the machine of the other side can have given it. Roots that ran at the same time share their luck, so whole stretches of time are drawn, not single roots. */
function draws(l: One[], low: number[], middle: boolean): ((next: () => number) => [number, number]) | undefined {
  if (l.length < LEAST) return;
  const t0 = Math.min(...l.map(x => x.t)), step = (Math.max(...l.map(x => x.t)) - t0 + 1) / BLOCKS, ids = new Map<number, number>();
  const of = l.map(x => { const b = Math.floor((x.t - t0) / step); return ids.get(b) ?? ids.set(b, ids.size).get(b)!; }), n = ids.size;
  if (n < 5) return;
  const size = new Array<number>(n).fill(0); for (const b of of) size[b]++;
  const stat = (v: number[]) => {
    const sum = new Array<number>(n).fill(0), order = v.map((_, i) => i).sort((i, j) => v[i] - v[j]); v.forEach((x, i) => { sum[of[i]] += x; });
    return (times: number[], all: number) => { if (!middle) return times.reduce((s, k, b) => s + k * sum[b], 0) / all; let k = 0; return v[order.find(i => (k += times[of[i]]) >= all / 2) ?? order[order.length - 1]]; };
  }, time = stat(l.map(x => x.v)), least = stat(low);
  return next => { const times = new Array<number>(n).fill(0); let all = 0; for (let i = 0; i < n; i++) { const b = Math.floor(next() * n); times[b]++; all += size[b]; } return [time(times, all), least(times, all)]; };
}
/** `busy`: see `Comparison`. `loop`, `code`: how many times longer the machine alone can have made a wait, and own code, before than after, and after than before. */
type Pace = { pace: number; busy: [number, number]; slow: number; loop: Range; code: Range };
/** The least time that the machine of the other side can have given each root of side `i`. `kind`: a whole kind, not one thing that costs time. `free`: also give the parts with no limit the limit of code. */
function lows(two: [One[], One[]], i: 0 | 1, { busy, loop, code }: Pace, kind: boolean, free: boolean): number[] {
  const l = two[i], much = busy[i] > BUSY, near = two.some(l => mean(l.map(x => x.of[4])) > mean(l.map(x => x.v)) / 2), calm = Math.max(...busy) <= CALM || (kind && !near), rest = ({ of: [v, c, w, t, q] }: One) => v - c - w - t - (calm ? q : 0);
  if (much && mean(l.map(x => x.of[2] + x.of[3])) < mean(l.map(x => x.v)) / 2) return l.map(() => 0);
  // What has no limit is the same on both sides, or less when this side made fewer calls: then a change of the rest still shows.
  const [here, there] = [i, 1 - i].map(k => { const d = two[k].map(rest); return { us: kind ? at(sorted(d), 0.5) : mean(d), n: mean(two[k].map(x => x.n)) }; }), same = here.us ? Math.min(1, there.us / here.us * (there.n > here.n ? here.n / there.n : 1)) : 0;
  return l.map(x => { const [, c, w, t, q] = x.of; return w / loop[i] + t / (1 + SMALL) + (much ? 0 : (c + (calm ? q : 0)) / code[i] + rest(x) * (free ? 1 / code[i] : same)); });
}
/** The 95% range of the ratio, by drawing each side again many times, and what the machine alone can make of it: the change is clear when 97.5% of the draws lie beyond the least time of the other side. The draws are always the same. */
function ranges(a: One[], b: One[], p: Pace, kind: boolean, free = false): { range: Range; machine: Range } | undefined {
  const A = draws(a, lows([a, b], 0, p, kind, free), kind), B = draws(b, lows([a, b], 1, p, kind, free), kind); if (!A || !B) return;
  let seed = 1; const next = () => (seed = seed * 48271 % 2147483647) / 2147483647, over = (y: number, x: number) => x ? y / x : y ? 1e6 : 1, r: number[] = [], down: number[] = [], up: number[] = [];
  for (let i = 0; i < ROUNDS; i++) { const [y, y0] = B(next), [x, x0] = A(next); r.push(over(y, x)); down.push(over(y, x0)); up.push(over(y0, x)); }
  const range: Range = [at(sorted(r), 0.025), at(sorted(r), 0.975)], lo = range[1] / at(sorted(down), 0.975), hi = at(sorted(up), 0.025);
  return { range, machine: [Math.min(1, lo), hi ? Math.max(1, range[0] / hi) : -1] };
}
function judge(a: One[], b: One[], p: Pace, kind: boolean): Judged {
  // The two folders the other way round must give the same answer the other way round.
  const sum = (l: One[]) => l.reduce((s, x) => s + x.v, 0); if (sum(a) > sum(b)) {
    const j = judge(b, a, { ...p, busy: [p.busy[1], p.busy[0]], loop: [p.loop[1], p.loop[0]], code: [p.code[1], p.code[0]] }, kind), over = (x: number) => 1 / Math.max(x, 1e-6), { range: r, machine: m } = j;
    return { ...j, verdict: j.verdict === 'faster' ? 'slower' : j.verdict === 'slower' ? 'faster' : j.verdict, range: r && [over(r[1]), over(r[0])], machine: m && [m[1] < 0 ? 0 : 1 / m[1], m[0] ? 1 / m[0] : -1], ...(j.calls && { calls: [j.calls[1], j.calls[0]] as [number, number] }) };
  }
  const x = ranges(a, b, p, kind); if (!x) return { verdict: 'too few to say' };
  const { range: r, machine: m } = x, verdict = (m: Range): Verdict => r[1] < m[0] ? 'faster' : m[1] > 0 && r[0] > m[1] ? 'slower' : 'the machine can explain it', v = verdict(m);
  if (!p.pace) return { verdict: r[0] <= 1 && r[1] >= 1 ? 'no clear difference' : 'machine not measured', range: r };
  if ((r[0] <= 1 && r[1] >= 1) || (r[0] > 1 / (1 + SMALL) && r[1] < 1 + SMALL)) return { verdict: 'no clear difference', range: r, machine: m };
  return { verdict: v, range: r, machine: m, ...(!clear({ verdict: v }) && clear({ verdict: verdict(ranges(a, b, p, kind, true)!.machine) }) && { shared: true as const, calls: [mean(a.map(x => x.n)), mean(b.map(x => x.n))] as [number, number] }) };
}

/** Which thing a part of a ledger is about. A finding maps to the same words, by `about`. */
function thing(a: Analysis, name: string, s: Seg): string {
  const { roots } = a.rec, res = s.by.resource >= 0 ? a.resources[s.by.resource] : undefined;
  if (s.cause === 'process') return `process|${name}`;
  if (s.cause === 'lock' || s.cause === 'pool') return `${s.cause}|${res?.name ?? ''}`;
  if (s.via) return `other|${roots[s.via.root].name}`;
  if (s.cause === 'queued') return `queue|${s.by.root >= 0 ? roots[s.by.root].name : ''}`;
  if (s.cause === 'gc' || s.cause === 'threadpool') return s.cause;
  return `${s.cause === 'run' || s.cause === 'self' ? 'own' : s.cause === 'unknown' ? 'unknown' : 'wait'}|${name}`;
}
const about = (a: Analysis, f: Finding): string | undefined => {
  const name = a.rec.roots[f.exemplar]?.name ?? '', rest = f.key.slice(f.key.indexOf('|') + 1);
  switch (f.kind) {
    case 'loop-blocked': return `queue|${rest.startsWith('|') ? '' : rest}`;
    case 'lock-wait': case 'pool-wait': { const s = a.ledger(f.exemplar).segs.find(s => s.t0 === f.at[0] && s.t1 === f.at[1]); return s && thing(a, name, s); }
    case 'other-root': return `other|${rest.slice(rest.indexOf('|') + 1)}`;
    case 'own-code': return `own|${name}`;
    case 'many-waits': case 'serial-awaits': case 'slow-branch': case 'slow-wait': return `wait|${name}`;
    case 'threadpool-queue': return 'threadpool';
    case 'gc': return 'gc';
    case 'unknown': return `unknown|${name}`;
    case 'workers': return `process|${name}`;
    default: return undefined; // time before a request began, or beside its path: no ledger has it, so the two sides cannot be compared
  }
};
const CAUSE: Record<string, Cause> = { process: 'process', lock: 'lock', pool: 'pool', other: 'shared', queue: 'queued', gc: 'gc', threadpool: 'threadpool', own: 'run', unknown: 'unknown', wait: 'net' };
function nameOf(key: string): string {
  const k = key.indexOf('|'), kind = k < 0 ? key : key.slice(0, k), who = k < 0 ? '' : key.slice(k + 1);
  switch (kind) {
    case 'queue': return `Queue behind ${who || 'code of no request'}`;
    case 'lock': case 'pool': return `Wait for the ${kind} ${who}`.trim();
    case 'other': return `Wait for work of ${who}`;
    case 'own': return `Own code of ${who}`;
    case 'wait': return `Waits of ${who}`;
    case 'process': return `${who} waits for another process`;
    case 'unknown': return `Unknown time in ${who}`;
    case 'gc': return 'Garbage collection';
    default: return 'Queue of the thread pool';
  }
}

/** Calls into the system about files and processes that hold the thread. A sample names them, and they are in no file, or it is in the part of Node that makes them. */
const SYNC = /^(open|close|fsync|fdatasync|ftruncate|read|readFileUtf8|write\w+|f?stat|lstat|statfs|readdir|scandir|mkdir|mkdtemp|rm\w*|rename|link|symlink|unlink|copyFile|cp\w*|access|existsSync|chmod|utimes|spawn|spawnSync)$/, MAKES = /(^|[/:])(fs|child_process)$/;
/** How much of the time in which code held a thread it waited for the disk or a child process, as the samples show it. Samples are coarse, so code that was in such calls for half of its time was in them for all of it. */
function syncShare(a: Analysis): (thread: number, t0: number, t1: number) => number {
  const { rec } = a, by: [number, number, boolean][][] = rec.threads.map(() => []), sys = rec.stacks.map((s, i) => { const f = rec.frames[s[s.length - 1]]; return offCpu(rec, i) || (f?.kind === 'sys' && (f.file ? MAKES.test(f.file) : SYNC.test(f.name))); });
  for (const s of rec.samples) by[s.thread]?.push([s.t - s.us, s.t, sys[s.stack] ?? false]);
  return (thread, t0, t1) => {
    const l = by[thread] ?? []; let lo = 0, hi = l.length, all = 0, held = 0; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m][1] <= t0) lo = m + 1; else hi = m; }
    for (; lo < l.length && l[lo][0] < t1; lo++) { const us = Math.min(t1, l[lo][1]) - Math.max(t0, l[lo][0]); all += us; if (l[lo][2]) held += us; }
    return all && held >= all / 2 ? 1 : all && held / all;
  };
}
/** Splits a part of a ledger as `Part` says. Time in another root is split by what that root did. */
function splitter(a: Analysis): (root: number, s: Seg) => Part {
  const sync = syncShare(a), whole = new Map<number, Part>();
  /** A whole root. One that waits for itself in a ring has nothing to say. */
  const root = (i: number): Part => { let p = whole.get(i); if (!p) { whole.set(i, p = none()); for (const s of a.ledger(i).segs) add(p, split(i, s)); } return p; };
  const split = (i: number, s: Seg): Part => {
    const c = s.doing ?? s.cause, all = s.t1 - s.t0, p: Part = [all, 0, 0, 0, 0];
    if (c === 'net' || c === 'db' || c === 'dns' || c === 'io') {
      const open = Math.max(0, all - s.stall), q = s.inside === undefined ? none() : root(s.inside), k = q[0] ? Math.min(1, open / q[0]) : 0;
      for (const n of [1, 2, 3, 4]) p[n] = q[n] * k; p[2] += open - q[0] * k; p[4] += all - open;
    } else if (c === 'timer') { const nd = s.by.node >= 0 ? a.rec.nodes[s.by.node] : undefined; if (!s.via && nd?.root === i && nd.delay >= 0) p[3] = Math.max(0, Math.min(s.t1 - s.stall, nd.init + nd.delay) - s.t0); p[4] = all - p[3]; }
    else if (c === 'run' || c === 'self' || c === 'queued' || c === 'gc') {
      p[s.via || c === 'queued' ? 4 : 1] = all * (1 - (s.thread < 0 ? 0 : sync(s.thread, ...(s.span ?? [s.t0, s.t1]))));
    } else if (c === 'lock' || c === 'pool' || c === 'shared' || c === 'request') p[4] = all;
    return p;
  };
  return split;
}

/** All that is read from one recording. `failed`: for each kind, how many failed, with `''` for all that no other root began. */
export type Side = { pace: number[]; /** The same for a piece that makes objects. */ made: number[]; roots: { name: string; t: number; us: number; outer: boolean; totals: Partial<Record<Cause, number>>; of: Part; /** Its calls to the disk, the thread pool and child processes. */ calls: number; parts: Record<string, Part> }[]; failed: Record<string, number>; found: { key: string; id: string; title: string; us: number }[] };
export function side(a: Analysis): Side {
  const roots: Side['roots'] = [], failed: Side['failed'] = {}, split = splitter(a);
  const calls = new Map<number, number>(); for (const n of a.rec.nodes) if (n.io && ['fs', 'threadpool', 'child'].includes(n.io.kind)) calls.set(n.root, (calls.get(n.root) ?? 0) + 1);
  a.rec.roots.forEach((r, i) => {
    if (r.t1 < 0) return; const outer = (r.parent ?? -1) < 0;
    if (r.failed) { for (const k of outer ? [r.name, ''] : [r.name]) failed[k] = (failed[k] ?? 0) + 1; return; }
    const L = a.ledger(i), parts: Record<string, Part> = {}, of = none(); for (const s of L.segs) { const p = split(i, s); add(of, p); add(parts[thing(a, r.name, s)] ??= none(), p); }
    roots.push({ name: r.name, t: r.t0, us: r.t1 - r.t0, outer, totals: L.totals, of, calls: calls.get(i) ?? 0, parts });
  });
  const pace = a.rec.meta.pace ?? [];
  return { pace: pace.map(p => p[1]), made: pace.flatMap(p => p[2] === undefined ? [] : [p[2]]), roots, failed, found: a.findings().flatMap(f => { const key = f.minor ? undefined : about(a, f); return key === undefined ? [] : [{ key, id: f.id, title: f.title, us: f.cost.reduce((s, c) => s + c.us, 0) }]; }) };
}

export const compare = (before: Analysis, after: Analysis): Comparison => compareSides(side(before), side(after));
export function compareSides(A: Side, B: Side): Comparison {
  const q = Math.min(at(sorted(A.pace), 0.1), at(sorted(B.pace), 0.1)), known = A.pace.length > 0 && B.pace.length > 0, objects = A.made.length && B.made.length ? (s: Side) => s.made : (s: Side) => s.pace.map(x => x * x); // an older recording has only the loop, and objects slow by about its square
  const longer = (x: number[], y: number[], slack: number) => slack * Math.max(1, mean(x) / mean(y), ...[0.1, 0.25, 0.5, 0.75, 0.9].map(p => at(sorted(x), p) / at(sorted(y), p))), loop: Range = [longer(A.pace, B.pace, SLACK.wait), longer(B.pace, A.pace, SLACK.wait)], code: Range = [Math.max(longer(A.pace, B.pace, SLACK.code), longer(objects(A), objects(B), SLACK.code)), Math.max(longer(B.pace, A.pace, SLACK.code), longer(objects(B), objects(A), SLACK.code))];
  const p: Pace = known ? { pace: mean(B.pace) / mean(A.pace), busy: [mean(A.pace) / q, mean(B.pace) / q], slow: Math.max(at(sorted(A.pace), 0.9), at(sorted(B.pace), 0.9), mean(A.pace), mean(B.pace)) / q, loop, code } : { pace: 0, busy: [0, 0], slow: 0, loop: [1, 1], code: [1, 1] };
  const outer = (s: Side) => s.roots.filter(r => r.outer).length, some = (r: Record<string, number>, k: string) => r[k] ?? 0;
  const kinds = (s: Side) => { const m = new Map<string, Side['roots']>(); for (const r of s.roots) (m.get(r.name) ?? m.set(r.name, []).get(r.name)!).push(r); return m; };
  const KA = kinds(A), KB = kinds(B), ran = (name: string): [number, number] => [KA.get(name)?.length ?? 0, KB.get(name)?.length ?? 0];
  const n: [number, number] = [outer(A), outer(B)], failedOutside: [number, number] = [some(A.failed, ''), some(B.failed, '')], each = otherLoad(n), other = (c: [number, number]) => !each && recount(c);

  const changes = [...new Set([...KA.keys(), ...KB.keys(), ...Object.keys(A.failed), ...Object.keys(B.failed)].filter(Boolean))].map((name): Change => {
    const both = [KA.get(name) ?? [], KB.get(name) ?? []] as const, count = ran(name), failed: [number, number] = [some(A.failed, name), some(B.failed, name)], d = both.map(l => sorted(l.map(r => r.us))), ones = both.map(l => l.map((r): One => ({ t: r.t, v: r.us, of: r.of, n: r.calls })));
    const per = (i: 0 | 1, c: Cause) => mean(both[i].map(r => r.totals[c] ?? 0)), pair = (f: (i: 0 | 1) => number): [number, number] => [f(0), f(1)];
    const causes = CAUSES.map(cause => ({ cause, was: per(0, cause), now: per(1, cause) })).filter(c => c.was || c.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
    const j = judge(ones[0], ones[1], p, true), sure = clear(j), rate = otherRate(count, failed);
    const bins = (l: number[]) => { const m = new Map<number, number>(); for (const us of l) { const k = Math.floor(Math.log10(Math.max(1, us)) * STEPS); m.set(k, (m.get(k) ?? 0) + 1); } return [...m]; };
    return { name, count, failed, p50: pair(i => at(d[i], 0.5)), p95: pair(i => at(d[i], 0.95)), bins: [bins(d[0]), bins(d[1])], causes, mean: pair(i => causes.reduce((s, c) => s + (i ? c.now : c.was), 0)), ...j,
      verdict: rate ? rate > 0 ? 'fails more often' : 'fails less often' : !count[0] && !count[1] && failed[0] && failed[1] ? 'all failed' : !count[0] && !failed[0] ? 'only after' : !count[1] ? 'only before' : other(count) ? count[1] < count[0] ? 'runs less often' : 'runs more often' : sure && (each || otherLoad(count)) ? 'the load differs' : j.verdict };
  });
  const weigh = (c: Change) => Math.abs(c.mean[1] * c.count[1] - c.mean[0] * c.count[0]);

  const largest = (s: Side, key: string) => { const f = s.found.filter(f => f.key === key).sort((x, y) => y.us - x.us)[0]; return f && { id: f.id, title: f.title }; };
  const lost = [...new Set([...A.found, ...B.found].map(f => f.key))].map((key): Lost => {
    const who = key.includes('|') ? key.slice(key.indexOf('|') + 1) : '', own = /^(own|wait|unknown|process)\|/.test(key);
    // The time of one kind is judged for each root of that kind. Time that many kinds lose is judged for each root from outside.
    const part = (s: Side): One[] => own ? s.roots.filter(r => r.name === who).map(r => { const of = r.parts[key] ?? none(); return { t: r.t, v: of[0], of, n: r.calls }; }) : spread(s, key);
    const total = (s: Side) => s.roots.reduce((x, r) => x + (r.parts[key]?.[0] ?? 0), 0), cost: [number, number] = [total(A) / (each ? Math.max(1, n[0]) : 1), total(B) / (each ? Math.max(1, n[1]) : 1)], c = ran(who);
    const [x, y] = [part(A), part(B)]; let j = judge(x, y, p, false);
    // A few long stops of the machine move a mean. So the median must say the same, and what is seldom there says nothing.
    if (clear(j) && (own ? judge(x, y, p, true).verdict !== j.verdict : [x, y].every(l => l.filter(o => o.v).length < Math.max(LEAST, l.length / 10)))) j = { ...j, verdict: 'the machine can explain it' };
    const sure = clear(j), f: [number, number] = [some(A.failed, who), some(B.failed, who)], counted = !!who && (other(c) || (!each && sure && otherLoad(c)) || otherRate(c, f));
    // The words are about the sum, so the sum must go the same way as the time of each one.
    return { key, name: nameOf(key), cause: CAUSE[key.split('|')[0]], cost, ...j, ...(each || (sure && counted) ? { verdict: 'the load differs' as const } : sure && (j.verdict === 'faster') !== (cost[1] < cost[0]) && { verdict: 'no clear difference' as const }), ran: counted ? { name: who, count: c, failed: f } : undefined, found: [largest(A, key), largest(B, key)] };
  });
  return { pace: p.pace, busy: p.busy, slow: p.slow, outside: n, failedOutside, each, changes: changes.sort((x, y) => weigh(y) - weigh(x)), lost: lost.sort((x, y) => Math.max(...y.cost) - Math.max(...x.cost)) };
}
/** The number of roots from outside is the load. When it is not the same, what a kind costs and how often it ran say nothing about the code. */
const otherLoad = (n: [number, number]) => Math.max(...n) > 1.1 * Math.min(...n);
/** How much more of the runs failed after than before. 0: about the same, or it did not run on one side. */
const otherRate = (n: [number, number], failed: [number, number]) => { const [x, y] = failed.map((f, i) => f + n[i] ? f / (f + n[i]) : NaN), d = y - x; return Math.abs(d) > 0.1 ? d : 0; };
const recount = ([x, y]: [number, number]) => Math.max(x, y) >= LEAST && (x > 2 * y || y > 2 * x);
/** For each root from outside: the time lost to one thing since the one before it, also in the roots that they began. */
function spread(s: Side, key: string): One[] {
  const out: One[] = [], order = [...s.roots].sort((x, y) => x.t - y.t); let of = none();
  for (const r of order) { add(of, r.parts[key]); if (r.outer) { out.push({ t: r.t, v: 0, of, n: 0 }); of = none(); } }
  if (out.length) add(out[out.length - 1].of, of);
  for (const x of out) x.v = x.of[0];
  return out;
}

/* ---------- the words, the same in the terminal, on the page and in the picture ---------- */
const x2 = (r: number) => r >= 10 ? r.toFixed(0) : r.toFixed(2);
const share = (r: number) => `${Math.round(Math.abs(1 - r) * 100)}%`;
/** Such as "82% less" or "3.2 times as long". */
export const by = ([was, now]: [number, number]) => !was ? 'new' : now < was ? `${share(now / was)} less` : now >= 2 * was ? `${(now / was).toFixed(1)} times` : `${share(now / was)} more`;
export const clear = (x: { verdict: Verdict }) => x.verdict === 'faster' || x.verdict === 'slower';
/** Whether to show how far the machine alone can move the median: not when nothing moved, for then it is not the reason. */
export const banded = (x: Change) => x.machine && x.verdict !== 'no clear difference';
/** One sentence on how a verdict is known. */
export function why(x: Judged & { count?: [number, number]; failed?: [number, number] }): string {
  const r = x.range, m = x.machine;
  switch (x.verdict) {
    case 'faster': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range). The machine alone, as measured, can bring it down to ${x2(m![0])}.`;
    case 'slower': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range). The machine alone, as measured, can bring it up to ${x2(m![1])}.`;
    case 'the machine can explain it': return `${x2(r![0])} to ${x2(r![1])} times the time before, but ${x.shared ? `in time that other programs can make longer too: the disk, the thread pool, child processes or a queue. ${callsNote(x.calls!)}` : 'the machine alone can make that. Record both again when it is quiet.'}`;
    case 'no clear difference': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range), so ${r![0] <= 1 && r![1] >= 1 ? 'it can be no change at all' : 'any change is under 5%'}.`;
    case 'machine not measured': return `${x2(r![0])} to ${x2(r![1])} times the time before, but nothing says how fast the machine was. Record both again.`;
    case 'too few to say': return x.count && Math.max(...x.count) === 1 ? 'One run on each side does not show how much two runs of the same code differ.' : `A verdict needs ${LEAST} on each side, spread over the recording.`;
    case 'runs less often': case 'runs more often': return `It ran ${times(x.count![1])}. Before, it ran ${times(x.count![0])}.`;
    case 'the load differs': return `${x.count && otherLoad(x.count) ? `It ran ${times(x.count[1])}. Before, it ran ${times(x.count[0])}. So` : 'The two recordings did not get the same events, so'} this says nothing about the code. Record both again with the same load.`;
    case 'fails more often': case 'fails less often': return `${failures(x, 1)} failed. Before, ${failures(x, 0)} failed. The times are only of those that did not fail.`;
    case 'all failed': return `It failed each time: ${times(x.failed![0])} before, ${times(x.failed![1])} after. Only what does not fail is compared.`;
    case 'only before': return 'It did not run in the second recording.';
    case 'only after': return 'It did not run in the first recording.';
  }
}
const failures = (x: { count?: [number, number]; failed?: [number, number] }, i: 0 | 1) => `${x.failed![i].toLocaleString('en-US')} of ${(x.failed![i] + x.count![i]).toLocaleString('en-US')}`;
/** Such as "0 → 40 failed", or nothing when none did. */
export const failedNote = (x: { failed: [number, number] }) => x.failed[0] || x.failed[1] ? `${x.failed.map(n => n.toLocaleString('en-US')).join(' → ')} failed` : '';
const callsNote = ([x, y]: [number, number]) => Math.max(x, y) < 0.5 ? 'Record both again in turn, to see if it stays.' : otherLoad([x, y]) ? `The code changed how often it asks: ${+x.toFixed(1)} calls for each event, then ${+y.toFixed(1)}.` : 'The number of calls is the same.';
const times = (n: number) => n === 1 ? 'once' : `${n.toLocaleString('en-US')} times`;
/** What to say of a thing that costs time. `tone` is set only with evidence. */
export function sayLost(x: Lost): { text: string; tone?: 'good' | 'bad' } {
  if (x.ran && otherRate(x.ran.count, x.ran.failed)) return { text: `${x.ran.name} failed ${failures(x.ran, 1)} times, not ${failures(x.ran, 0)}` };
  if (x.ran) return { text: !x.ran.count[1] ? `${x.ran.name} did not run` : `${x.ran.name} ran ${times(x.ran.count[1])}, not ${x.ran.count[0].toLocaleString('en-US')}` };
  if (clear(x)) return { text: by(x.cost), tone: x.verdict === 'faster' ? 'good' : 'bad' };
  return { text: x.verdict === 'no clear difference' ? 'no clear change' : x.verdict };
}
/** Kinds that ran a very different number of times for the same load. */
export const oftener = (c: Comparison) => c.each ? [] : c.changes.filter(x => recount(x.count));
/** What the machine did, when that limits what the comparison can say. */
export function machineNote(c: Comparison): string {
  return [paceNote(c), c.each ? `The load was not the same: ${c.outside[0].toLocaleString('en-US')} events from outside, then ${c.outside[1].toLocaleString('en-US')}${c.failedOutside[0] || c.failedOutside[1] ? ` (${c.failedOutside[0].toLocaleString('en-US')} and ${c.failedOutside[1].toLocaleString('en-US')} more failed)` : ''}. So no change in time gets a verdict.` : ''].filter(Boolean).join(' ');
}
function paceNote(c: Comparison): string {
  if (!c.pace) return 'The pace of the machine was not measured, so a busy machine can explain any change here.';
  const most = Math.max(...c.busy), which = c.busy[0] > BUSY && c.busy[1] > BUSY ? 'both recordings' : `the ${c.busy[0] > BUSY ? 'first' : 'second'} recording`;
  if (most > BUSY) return `The machine was very busy in ${which}: a fixed piece of work took up to ${most.toFixed(1)} times as long as on a quiet one. So only changes in waits for something outside can get a verdict.`;
  return most > CALM ? `The machine was up to ${c.slow.toFixed(1)} times slower than at its quietest. Each verdict allows for that.` : '';
}

export type Headline = { /** The kind that the first line is about. */ x?: Change; title: string; more: { text: string; tone?: 'good' | 'bad' }[] };
/** What to say first. The page, the picture and the terminal all begin with this. */
export function headline(c: Comparison): Headline {
  const sure = c.changes.filter(clear), pick = (v: Verdict) => c.changes.find(x => x.verdict === v), broken = c.changes.filter(x => x.verdict === 'fails more often'), fails = (y: Change) => `${y.name} fails more often: ${failures(y, 1)}, before ${failures(y, 0)}`;
  const x = broken[0] ?? sure[0] ?? pick('the machine can explain it') ?? pick('machine not measured') ?? pick('the load differs') ?? pick('no clear difference') ?? pick('too few to say') ?? c.changes.find(x => !x.verdict.startsWith('only')) ?? c.changes[0];
  const more: Headline['more'] = [...broken.filter(y => y !== x).slice(0, 2).map(y => ({ text: `${fails(y)}.`, tone: 'bad' as const })), ...sure.filter(y => y !== x).slice(0, 2).map(y => ({ text: `${y.name} is ${y.verdict}${y.verdict === x!.verdict ? ' too' : ''}: ${ms(y.p50[0])} → ${ms(y.p50[1])}.`, tone: y.verdict === 'faster' ? 'good' as const : 'bad' as const }))];
  for (const y of oftener(c).slice(0, 2)) more.push({ text: `${y.name} ran ${times(y.count[1])}. Before, it ran ${times(y.count[0])}.` });
  const rest = c.changes.filter(y => y !== x && y.verdict === 'no clear difference').length; if (rest) more.push({ text: `${rest} other kind${rest > 1 ? 's' : ''}: no clear change.` });
  return { x, more, title: !x ? 'Nothing ran in either one' : clear(x) ? `${x.name} is ${x.verdict}` : x.verdict === 'fails more often' ? fails(x) : x.verdict === 'the load differs' ? 'The load was not the same' : x.verdict === 'the machine can explain it' ? `${x.name}: the machine can explain this` : x.verdict === 'machine not measured' ? `${x.name}: the machine was not measured`
    : x.verdict === 'no clear difference' ? 'No clear change' : x.verdict === 'too few to say' || x.verdict === 'all failed' ? `${x.name}: ${x.verdict}` : x.verdict.startsWith('only') ? 'No kind of event is in both' : `${x.name} ${x.verdict}` };
}

export function compareText(before: Analysis, after: Analysis): string {
  const c = compare(before, after), out: string[] = [`${before.rec.meta.title}  →  ${after.rec.meta.title}`, ''], note = machineNote(c), h = headline(c);
  out.push(`${h.title}.`, ...h.more.map(m => m.text), '');
  if (note) out.push(note, '');
  for (const x of c.changes.slice(0, 12)) {
    out.push(`${x.name}: ${x.verdict}${clear(x) ? `, ${by(x.p50)}` : ''}. ${why(x)}`);
    out.push(`    count ${x.count[0]} → ${x.count[1]}${failedNote(x) && ` (${failedNote(x)})`}    p50 ${ms(x.p50[0])} → ${ms(x.p50[1])}    p95 ${ms(x.p95[0])} → ${ms(x.p95[1])}`);
    const moved = x.causes.filter(k => Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03).slice(0, 4);
    if (moved.length && x.count[0] && x.count[1]) out.push(`    mean ${ms(x.mean[0])} → ${ms(x.mean[1])}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${k.now > k.was ? '+' : '−'}${ms(Math.abs(k.now - k.was))}`).join(', ')}`);
  }
  if (c.changes.length > 12) out.push(`${c.changes.length - 12} more kinds`);
  if (c.lost.length) out.push('', `What costs time, ${c.each ? 'for each event' : 'over all events'}, before → after`, ...c.lost.slice(0, 12).map(x => `  ${ms(x.cost[0]).padStart(9)} → ${ms(x.cost[1]).padEnd(9)}  ${x.name}: ${sayLost(x).text}`), ...(c.lost.length > 12 ? [`  ${c.lost.length - 12} more`] : []));
  return out.join('\n');
}
