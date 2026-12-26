/** Two recordings of one program: what changed for each kind of event and for each thing that costs time, and whether the machine alone can explain it.
 *
 *  What is assumed about the machine, and checked on recordings of the same code (see `test/compare.test.ts`):
 *  - A machine that was up to `p` times slower than its quiet self makes any time at most `p` times longer. It is taken from the slowest tenth of the busier recording: the two means can be the same while each part had another pace. A wait for something outside does not scale with the CPU, so this gives the machine too much, never too little.
 *  - Queues of the program itself (behind other work, for a pool or a lock) have no such limit when the machine was not calm: near its limit a program that is 1.3 times slower queued 65 times longer. So what is lost in a queue gets no verdict then. A whole kind still gets one: to hold its queues back too hid most real fixes and stopped no more wrong verdicts. So a program near its limit can still get a wrong one.
 *  - None of this holds for a machine that was very busy. Then code is put off its core and queues feed on themselves: one pace measured 28 times more time for the same code.
 *    So of a very busy recording only the waits for something outside count, and with less than half of its time in them it proves nothing.
 *    A wait in a queue of the program itself is not one of them, also when a timer empties the queue: it grew from 25 to 150 ms on a busy machine. */
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Cause, type Finding, type Seg } from './engine/index.ts';

export type Verdict = 'faster' | 'slower' | 'no clear difference' | 'the machine can explain it' | 'machine not measured' | 'too few to say' | 'runs less often' | 'runs more often' | 'only before' | 'only after' | 'the load differs';
/** A ratio is after / before. */
export type Range = [number, number];
type Judged = {
  verdict: Verdict;
  /** 95% range of the ratio. Absent with too few events. */
  range?: Range;
  /** What the machine alone can make of the ratio. The high end is -1 when there is no limit. */
  machine?: Range;
};
export type Change = Judged & {
  name: string;
  /** Roots that ended without a failure. */
  count: [number, number];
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
  ran?: { name: string; count: [number, number] };
  /** The largest finding about it on each side. */
  found: [{ id: string; title: string } | undefined, { id: string; title: string } | undefined];
};
export type Comparison = {
  /** How much longer the same piece of work took on the machine in the second recording. 1 is the same, 0 is not measured. */
  pace: number;
  /** For each recording: how much longer that work took than on the quiet machine. Over `BUSY`, only waits for something outside count. */
  busy: [number, number]; slow: number;
  /** Roots that no other root began. */
  outside: [number, number]; /** The costs are for each of them. */ each: boolean;
  changes: Change[]; lost: Lost[];
};

export const STEPS = 32, BUSY = 1.4;
/** Under this pace the time in a queue of the program is taken to grow no more than the code does. Over it, a program near its limit can queue without end. */
const CALM = 1.15;
/** A change under this is no change to speak of, however sure it is. */
const SMALL = 0.05;
const LEAST = 8, ROUNDS = 1000, BLOCKS = 20;
const OUTSIDE = new Set<Cause>(['timer', 'net', 'db', 'dns', 'io']); // not the disk, the thread pool or a child process: these share this machine
const at = (d: number[], p: number) => d.length ? d[Math.min(d.length - 1, Math.ceil(p * d.length) - 1)] : 0;
const sorted = (d: number[]) => [...d].sort((x, y) => x - y);
const mean = (d: number[]) => d.reduce((s, x) => s + x, 0) / (d.length || 1);

