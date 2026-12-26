/** Two recordings of one program: what changed for each kind of event and for each thing that costs time, and whether something other than the code can explain it.
 *
 *  A verdict is a claim about the code, so it rests only on time for which the recordings show a limit (checked on recordings of the same code, with and without other programs beside them):
 *  - Own code. Its limit is how much longer two fixed pieces of work took on one side than on the other, at the same place of the two spreads, times `SLACK`.
 *  - Timers of the program, up to their delay. Not a delay that both sides set, for then only what happened around it differs (a timeout that ran out), and not a timer that one event starts again and again (a poll, a retry).
 *  - Queues behind the program's own code, only when the machine was calm and the queues were short: near its limit a program that is 1.3 times slower queued 65 times longer.
 *  All other time has no limit: the disk, the thread pool, child processes, another service, locks, garbage collection and unknown time. One other program that writes to the disk made the same save 10 times longer. It is taken to be the same on both sides, so a change in it gives no verdict, and a change in the code beside it still does.
 *  Own code has no limit either when most of the time of its kind is in what has no limit (it runs in short pieces between the calls, which the machine changes more than any fixed piece of work, and what the calls bring changes it too), for the time in which it held its thread and did not use the CPU, when a recording is from before all this was measured, and when the program ran before the recording began, for Node makes code faster while it runs.
 *  In a very busy recording code is put off its core: one pace measured 28 times more time for the same code. So only timers count there, and with less than half of its time in them it proves nothing.
 *
 *  The load is every event that arrived: with its end or without, failed or not, what it asked for, and how many were at work at once. When it differs there is no verdict at all. Not seen, so it must be the same: the data, and what other services answer. */
import { offCpu } from './engine/graph.ts';
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Cause, type Finding, type Seg } from './engine/index.ts';

export type Verdict = 'faster' | 'slower' | 'no clear difference' | 'the machine can explain it' | 'machine not measured' | 'too few to say' | 'runs less often' | 'runs more often' | 'only before' | 'only after' | 'the load differs' | 'the answers differ' | 'fails more often' | 'fails less often' | 'all failed' | 'many did not end';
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
  /** With `shared`: most of the time of this kind has no limit, so its own code proves nothing. */
  held?: true;
  /** With `shared`: calls to the disk, the thread pool, child processes and other services for each root. A count says something on a busy machine too. */
  calls?: [number, number];
};
export type Change = Judged & {
  name: string;
  /** Roots that ended without a failure. The times are of these. `open`: had not ended when the recording stopped. */
  count: [number, number]; failed: [number, number]; open: [number, number];
  /** The most frequent answer on each side, when the answers are not the same. */
  answers?: [string, string];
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
  ran?: { name: string; count: [number, number]; failed: [number, number]; open: [number, number] };
  /** The largest finding about it on each side. */
  found: [{ id: string; title: string } | undefined, { id: string; title: string } | undefined];
};
export type Comparison = {
  /** How much longer the same piece of work took on the machine in the second recording. 1 is the same, 0 is not measured. */
  pace: number;
  /** For each recording: how much longer that work took than on the quiet machine. Over `BUSY`, only timers count. */
  busy: [number, number]; slow: number;
  /** Why own code gets no verdict at all. */
  blind?: string;
  /** Roots that no other root began, with those that failed or did not end. */
  outside: [number, number]; failedOutside: [number, number]; openOutside: [number, number]; /** How the load differs. Then the costs are for each root from outside. */ each?: string;
  changes: Change[]; lost: Lost[];
};

export const STEPS = 32, BUSY = 1.4;
/** Under this pace the time in a queue of the program is taken to grow no more than the code does. Over it, a program near its limit can queue without end. */
const CALM = 1.15;
/** A change under this is no change to speak of, however sure it is. */
const SMALL = 0.05;
/** How much more than the two fixed pieces of work own code can feel the machine. */
const SLACK = 1.2;
const LEAST = 8, ROUNDS = 1000, BLOCKS = 20;
const at = (d: number[], p: number) => d.length ? d[Math.min(d.length - 1, Math.ceil(p * d.length) - 1)] : 0;
const sorted = (d: number[]) => [...d].sort((x, y) => x - y);
const mean = (d: number[]) => d.reduce((s, x) => s + x, 0) / (d.length || 1);