/** `v`: the time to compare. `w`: the part of it that waits for something outside. `q`: the part in a queue of the program itself, for what costs time. */
type One = { t: number; v: number; w: number; q: number };
/** Draws one side again and again. Roots that ran at the same time share their luck, so whole stretches of time are drawn, not single roots. */
function draws(l: One[], middle: boolean): ((next: () => number) => number) | undefined {
  if (l.length < LEAST) return;
  const t0 = Math.min(...l.map(x => x.t)), step = (Math.max(...l.map(x => x.t)) - t0 + 1) / BLOCKS, ids = new Map<number, number>();
  const of = l.map(x => { const b = Math.floor((x.t - t0) / step); return ids.get(b) ?? ids.set(b, ids.size).get(b)!; }), n = ids.size;
  if (n < 5) return;
  const size = new Array<number>(n).fill(0), sum = new Array<number>(n).fill(0); l.forEach((x, i) => { size[of[i]]++; sum[of[i]] += x.v; });
  const order = l.map((_, i) => i).sort((i, j) => l[i].v - l[j].v);
  return next => {
    const times = new Array<number>(n).fill(0); let all = 0, total = 0;
    for (let i = 0; i < n; i++) { const b = Math.floor(next() * n); times[b]++; all += size[b]; total += sum[b]; }
    if (!middle) return total / all;
    let k = 0; for (const i of order) if ((k += times[of[i]]) >= all / 2) return l[i].v;
    return l[order[order.length - 1]].v;
  };
}
/** The range of the ratio, by drawing each side again many times. The draws are always the same. */
function range(a: One[], b: One[], middle: boolean): Range | undefined {
  const A = draws(a, middle), B = draws(b, middle); if (!A || !B) return;
  let seed = 1; const next = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const r = Array.from({ length: ROUNDS }, () => { const y = B(next), x = A(next); return x ? y / x : y ? 1e6 : 1; }).sort((x, y) => x - y);
  return [at(r, 0.025), at(r, 0.975)];
}
/** `slow`: how much longer than on the quiet machine the fixed piece of work took in the slowest tenth of the busier recording. */
type Pace = { pace: number; busy: [number, number]; slow: number };
/** What the machine alone can make of after / before. Each side is taken at the least time that a quiet machine can have given it. */
function machine(a: One[], b: One[], { busy, slow: p }: Pace, middle: boolean): Range {
  const mid = (l: One[], f: (x: One) => number) => middle ? at(sorted(l.map(f)), 0.5) : mean(l.map(f));
  const least = (l: One[], side: 0 | 1) => { const all = mid(l, x => x.v); return !all ? 1 : busy[side] <= CALM ? 1 / p : busy[side] <= BUSY ? mid(l, x => x.v - x.q) / all / p : mean(l.map(x => x.w)) < mean(l.map(x => x.v)) / 2 ? 0 : mid(l, x => x.w) / all / p; };
  const lo = least(a, 0), hi = least(b, 1); return [lo, hi ? 1 / hi : -1];
}
function judge(a: One[], b: One[], p: Pace, middle: boolean): Judged {
  const r = range(a, b, middle); if (!r) return { verdict: 'too few to say' };
  if ((r[0] <= 1 && r[1] >= 1) || (r[0] > 1 - SMALL && r[1] < 1 + SMALL)) return { verdict: 'no clear difference', range: r, machine: p.pace ? machine(a, b, p, middle) : undefined };
  if (!p.pace) return { verdict: 'machine not measured', range: r };
  const m = machine(a, b, p, middle);
  return { verdict: r[1] < m[0] ? 'faster' : m[1] > 0 && r[0] > m[1] ? 'slower' : 'the machine can explain it', range: r, machine: m };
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

/** How long a part of a ledger waited for something outside the program: a timer that the root set itself, up to its delay, or a call that this program does not answer itself. */
function outside(a: Analysis, root: number, s: Seg): number {
  if (!OUTSIDE.has(s.cause) || s.via || s.inside !== undefined) return 0;
  const end = s.t1 - s.stall, nd = s.by.node >= 0 ? a.rec.nodes[s.by.node] : undefined;
  if (s.cause !== 'timer') return Math.max(0, end - s.t0);
  return nd?.root === root && nd.delay >= 0 ? Math.max(0, Math.min(end, nd.init + nd.delay) - s.t0) : 0;
}

/** All that is read from one recording. */
export type Side = { pace: number[]; roots: { name: string; t: number; us: number; outer: boolean; totals: Partial<Record<Cause, number>>; /** Its waits for something outside the program. */ out: number; parts: Record<string, number> }[]; found: { key: string; id: string; title: string; us: number }[] };
export function side(a: Analysis): Side {
  const roots: Side['roots'] = [];
  a.rec.roots.forEach((r, i) => {
    if (r.failed || r.t1 < 0) return;
    const L = a.ledger(i), parts: Record<string, number> = {}; for (const s of L.segs) { const k = thing(a, r.name, s); parts[k] = (parts[k] ?? 0) + s.t1 - s.t0; }
    roots.push({ name: r.name, t: r.t0, us: r.t1 - r.t0, outer: (r.parent ?? -1) < 0, totals: L.totals, out: L.segs.reduce((s, x) => s + outside(a, i, x), 0), parts });
  });
  return { pace: (a.rec.meta.pace ?? []).map(p => p[1]), roots, found: a.findings().flatMap(f => { const key = f.minor ? undefined : about(a, f); return key === undefined ? [] : [{ key, id: f.id, title: f.title, us: f.cost.reduce((s, c) => s + c.us, 0) }]; }) };
}

export const compare = (before: Analysis, after: Analysis): Comparison => compareSides(side(before), side(after));
export function compareSides(A: Side, B: Side): Comparison {
  const known = A.pace.length > 0 && B.pace.length > 0, quiet = Math.min(at(sorted(A.pace), 0.1), at(sorted(B.pace), 0.1));
  const p: Pace = known ? { pace: mean(B.pace) / mean(A.pace), busy: [mean(A.pace) / quiet, mean(B.pace) / quiet], slow: Math.max(at(sorted(A.pace), 0.9), at(sorted(B.pace), 0.9), mean(A.pace), mean(B.pace)) / quiet } : { pace: 0, busy: [0, 0], slow: 0 };
  const outer = (s: Side) => s.roots.filter(r => r.outer).length;
  const kinds = (s: Side) => { const m = new Map<string, Side['roots']>(); for (const r of s.roots) (m.get(r.name) ?? m.set(r.name, []).get(r.name)!).push(r); return m; };
  const KA = kinds(A), KB = kinds(B), ran = (name: string): [number, number] => [KA.get(name)?.length ?? 0, KB.get(name)?.length ?? 0];
  const n: [number, number] = [outer(A), outer(B)], each = otherLoad(n), other = (c: [number, number]) => !each && recount(c);

  const changes = [...new Set([...KA.keys(), ...KB.keys()])].map((name): Change => {
    const both = [KA.get(name) ?? [], KB.get(name) ?? []] as const, count = ran(name), d = both.map(l => sorted(l.map(r => r.us))), ones = both.map(l => l.map((r): One => ({ t: r.t, v: r.us, w: r.out, q: 0 })));
    const per = (i: 0 | 1, c: Cause) => mean(both[i].map(r => r.totals[c] ?? 0)), pair = (f: (i: 0 | 1) => number): [number, number] => [f(0), f(1)];
    const causes = CAUSES.map(cause => ({ cause, was: per(0, cause), now: per(1, cause) })).filter(c => c.was || c.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
    const j = judge(ones[0], ones[1], p, true), clear = j.verdict === 'faster' || j.verdict === 'slower';
    const bins = (l: number[]) => { const m = new Map<number, number>(); for (const us of l) { const k = Math.floor(Math.log10(Math.max(1, us)) * STEPS); m.set(k, (m.get(k) ?? 0) + 1); } return [...m]; };
    return { name, count, p50: pair(i => at(d[i], 0.5)), p95: pair(i => at(d[i], 0.95)), bins: [bins(d[0]), bins(d[1])], causes, mean: pair(i => causes.reduce((s, c) => s + (i ? c.now : c.was), 0)), ...j,
      verdict: !count[0] ? 'only after' : !count[1] ? 'only before' : !clear && other(count) ? count[1] < count[0] ? 'runs less often' : 'runs more often' : j.verdict };
  });
  const weigh = (c: Change) => Math.abs(c.mean[1] * c.count[1] - c.mean[0] * c.count[0]);

  const largest = (s: Side, key: string) => { const f = s.found.filter(f => f.key === key).sort((x, y) => y.us - x.us)[0]; return f && { id: f.id, title: f.title }; };
  const lost = [...new Set([...A.found, ...B.found].map(f => f.key))].map((key): Lost => {
    const who = key.includes('|') ? key.slice(key.indexOf('|') + 1) : '', wait = key.startsWith('wait|'), own = /^(own|wait|unknown|process)\|/.test(key);
    // The time of one kind is judged for each root of that kind. Time that many kinds lose is judged for each root from outside.
    const part = (s: Side): One[] => {
      if (!own) return spread(s, key);
      const l = s.roots.filter(r => r.name === who), holds = wait && mean(l.map(r => r.out)) >= mean(l.map(r => r.us)) / 2; // else a busy machine made the waits longer too
      return l.map(r => ({ t: r.t, v: r.parts[key] ?? 0, w: holds ? Math.min(r.parts[key] ?? 0, r.out) : 0, q: 0 }));
    };
    const total = (s: Side) => s.roots.reduce((x, r) => x + (r.parts[key] ?? 0), 0), cost: [number, number] = [total(A) / (each ? Math.max(1, n[0]) : 1), total(B) / (each ? Math.max(1, n[1]) : 1)], c = ran(who);
    return { key, name: nameOf(key), cause: CAUSE[key.split('|')[0]], cost, ...judge(part(A), part(B), p, false), ...(each && { verdict: 'the load differs' as const }), ran: who && other(c) ? { name: who, count: c } : undefined, found: [largest(A, key), largest(B, key)] };
  });
  return { ...p, outside: n, each, changes: changes.sort((x, y) => weigh(y) - weigh(x)), lost: lost.sort((x, y) => Math.max(...y.cost) - Math.max(...x.cost)) };
}
/** The number of roots from outside is the load. When it is not the same, what a kind costs and how often it ran say nothing about the code. */
const otherLoad = (n: [number, number]) => Math.max(...n) > 1.1 * Math.min(...n);
const recount = ([x, y]: [number, number]) => Math.max(x, y) >= LEAST && (x > 2 * y || y > 2 * x);
/** For each root from outside: the time lost to one thing since the one before it, also in the roots that they began. */
function spread(s: Side, key: string): One[] {
  const out: One[] = [], order = [...s.roots].sort((x, y) => x.t - y.t); let v = 0;
  for (const r of order) { v += r.parts[key] ?? 0; if (r.outer) { out.push({ t: r.t, v, w: 0, q: 0 }); v = 0; } }
  if (out.length) out[out.length - 1].v += v;
  if (!/^gc/.test(key)) for (const x of out) x.q = x.v; // all the others that many kinds share are queues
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
export function why(x: Judged & { count?: [number, number] }): string {
  const r = x.range, m = x.machine;
  switch (x.verdict) {
    case 'faster': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range). The machine alone can bring it down to ${x2(m![0])}, no lower.`;
    case 'slower': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range). The machine alone can bring it up to ${x2(m![1])}, no higher.`;
    case 'the machine can explain it': return `${x2(r![0])} to ${x2(r![1])} times the time before, but the machine alone can make that. Record both again when it is quiet.`;
    case 'no clear difference': return `${x2(r![0])} to ${x2(r![1])} times the time before (95% range), so ${r![0] <= 1 && r![1] >= 1 ? 'it can be no change at all' : 'any change is under 5%'}.`;
    case 'machine not measured': return `${x2(r![0])} to ${x2(r![1])} times the time before, but nothing says how fast the machine was. Record both again.`;
    case 'too few to say': return x.count && Math.max(...x.count) === 1 ? 'One run on each side does not show how much two runs of the same code differ.' : `A verdict needs ${LEAST} on each side, spread over the recording.`;
    case 'runs less often': case 'runs more often': return `It ran ${times(x.count![1])}. Before, it ran ${times(x.count![0])}.`;
    case 'the load differs': return 'The two recordings did not get the same number of events, so this says nothing about the code. Record both again with the same load.';
    case 'only before': return 'It did not run in the second recording.';
    case 'only after': return 'It did not run in the first recording.';
  }
}
const times = (n: number) => n === 1 ? 'once' : `${n.toLocaleString('en-US')} times`;
/** What to say of a thing that costs time. `tone` is set only with evidence. */
export function sayLost(x: Lost): { text: string; tone?: 'good' | 'bad' } {
  if (x.ran) return { text: !x.ran.count[1] ? `${x.ran.name} did not run` : `${x.ran.name} ran ${times(x.ran.count[1])}, not ${x.ran.count[0].toLocaleString('en-US')}` };
  if (clear(x)) return { text: by(x.cost), tone: x.verdict === 'faster' ? 'good' : 'bad' };
  return { text: x.verdict === 'no clear difference' ? 'no clear change' : x.verdict };
}
/** Kinds that ran a very different number of times for the same load. */
export const oftener = (c: Comparison) => c.each ? [] : c.changes.filter(x => recount(x.count));
/** What the machine did, when that limits what the comparison can say. */
export function machineNote(c: Comparison): string {
  return [paceNote(c), c.each ? `The load was not the same: ${c.outside[0].toLocaleString('en-US')} events from outside, then ${c.outside[1].toLocaleString('en-US')}. So what costs time gets no verdict.` : ''].filter(Boolean).join(' ');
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
  const sure = c.changes.filter(clear), pick = (v: Verdict) => c.changes.find(x => x.verdict === v), x = sure[0] ?? pick('the machine can explain it') ?? pick('machine not measured') ?? pick('no clear difference') ?? c.changes[0];
  const more: Headline['more'] = sure.slice(1, 3).map(y => ({ text: `${y.name} is ${y.verdict} too: ${ms(y.p50[0])} → ${ms(y.p50[1])}.`.replace(' too:', y.verdict === x.verdict ? ' too:' : ':'), tone: y.verdict === 'faster' ? 'good' : 'bad' }));
  for (const y of oftener(c).slice(0, 2)) more.push({ text: `${y.name} ran ${times(y.count[1])}. Before, it ran ${times(y.count[0])}.` });
  const rest = c.changes.filter(y => y !== x && y.verdict === 'no clear difference').length; if (rest) more.push({ text: `${rest} other kind${rest > 1 ? 's' : ''}: no clear change.` });
  return { x, more, title: !x ? 'Nothing ran in either one' : clear(x) ? `${x.name} is ${x.verdict}` : x.verdict === 'the machine can explain it' ? `${x.name}: the machine can explain this` : x.verdict === 'machine not measured' ? `${x.name}: the machine was not measured`
    : x.verdict === 'no clear difference' ? 'No clear change' : x.verdict === 'too few to say' ? `${x.name}: too few to say` : x.verdict.startsWith('only') ? 'No kind of event is in both' : `${x.name} ${x.verdict}` };
}

export function compareText(before: Analysis, after: Analysis): string {
  const c = compare(before, after), out: string[] = [`${before.rec.meta.title}  →  ${after.rec.meta.title}`, ''], note = machineNote(c), h = headline(c);
  out.push(`${h.title}.`, ...h.more.map(m => m.text), '');
  if (note) out.push(note, '');
  for (const x of c.changes.slice(0, 12)) {
    out.push(`${x.name}: ${x.verdict}${clear(x) ? `, ${by(x.p50)}` : ''}. ${why(x)}`);
    out.push(`    count ${x.count[0]} → ${x.count[1]}    p50 ${ms(x.p50[0])} → ${ms(x.p50[1])}    p95 ${ms(x.p95[0])} → ${ms(x.p95[1])}`);
    const moved = x.causes.filter(k => Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03).slice(0, 4);
    if (moved.length && x.count[0] && x.count[1]) out.push(`    mean ${ms(x.mean[0])} → ${ms(x.mean[1])}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${k.now > k.was ? '+' : '−'}${ms(Math.abs(k.now - k.was))}`).join(', ')}`);
  }
  if (c.changes.length > 12) out.push(`${c.changes.length - 12} more kinds`);
  if (c.lost.length) out.push('', `What costs time, ${c.each ? 'for each event' : 'over all events'}, before → after`, ...c.lost.slice(0, 12).map(x => `  ${ms(x.cost[0]).padStart(9)} → ${ms(x.cost[1]).padEnd(9)}  ${x.name}: ${sayLost(x).text}`), ...(c.lost.length > 12 ? [`  ${c.lost.length - 12} more`] : []));
  const list = (title: string, fs: string[]) => { if (fs.length) out.push('', title, ...fs.slice(0, 8).map(s => `  ${s}`), ...(fs.length > 8 ? [`  ${fs.length - 8} more`] : [])); };
  // Repeats are counts, so they say something also when the machine was busy.
  const was = before.again().findings.filter(f => !f.minor), now = after.again().findings.filter(f => !f.minor), not = (a: typeof was, b: typeof was) => a.filter(f => !b.some(x => x.key === f.key)).map(f => f.title);
  list('No longer asked again', not(was, now)); list('Asked again, new', not(now, was));
  return out.join('\n');
}