/** A time, and the parts of it: own code, queues behind the program's own code, and timers of the program by their delay in ms. The rest is the disk, the thread pool, child processes, other services, locks, garbage collection and unknown time. */
type Part = { all: number; code: number; queue: number; timers: Record<string, number> };
const none = (): Part => ({ all: 0, code: 0, queue: 0, timers: {} });
const add = (to: Part, p?: Part, k = 1) => { if (!p) return to; to.all += p.all * k; to.code += p.code * k; to.queue += p.queue * k; for (const d in p.timers) to.timers[d] = (to.timers[d] ?? 0) + p.timers[d] * k; return to; };
/** `timer`: only what `timers` gives. `n`: calls of the root to the system and to other services. */
type One = { t: number; v: number; code: number; queue: number; timer: number; n: number };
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
/** `busy`: see `Comparison`. `code`: how many times longer the machine alone can have made own code before than after, and after than before. */
type Pace = { pace: number; busy: [number, number]; slow: number; code: Range; blind?: string };
/** `kind`: a whole kind, not one thing that costs time. `held`: see `Judged`. */
type How = { kind: boolean; held: boolean };
/** The least time that the machine of the other side can have given each root of side `i`. `free`: also give the parts with no limit the limit of code. */
function lows(two: [One[], One[]], i: 0 | 1, { busy, code, blind }: Pace, { kind, held }: How, free: boolean): number[] {
  const l = two[i], much = busy[i] > BUSY, sum = (l: One[], f: (x: One) => number) => l.reduce((s, x) => s + f(x), 0), short = Math.max(...busy) <= CALM && two.every(l => sum(l, x => x.queue) <= sum(l, x => x.v) / 2);
  if (much && sum(l, x => x.timer) < sum(l, x => x.v) / 2) return l.map(() => 0);
  const known = (x: One) => blind || (held && !free) ? 0 : x.code + (short ? x.queue : 0), rest = (x: One) => x.v - x.timer - known(x);
  // What has no limit is the same on both sides, or less when this side made fewer calls: then a change of the rest still shows.
  const [here, there] = [i, 1 - i].map(k => { const d = two[k].map(rest); return { us: kind ? at(sorted(d), 0.5) : mean(d), n: mean(two[k].map(x => x.n)) }; }), same = here.us ? Math.min(1, there.us / here.us * (there.n > here.n ? here.n / there.n : 1)) : 0;
  return l.map(x => x.timer / (1 + SMALL) + (much ? 0 : known(x) / code[i] + rest(x) * (free ? 1 / code[i] : same)));
}
/** The 95% range of the ratio, by drawing each side again many times, and what the machine alone can make of it: the change is clear when 97.5% of the draws lie beyond the least time of the other side. The draws are always the same. */
function ranges(a: One[], b: One[], p: Pace, how: How, free = false): { range: Range; machine: Range } | undefined {
  const A = draws(a, lows([a, b], 0, p, how, free), how.kind), B = draws(b, lows([a, b], 1, p, how, free), how.kind); if (!A || !B) return;
  let seed = 1; const next = () => (seed = seed * 48271 % 2147483647) / 2147483647, over = (y: number, x: number) => x ? y / x : y ? 1e6 : 1, r: number[] = [], down: number[] = [], up: number[] = [];
  for (let i = 0; i < ROUNDS; i++) { const [y, y0] = B(next), [x, x0] = A(next); r.push(over(y, x)); down.push(over(y, x0)); up.push(over(y0, x)); }
  const range: Range = [at(sorted(r), 0.025), at(sorted(r), 0.975)], lo = range[1] / at(sorted(down), 0.975), hi = at(sorted(up), 0.025);
  return { range, machine: [Math.min(1, lo), hi ? Math.max(1, range[0] / hi) : -1] };
}
function judge(a: One[], b: One[], p: Pace, how: How): Judged {
  // The two folders the other way round must give the same answer the other way round.
  const sum = (l: One[]) => l.reduce((s, x) => s + x.v, 0); if (sum(a) > sum(b)) {
    const j = judge(b, a, { ...p, busy: [p.busy[1], p.busy[0]], code: [p.code[1], p.code[0]] }, how), over = (x: number) => 1 / Math.max(x, 1e-6), { range: r, machine: m } = j;
    return { ...j, verdict: j.verdict === 'faster' ? 'slower' : j.verdict === 'slower' ? 'faster' : j.verdict, range: r && [over(r[1]), over(r[0])], machine: m && [m[1] < 0 ? 0 : 1 / m[1], m[0] ? 1 / m[0] : -1], ...(j.calls && { calls: [j.calls[1], j.calls[0]] as [number, number] }) };
  }
  const x = ranges(a, b, p, how); if (!x) return { verdict: 'too few to say' };
  const { range: r, machine: m } = x, verdict = (m: Range): Verdict => r[1] < m[0] ? 'faster' : m[1] > 0 && r[0] > m[1] ? 'slower' : 'the machine can explain it', v = verdict(m);
  if (!p.pace) return { verdict: r[0] <= 1 && r[1] >= 1 ? 'no clear difference' : 'machine not measured', range: r };
  if ((r[0] <= 1 && r[1] >= 1) || (r[0] > 1 / (1 + SMALL) && r[1] < 1 + SMALL)) return { verdict: 'no clear difference', range: r, machine: m };
  return { verdict: v, range: r, machine: m, ...(!clear({ verdict: v }) && !p.blind && clear({ verdict: verdict(ranges(a, b, p, how, true)!.machine) }) && { shared: true as const, ...(how.held && { held: true as const }), calls: [mean(a.map(x => x.n)), mean(b.map(x => x.n))] as [number, number] }) };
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

/** How much of the time in which code held a thread it used the CPU. The rest of the time it waited, such as for the disk, a child process or a database in a file. Node tells the CPU time of the thread for each root, and in Python the samples show what was off the CPU. Code that waited for half of its time is taken to have waited for all of it. */
function working(a: Analysis): (root: number, s: Seg) => number {
  const { rec } = a, runs: { t0: number; t1: number; sum: number }[][] = rec.threads.map(() => []), off: typeof runs = rec.threads.map(() => []), thread = new Map<number, number>();
  const put = (l: (typeof runs)[number], t0: number, t1: number) => l.push({ t0, t1, sum: (l.at(-1)?.sum ?? 0) + t1 - t0 });
  for (const r of rec.runs) { put(runs[r.thread], r.t0, r.t1); if (!thread.has(r.node)) thread.set(r.node, r.thread); }
  for (const s of rec.samples) if (offCpu(rec, s.stack)) put(off[s.thread], s.t - s.us, s.t);
  /** The time before `t` in a list. */
  const until = (l: (typeof runs)[number], t: number) => { let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m].t0 < t) lo = m + 1; else hi = m; } const x = l[lo - 1]; return x ? x.sum - Math.max(0, x.t1 - t) : 0; };
  const within = (l: (typeof runs)[number], t0: number, t1: number) => until(l, t1) - until(l, t0), half = (x: number) => x > 0.5 ? Math.min(1, x) : 0, seen = new Map<number, number>();
  const ofRoot = (i: number) => { const r = rec.roots[i], l = runs[thread.get(r.first) ?? -1], busy = l && r.t1 >= 0 ? within(l, r.t0, r.t1) : 0; return busy ? half(r.cpu! / busy) : 1; };
  return (i, s) => {
    if (rec.roots[i]?.cpu !== undefined) return seen.get(i) ?? seen.set(i, ofRoot(i)).get(i)!;
    const [t0, t1] = s.span ?? [s.t0, s.t1]; return s.thread < 0 || t1 <= t0 ? 1 : half(1 - within(off[s.thread], t0, t1) / (t1 - t0));
  };
}
/** Splits a part of a ledger as `Part` says. Time in another root is split by what that root did. */
function splitter(a: Analysis): (root: number, s: Seg) => Part {
  const { nodes, stacks, frames } = a.rec, share = working(a), whole = new Map<number, Part>(), once = new Map<string, number>();
  /** The line of the program that made it. */
  const site = (n: number) => { const f = stacks[nodes[n].stack]?.findLast(f => frames[f].kind === 'own'); return `${nodes[n].root}|${f === undefined ? '' : `${frames[f].file}:${frames[f].name}`}`; };
  nodes.forEach((n, i) => { if (n.kind === 'timer') once.set(site(i), (once.get(site(i)) ?? 0) + 1); });
  /** A whole root. One that waits for itself in a ring has nothing to say. */
  const root = (i: number): Part => { let p = whole.get(i); if (!p) { whole.set(i, p = none()); for (const s of a.ledger(i).segs) add(p, split(i, s)); } return p; };
  const split = (i: number, s: Seg): Part => {
    const c = s.doing ?? s.cause, all = s.t1 - s.t0, p = none();
    if (c === 'net' || c === 'db' || c === 'dns' || c === 'io') {
      // Of a call to a process that is recorded too, what is left is the way there and back: it waits for the loops of the two.
      if (s.inside !== undefined) { const q = root(s.inside), open = Math.max(0, all - s.stall), k = q.all ? Math.min(1, open / q.all) : 0; add(p, q, k); p.queue += all - q.all * k; }
    } else if (c === 'timer') {
      const n = s.by.node, nd = n >= 0 ? nodes[n] : undefined;
      if (!s.via && nd?.root === i && nd.delay >= 0 && once.get(site(n)) === 1) p.timers[Math.round(nd.delay / 1000)] = Math.max(0, Math.min(s.t1 - s.stall, nd.init + nd.delay) - s.t0);
    } else if (c === 'run' || c === 'self' || c === 'queued') {
      const queue = s.via || c === 'queued', used = all * share(s.via ? s.via.root : queue ? s.by.root : i, s); p[queue ? 'queue' : 'code'] = used;
    }
    p.all = all; return p;
  };
  return split;
}

type Counts = Record<string, number>;
const count = (c: Counts, k: string, n = 1) => { c[k] = (c[k] ?? 0) + n; };
/** All that is read from one recording. The first keys of `failed`, `open`, `asks`, `answers` and `delays` are kinds, with `''` for all that no other root began. */
export type Side = { pace: number[]; /** The same for a piece that makes objects. */ made: number[]; /** It is from before perfly measured objects and the CPU time of roots. */ old: boolean; /** The machine and the runtimes. */ on: string; /** The program ran before the recording began. */ attached: boolean;
  roots: { name: string; t: number; us: number; outer: boolean; totals: Partial<Record<Cause, number>>; of: Part; /** Its calls to the system and to other services. */ calls: number; parts: Record<string, Part> }[];
  failed: Counts; open: Counts; /** What was asked for, such as an address, of roots from outside. */ asks: Record<string, Counts>; /** The status of what ended without a failure. */ answers: Record<string, Counts>;
  /** The timers that a kind sets, also in the roots that it begins, by their delay in ms. */ delays: Record<string, Counts>;
  /** Of roots from outside: the times from one arrival to the next, sorted, and how many others were at work when one arrived, on average. */ gaps: number[]; ahead: number; found: { key: string; id: string; title: string; us: number }[] };
export function side(a: Analysis): Side {
  const all = a.rec.roots, roots: Side['roots'] = [], failed: Counts = {}, open: Counts = {}, asks: Side['asks'] = {}, answers: Side['answers'] = {}, delays: Side['delays'] = {}, split = splitter(a), up = (i: number) => all[i].parent ?? -1;
  const calls = new Map<number, number>(); for (const n of a.rec.nodes) {
    if (n.io && ['fs', 'threadpool', 'child', 'net', 'db'].includes(n.io.kind)) calls.set(n.root, (calls.get(n.root) ?? 0) + 1);
    if (n.kind === 'timer' && n.delay >= 0) for (let r = n.root, k = 0; r >= 0 && k < 20; r = up(r), k++) count(delays[all[r].name] ??= {}, `${Math.round(n.delay / 1000)}`);
  }
  all.forEach((r, i) => {
    const outer = up(i) < 0, who = outer ? [r.name, ''] : [r.name];
    if (outer) for (const k of who) count(asks[k] ??= {}, `${r.name} ${r.attrs.url ?? r.attrs.path ?? ''}`);
    if (r.t1 < 0) return who.forEach(k => count(open, k)); if (r.failed) return who.forEach(k => count(failed, k));
    count(answers[r.name] ??= {}, `${r.attrs.status ?? ''}`);
    const L = a.ledger(i), parts: Record<string, Part> = {}, of = none(); for (const s of L.segs) { const p = split(i, s); add(of, p); add(parts[thing(a, r.name, s)] ??= none(), p); }
    roots.push({ name: r.name, t: r.t0, us: r.t1 - r.t0, outer, totals: L.totals, of, calls: calls.get(i) ?? 0, parts });
  });
  const came = all.filter((_, i) => up(i) < 0), starts = sorted(came.map(r => r.t0)), ends = sorted(came.flatMap(r => r.t1 < 0 ? [] : [r.t1])); let done = 0;
  const ahead = mean(starts.map((t, i) => { while (done < ends.length && ends[done] <= t) done++; return Math.max(0, i - done); })), gaps = sorted(starts.slice(1).map((t, i) => t - starts[i]));
const pace = a.rec.meta.pace ?? [];
  return { pace: pace.map(p => p[1]), made: pace.flatMap(p => p[2] === undefined ? [] : [p[2]]), old: pace.some(p => p[2] === undefined) || a.rec.threads.some(t => t.runtime === 'node') && all.every(r => r.cpu === undefined), on: [a.rec.meta.machine, a.rec.meta.by].filter(Boolean).join(', '), attached: a.rec.meta.command.startsWith('attached to '), roots, failed, open, asks, answers, delays, gaps, ahead, found: a.findings().flatMap(f => { const key = f.minor ? undefined : about(a, f); return key === undefined ? [] : [{ key, id: f.id, title: f.title, us: f.cost.reduce((s, c) => s + c.us, 0) }]; }) };
}

export const compare = (before: Analysis, after: Analysis): Comparison => compareSides(side(before), side(after));
export function compareSides(A: Side, B: Side): Comparison {
  const q = Math.min(at(sorted(A.pace), 0.1), at(sorted(B.pace), 0.1)), known = A.pace.length > 0 && B.pace.length > 0 && A.on === B.on, old = A.old || B.old;
  const longer = (x: number[], y: number[]) => SLACK * Math.max(1, mean(x) / mean(y), ...[0.1, 0.25, 0.5, 0.75, 0.9].map(p => at(sorted(x), p) / at(sorted(y), p))), code = (x: Side, y: Side) => Math.max(longer(x.pace, y.pace), old ? 1 : longer(x.made, y.made));
  const blind = A.on !== B.on ? `The two recordings were not made in the same way: ${A.on}, then ${B.on}. So no change in time gets a verdict.` : !known ? undefined : old ? 'A recording is from before perfly measured how fast the machine makes objects, and the CPU time of the program. So no change in own code gets a verdict. Record both again.' : A.attached || B.attached ? 'The program ran before the recording began, and Node makes code faster while it runs. So no change in own code gets a verdict.' : undefined;
  const p: Pace = known ? { pace: mean(B.pace) / mean(A.pace), busy: [mean(A.pace) / q, mean(B.pace) / q], slow: Math.max(at(sorted(A.pace), 0.9), at(sorted(B.pace), 0.9), mean(A.pace), mean(B.pace)) / q, code: [code(A, B), code(B, A)], blind } : { pace: 0, busy: [0, 0], slow: 0, code: [1, 1], blind };
  const some = (r: Counts, k: string) => r[k] ?? 0, pair = <T>(f: (s: Side) => T): [T, T] => [f(A), f(B)];
  const kinds = (s: Side) => { const m = new Map<string, Side['roots']>(); for (const r of s.roots) (m.get(r.name) ?? m.set(r.name, []).get(r.name)!).push(r); return m; };
  const KA = kinds(A), KB = kinds(B), ran = (name: string) => ({ count: [KA.get(name)?.length ?? 0, KB.get(name)?.length ?? 0] as [number, number], failed: pair(s => some(s.failed, name)), open: pair(s => some(s.open, name)) });
  const n = pair(s => s.roots.filter(r => r.outer).length + some(s.failed, '') + some(s.open, '')), each = loadNote(A, B, n), other = (c: [number, number]) => !each && recount(c);
  /** What keeps a change of one kind from being about the code. */
  const gate = (name: string): Verdict | undefined => each || otherLoad(arrived(ran(name))) || unlike(A.asks[name], B.asks[name]) ? 'the load differs' : unlike(A.answers[name], B.answers[name]) ? 'the answers differ' : undefined;
  /** Most of the time of the kind is in what has no limit, on one side at least. */
  const held = (name: string) => [KA, KB].some(m => { const l = m.get(name) ?? []; return mean(l.map(({ of }) => of.all - of.code - of.queue - Object.values(of.timers).reduce((s, x) => s + x, 0))) > mean(l.map(r => r.of.all)) / 2; });
  /** A part of each root of one kind. A timer whose delay the other side does not set as often counts in full. Of another one only as much as the other side has too. */
  const ones = (i: 0 | 1, name: string, part: (r: Side['roots'][number]) => Part): One[] => {
    const all = arrived(ran(name)), two = [A, B].map((s, k) => { const l = ((k ? KB : KA).get(name) ?? []).map(part); return { l, set: (d: string) => some(s.delays[name] ?? {}, d) / Math.max(1, all[k]), had: (d: string) => mean(l.map(p => p.timers[d] ?? 0)) }; }), [here, there] = i ? [two[1], two[0]] : two;
    const keep = new Map<string, number>(), kept = (d: string) => keep.get(d) ?? keep.set(d, there.set(d) < here.set(d) / 2 ? 1 : Math.min(1, there.had(d) / here.had(d) || 0)).get(d)!;
    return here.l.map((p, k) => { const r = (i ? KB : KA).get(name)![k]; return { t: r.t, v: p.all, code: p.code, queue: p.queue, timer: Object.entries(p.timers).reduce((s, [d, us]) => s + us * kept(d), 0), n: r.calls }; });
  };

  const changes = [...new Set([...KA.keys(), ...KB.keys(), ...[A, B].flatMap(s => [...Object.keys(s.failed), ...Object.keys(s.open)])].filter(Boolean))].map((name): Change => {
    const both = [KA.get(name) ?? [], KB.get(name) ?? []] as const, c = ran(name), { count, failed } = c, all = arrived(c), d = both.map(l => sorted(l.map(r => r.us)));
    const per = (i: 0 | 1, c: Cause) => mean(both[i].map(r => r.totals[c] ?? 0)), two = (f: (i: 0 | 1) => number): [number, number] => [f(0), f(1)];
    const causes = CAUSES.map(cause => ({ cause, was: per(0, cause), now: per(1, cause) })).filter(c => c.was || c.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
    const whole = (i: 0 | 1) => ones(i, name, r => r.of).map((x, k) => ({ ...x, v: both[i][k].us })), j = judge(whole(0), whole(1), p, { kind: true, held: held(name) }), rate = otherRate(count, failed), stop = moved(j) && gate(name);
    const bins = (l: number[]) => { const m = new Map<number, number>(); for (const us of l) { const k = Math.floor(Math.log10(Math.max(1, us)) * STEPS); m.set(k, (m.get(k) ?? 0) + 1); } return [...m]; };
    return { name, ...c, ...(stop === 'the answers differ' && { answers: pair(s => Object.entries(s.answers[name]).sort((x, y) => y[1] - x[1])[0][0] || 'no status') }), p50: two(i => at(d[i], 0.5)), p95: two(i => at(d[i], 0.95)), bins: [bins(d[0]), bins(d[1])], causes, mean: two(i => causes.reduce((s, c) => s + (i ? c.now : c.was), 0)), ...j,
      verdict: rate ? rate > 0 ? 'fails more often' : 'fails less often' : unended(c) ? 'many did not end' : !count[0] && !count[1] && failed[0] && failed[1] ? 'all failed' : !all[0] ? 'only after' : !all[1] ? 'only before' : other(all) ? all[1] < all[0] ? 'runs less often' : 'runs more often' : stop || j.verdict };
  });
  const weigh = (c: Change) => Math.abs(c.mean[1] * c.count[1] - c.mean[0] * c.count[0]);

  const largest = (s: Side, key: string) => { const f = s.found.filter(f => f.key === key).sort((x, y) => y.us - x.us)[0]; return f && { id: f.id, title: f.title }; };
  const lost = [...new Set([...A.found, ...B.found].map(f => f.key))].map((key): Lost => {
    const who = key.includes('|') ? key.slice(key.indexOf('|') + 1) : '', own = /^(own|wait|unknown|process)\|/.test(key);
    // The time of one kind is judged for each root of that kind. Time that many kinds lose is judged for each root from outside.
    const part = (i: 0 | 1): One[] => own ? ones(i, who, r => r.parts[key] ?? none()) : spread(i ? B : A, key);
    const total = (s: Side) => s.roots.reduce((x, r) => x + (r.parts[key]?.all ?? 0), 0), cost: [number, number] = [total(A) / (each ? Math.max(1, n[0]) : 1), total(B) / (each ? Math.max(1, n[1]) : 1)], c = ran(who);
    const [x, y] = [part(0), part(1)], how = { kind: false, held: own && held(who) }; let j = judge(x, y, p, how);
    // A few long stops of the machine move a mean. So the median must say the same.
    if (clear(j) && judge(x, y, p, { ...how, kind: true }).verdict !== j.verdict) j = { ...j, verdict: 'the machine can explain it' };
    const sure = clear(j), all = arrived(c), counted = !!who && (other(all) || (!each && sure && otherLoad(all)) || otherRate(c.count, c.failed) || unended(c)), stop = each ? 'the load differs' : sure && who && gate(who);
    // The words are about the sum, so the sum must go the same way as the time of each one.
    return { key, name: nameOf(key), cause: CAUSE[key.split('|')[0]], cost, ...j, ...(stop || (sure && counted) ? { verdict: stop || 'the load differs' as const } : sure && (j.verdict === 'faster') !== (cost[1] < cost[0]) && { verdict: 'no clear difference' as const }), ran: counted ? { name: who, ...c } : undefined, found: [largest(A, key), largest(B, key)] };
  });
  return { pace: p.pace, busy: p.busy, slow: p.slow, blind, outside: n, failedOutside: pair(s => some(s.failed, '')), openOutside: pair(s => some(s.open, '')), each, changes: changes.sort((x, y) => weigh(y) - weigh(x)), lost: lost.sort((x, y) => Math.max(...y.cost) - Math.max(...x.cost)) };
}
/** How the load differs, in words, or nothing. Requests that overlap less because each takes less time are the same load, so it is enough that they arrived as far apart as before, or found as many others at work. */
function loadNote(A: Side, B: Side, n: [number, number]): string | undefined {
  if (otherLoad(n)) return `${num(n[0])} events from outside, then ${num(n[1])}`;
  if (unlike(A.asks[''], B.asks[''])) return 'the two did not ask for the same things equally often';
  const at100 = (l: number[]) => Array.from({ length: 100 }, (_, i) => at(l, (i + 0.5) / 100)), [x, y] = [at100(A.gaps), at100(B.gaps)], apart = mean(x.map((v, i) => Math.abs(v - y[i]))) / (mean([...x, ...y]) || 1);
  if (otherLoad([1 + A.ahead, 1 + B.ahead]) && apart > 0.3) return `an event found ${A.ahead.toFixed(1)} others at work on average, then ${B.ahead.toFixed(1)}`;
}
const num = (n: number) => n.toLocaleString('en-US');
/** Whether more than a tenth of the events of one side have no partner on the other. */
const unlike = (x: Counts = {}, y: Counts = {}) => { const all = Math.max(...[x, y].map(c => Object.values(c).reduce((s, n) => s + n, 0))); return Object.keys(x).reduce((s, k) => s + Math.min(x[k], y[k] ?? 0), 0) < 0.9 * all; };
const otherLoad = (n: [number, number]) => Math.max(...n) > 1.1 * Math.min(...n);
type Ran = { count: [number, number]; failed: [number, number]; open: [number, number] };
const arrived = (x: Ran): [number, number] => [x.count[0] + x.failed[0] + x.open[0], x.count[1] + x.failed[1] + x.open[1]];
/** More than a tenth had not ended when a recording stopped. Those are the slowest, so the times of the others say nothing. */
const unended = (x: Ran) => arrived(x).some((n, i) => x.open[i] > n / 10);
const moved = (x: { verdict: Verdict }) => clear(x) || x.verdict === 'the machine can explain it' || x.verdict === 'machine not measured';
/** How much more of the runs failed after than before. 0: about the same, or it did not run on one side. */
const otherRate = (n: [number, number], failed: [number, number]) => { const [x, y] = failed.map((f, i) => f + n[i] ? f / (f + n[i]) : NaN), d = y - x; return Math.abs(d) > 0.1 ? d : 0; };
const recount = ([x, y]: [number, number]) => Math.max(x, y) >= LEAST && (x > 2 * y || y > 2 * x);
/** For each root from outside: the time lost to one thing since the one before it, also in the roots that they began. */
function spread(s: Side, key: string): One[] {
  const out: { t: number; of: Part }[] = [], order = [...s.roots].sort((x, y) => x.t - y.t); let of = none();
  for (const r of order) { add(of, r.parts[key]); if (r.outer) { out.push({ t: r.t, of }); of = none(); } }
  if (out.length) add(out[out.length - 1].of, of);
  return out.map(({ t, of }) => ({ t, v: of.all, code: of.code, queue: of.queue, timer: 0, n: 0 }));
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
export function why(x: Judged & Partial<Ran> & { answers?: [string, string] }): string {
  const r = x.range, m = x.machine;
  switch (x.verdict) {
    case 'faster': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range). The machine alone, as measured, can bring it down to ${x2(m![0])}.`;
    case 'slower': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range). The machine alone, as measured, can bring it up to ${x2(m![1])}.`;
    case 'the machine can explain it': return `${x2(r![0])} to ${x2(r![1])} times the time before, but ${x.held ? `most of the time of this kind goes to the disk, the thread pool, child processes or other services. They change its own code between the calls too. ${callsNote(x.calls!)}` : x.shared ? `in time that other programs can make longer too: the disk, the thread pool, child processes, another service or a queue. ${callsNote(x.calls!)}` : 'the machine alone can make that. Record both again when it is quiet.'}`;
    case 'no clear difference': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range), so ${r![0] <= 1 && r![1] >= 1 ? 'it can be no change at all' : 'any change is under 5%'}.`;
    case 'machine not measured': return `${x2(r![0])} to ${x2(r![1])} times the time before, but nothing says how fast the machine was on one side against the other. Record both again in the same way.`;
    case 'too few to say': return x.count && Math.max(...x.count) === 1 ? 'One run on each side does not show how much two runs of the same code differ.' : `A verdict needs ${LEAST} on each side, spread over the recording.`;
    case 'runs less often': case 'runs more often': return `It ran ${times(came(x)[1])}. Before, it ran ${times(came(x)[0])}.`;
    case 'the load differs': return `${x.count && otherLoad(came(x)) ? `It ran ${times(came(x)[1])}. Before, it ran ${times(came(x)[0])}. So` : 'The two recordings did not get the same events, so'} this says nothing about the code. Record both again with the same load.`;
    case 'the answers differ': return x.answers ? `${x.answers[0] === x.answers[1] ? `The answers are not the same mix of status codes` : `Most answers had status ${x.answers[1]}. Before, ${x.answers[0]}`}. So the two did not do the same work.` : 'The two recordings did not give the same answers, so this is not the same work.';
    case 'many did not end': return `${unfinished(x as Ran, 1)} had not ended when the recording stopped. Before, ${unfinished(x as Ran, 0)}. The slowest are missing, so the times say nothing.`;
    case 'fails more often': case 'fails less often': return `${failures(x, 1)} failed. Before, ${failures(x, 0)} failed. The times are only of those that did not fail.`;
    case 'all failed': return `It failed each time: ${times(x.failed![0])} before, ${times(x.failed![1])} after. Only what does not fail is compared.`;
    case 'only before': return 'It did not run in the second recording.';
    case 'only after': return 'It did not run in the first recording.';
  }
}
const came = (x: Partial<Ran>) => arrived(x as Ran), unfinished = (x: Ran, i: 0 | 1) => `${num(x.open[i])} of ${num(arrived(x)[i])}`;
const failures = (x: { count?: [number, number]; failed?: [number, number] }, i: 0 | 1) => `${x.failed![i].toLocaleString('en-US')} of ${num(x.failed![i] + x.count![i])}`;
/** Such as "0 → 40 failed", or nothing when all ended well. */
export const failedNote = (x: { failed: [number, number]; open: [number, number] }) => [x.failed[0] || x.failed[1] ? `${x.failed.map(num).join(' → ')} failed` : '', x.open[0] || x.open[1] ? `${x.open.map(num).join(' → ')} did not end` : ''].filter(Boolean).join(', ');
const callsNote = ([x, y]: [number, number]) => Math.max(x, y) < 0.5 ? 'Record both again in turn, to see if it stays.' : otherLoad([x, y]) ? `The code changed how often it asks: ${+x.toFixed(1)} calls for each event, then ${+y.toFixed(1)}.` : 'The number of calls is the same.';
const times = (n: number) => n === 1 ? 'once' : `${n.toLocaleString('en-US')} times`;
/** What to say of a thing that costs time. `tone` is set only with evidence. */
export function sayLost(x: Lost): { text: string; tone?: 'good' | 'bad' } {
  if (x.ran && otherRate(x.ran.count, x.ran.failed)) return { text: `${x.ran.name} failed ${failures(x.ran, 1)} times, not ${failures(x.ran, 0)}` };
  if (x.ran && unended(x.ran)) return { text: `${unfinished(x.ran, 1)} of ${x.ran.name} did not end, before ${unfinished(x.ran, 0)}` };
  if (x.ran) { const [was, now] = arrived(x.ran); return { text: !now ? `${x.ran.name} did not run` : `${x.ran.name} ran ${times(now)}, not ${num(was)}` }; }
  if (clear(x)) return { text: by(x.cost), tone: x.verdict === 'faster' ? 'good' : 'bad' };
  return { text: x.verdict === 'no clear difference' ? 'no clear change' : x.held ? 'most of its time is in calls, so not clear' : x.verdict };
}
/** The cost on one side. A kind that never ended well there has none. */
export const costOf = (x: Lost, i: 0 | 1) => x.ran && !x.ran.count[i] ? '–' : ms(x.cost[i]);
/** Kinds that ran a very different number of times for the same load. */
export const oftener = (c: Comparison) => c.each ? [] : c.changes.filter(x => recount(arrived(x)));
/** What the machine did, when that limits what the comparison can say. */
export function machineNote(c: Comparison): string {
  const more = [...(c.failedOutside.some(Boolean) ? [`${c.failedOutside.map(num).join(' and ')} failed`] : []), ...(c.openOutside.some(Boolean) ? [`${c.openOutside.map(num).join(' and ')} did not end`] : [])];
  return [paceNote(c), c.pace && c.blind, c.each ? `The load was not the same: ${c.each}. So no change in time gets a verdict.` : '', more.length ? `Of the events from outside, ${more.join(', and ')}.` : ''].filter(Boolean).join(' ');
}
function paceNote(c: Comparison): string {
  if (!c.pace) return c.blind ?? 'The pace of the machine was not measured, so a busy machine can explain any change here.';
  const most = Math.max(...c.busy), which = c.busy[0] > BUSY && c.busy[1] > BUSY ? 'both recordings' : `the ${c.busy[0] > BUSY ? 'first' : 'second'} recording`;
  if (most > BUSY) return `The machine was very busy in ${which}: a fixed piece of work took up to ${most.toFixed(1)} times as long as on a quiet one. So only a change in timers of the program can get a verdict.`;
  return most > CALM ? `The machine was up to ${c.slow.toFixed(1)} times slower than at its quietest. Each verdict allows for that.` : '';
}

export type Headline = { /** The kind that the first line is about. */ x?: Change; title: string; more: { text: string; tone?: 'good' | 'bad' }[] };
/** What to say first. The page, the picture and the terminal all begin with this. */
export function headline(c: Comparison): Headline {
  const sure = c.changes.filter(clear), pick = (v: Verdict) => c.changes.find(x => x.verdict === v), hangs = (y: Change) => y.verdict === 'many did not end', broken = c.changes.filter(y => y.verdict === 'fails more often' || (hangs(y) && y.open[1] / arrived(y)[1] > y.open[0] / Math.max(1, arrived(y)[0]) + 0.1)), fails = (y: Change) => hangs(y) ? `${y.name}: ${unfinished(y, 1)} did not end, before ${unfinished(y, 0)}` : `${y.name} fails more often: ${failures(y, 1)}, before ${failures(y, 0)}`;
  const stuck = c.changes.filter(hangs).sort((a, b) => b.open[1] - a.open[1])[0], x = (broken[0] && hangs(broken[0]) ? stuck : broken[0]) ?? sure[0] ?? stuck ?? pick('the machine can explain it') ?? pick('machine not measured') ?? pick('the load differs') ?? pick('the answers differ') ?? pick('no clear difference') ?? pick('too few to say') ?? c.changes.find(x => !x.verdict.startsWith('only')) ?? c.changes[0];
  const more: Headline['more'] = [...broken.filter(y => y !== x).slice(0, 2).map(y => ({ text: `${fails(y)}.`, tone: 'bad' as const })), ...sure.filter(y => y !== x).slice(0, 2).map(y => ({ text: `${y.name} is ${y.verdict}${y.verdict === x!.verdict ? ' too' : ''}: ${ms(y.p50[0])} → ${ms(y.p50[1])}.`, tone: y.verdict === 'faster' ? 'good' as const : 'bad' as const }))];
  for (const y of oftener(c).slice(0, 2)) more.push({ text: `${y.name} ran ${times(arrived(y)[1])}. Before, it ran ${times(arrived(y)[0])}.` });
  const rest = c.changes.filter(y => y !== x && y.verdict === 'no clear difference').length; if (rest) more.push({ text: `${rest} other kind${rest > 1 ? 's' : ''}: no clear change.` });
  return { x, more, title: !x ? 'Nothing ran in either one' : clear(x) ? `${x.name} is ${x.verdict}` : x.verdict === 'fails more often' || hangs(x) ? fails(x) : x.verdict === 'the answers differ' ? `${x.name} does not answer the same` : x.verdict === 'the load differs' ? 'The load was not the same' : x.verdict === 'the machine can explain it' ? `${x.name}: the machine can explain this` : x.verdict === 'machine not measured' ? c.blind ? 'The two were not recorded in the same way' : `${x.name}: the machine was not measured`
    : x.verdict === 'no clear difference' ? 'No clear change' : x.verdict === 'too few to say' || x.verdict === 'all failed' ? `${x.name}: ${x.verdict}` : x.verdict.startsWith('only') ? 'No kind of event is in both' : `${x.name} ${x.verdict}` };
}

export function compareText(before: Analysis, after: Analysis): string {
  const c = compare(before, after), out: string[] = [`${before.rec.meta.title}  →  ${after.rec.meta.title}`, ''], note = machineNote(c), h = headline(c);
  out.push(`${h.title}.`, ...h.more.map(m => m.text), '');
  if (note) out.push(note, '');
  for (const x of c.changes.slice(0, 12)) {
    out.push(`${x.name}: ${x.verdict}${clear(x) ? `, ${by(x.p50)}` : ''}. ${why(x)}`);
    out.push(`    count ${x.count[0]} → ${x.count[1]}${failedNote(x) && ` (${failedNote(x)})`}    p50 ${x.p50.map((v, i) => x.count[i] ? ms(v) : '–').join(' → ')}    p95 ${x.p95.map((v, i) => x.count[i] ? ms(v) : '–').join(' → ')}`);
    const moved = x.causes.filter(k => Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03).slice(0, 4);
    if (moved.length && x.count[0] && x.count[1]) out.push(`    mean ${ms(x.mean[0])} → ${ms(x.mean[1])}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${k.now > k.was ? '+' : '−'}${ms(Math.abs(k.now - k.was))}`).join(', ')}`);
  }
  if (c.changes.length > 12) out.push(`${c.changes.length - 12} more kinds`);
  if (c.lost.length) out.push('', `What costs time, ${c.each ? 'for each event' : 'over all events'}, before → after`, ...c.lost.slice(0, 12).map(x => `  ${costOf(x, 0).padStart(9)} → ${costOf(x, 1).padEnd(9)}  ${x.name}: ${sayLost(x).text}`), ...(c.lost.length > 12 ? [`  ${c.lost.length - 12} more`] : []));
  return out.join('\n');
}
