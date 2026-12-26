/** Two recordings of one program, side by side: what was measured, what the machine can have moved, how many calls each event made, and what else was not the same.
 *
 *  It never says why a time changed, for two recordings cannot show that. Every number here is read from the recordings. The one estimate is `machine`, and it says so.
 *  The terminal, `--json`, the page and the picture print the words and numbers of one `Comparison`. None of them has a rule of its own. */
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Cause, type Finding, type Seg } from './engine/index.ts';
import type { Meta } from './recording.ts';

type Two<T = number> = [before: T, after: T];
/** One measure on both sides, ready to print. */
export type Pair = { what: string; /** Null where it was not measured. */ was: string | null; now: string | null };
/** `other`: named as not the same. */
type Marked = Pair & { other: boolean };
export type Change = {
  name: string;
  /** All events of the kind. `ok`: ended without a failure; the times and the calls are of these. `open`: had not ended when the recording stopped. `ran` is `ok`, `failed` and `open` added up. */
  ran: Two; ok: Two; failed: Two; open: Two;
  /** Of these, how many began inside other events. */
  inner: Two;
  /** Null on a side where no event ended without a failure, for nothing was measured there. */
  p50: Two<number | null>; p95: Two<number | null>; mean: Two<number | null>;
  /** How the median changed, such as "43% less". Absent when one side has no time. */
  by?: string;
  /** An estimate: where the median before would be if this kind had felt the machine as the fixed work did. */
  machine?: Two;
  /** How the times lie: `[step, number of events]` for each step of a log scale with `STEPS` steps for each factor of 10. */
  bins: Two<[number, number][]>;
  /** Mean time of an event by where it went, largest change first. They add up to `mean`, and are null where it is. */
  causes: { cause: Cause; was: number | null; now: number | null }[];
  /** Calls that the recorder saw one event make to the system and to other services, on average. Those that differ come first. */
  calls: Marked[];
  /** How the events came. Absent when they all began inside other events. */
  load?: Marked[];
  /** All that was not the same for this kind beside the times. */
  differs: string[];
};
/** One thing that costs time, such as the queue behind one kind. It comes from every ledger, so it does not depend on which findings passed their limits. */
export type Lost = {
  key: string; name: string; cause: Cause;
  /** For its own time: for each event of the kind that ended well. For time that kinds share: for each event from outside that ended, failed or not. Absent when there is none. */
  cost: Two<number | null>; count: Two;
  by?: string;
  /** The largest finding about it on each side. */
  found: Two<{ id: string; title: string } | undefined>;
};
export type Comparison = {
  titles: Two<string>;
  /** What to say first, the kind that it is about, and what else stands out. */
  title: string; first?: string; more: string[];
  /** What the comparison cannot tell. */
  limits: string;
  /** How fast the machine was, in words, and how much longer the fixed work took in the second recording. */
  machine: string; pace?: Two;
  differs: { what: string; text: string }[];
  changes: Change[]; lost: Lost[];
};

/** Said wherever a comparison is shown. */
export const NOT_WHY = 'These are measurements. perfly does not know why a time changed';
/** What the comparison says when it names no difference beside the times. */
export const NOTHING = 'no count or setting that perfly compares, and nothing about the load by more than 10% (idle time: 10% of the time between arrivals)';
export const STEPS = 32;
/** Two measures that depend on the clock are named as not the same when they differ by more than this part of the larger one. Counts are named when they differ at all. */
const FAR = 0.1;
const far = (a: number, b: number, of = Math.max(a, b)) => Math.abs(a - b) > FAR * of;
const at = (d: number[], p: number) => d.length ? d[Math.min(d.length - 1, Math.ceil(p * d.length) - 1)] : 0;
const sorted = (d: number[]) => [...d].sort((x, y) => x - y);
const sum = (d: number[]) => d.reduce((s, x) => s + x, 0), mean = (d: number[]) => sum(d) / (d.length || 1);

/** Which thing a part of a ledger is about. A finding maps to the same words, by `about`. */
function thing(a: Analysis, name: string, s: Seg): string {
  const { roots } = a.rec, res = s.by.resource >= 0 ? a.resources[s.by.resource] : undefined;
  if (s.cause === 'process') return `process|${name}`;
  if (s.cause === 'lock' || s.cause === 'pool') return `${s.cause}|${res?.name ?? ''}`;
  if (s.via) return `other|${roots[s.via.root].name}`;
  if (s.cause === 'queued') return `queue|${s.by.root >= 0 ? roots[s.by.root].name : ''}`;
  if (s.cause === 'gc' || s.cause === 'threadpool') return s.cause;
  return `${s.cause === 'run' || s.cause === 'self' ? 'own' : s.cause === 'unknown' || s.cause === 'recorder' ? s.cause : 'wait'}|${name}`;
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
const CAUSE: Record<string, Cause> = { process: 'process', lock: 'lock', pool: 'pool', other: 'shared', queue: 'queued', gc: 'gc', threadpool: 'threadpool', own: 'run', unknown: 'unknown', recorder: 'recorder', wait: 'net' };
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
    case 'recorder': return `Work of perfly itself in ${who}`;
    case 'gc': return 'Garbage collection';
    default: return 'Queue of the thread pool';
  }
}

/** Calls that the recorder saw, by root. A file operation is one step on the disk, so one `readFile` is several. Sockets that no library names are not counted, for one call can wait for them any number of times. */
const CALLS: Record<string, string> = { fs: 'file operations', net: 'network calls', db: 'database calls', child: 'child processes', threadpool: 'thread pool jobs', dns: 'DNS lookups' };
const RAW = /^[A-Z0-9_]+$|^(accept|connect|socket|TLS)\b/;
function callsOf({ rec }: Analysis): Map<number, Counts> {
  const out = new Map<number, Counts>(), add = (root: number, kind: string, n = 1) => { if (root >= 0 && kind in CALLS) count(out.get(root) ?? out.set(root, {}).get(root)!, kind, n); };
  // Crypto and compression that block have a node too, but nothing ever runs after it, for they use no other thread.
  const ran = new Set(rec.runs.map(r => r.node));
  rec.nodes.forEach((n, i) => { if (n.io && (n.io.kind === 'threadpool' ? ran.has(i) : ['net', 'db', 'child'].includes(n.io.kind) ? !RAW.test(n.type) : n.type !== 'FILEHANDLE' && n.type !== 'STATWATCHER')) add(n.root, n.io.kind); });
  // Node names an async file call as a span and shows its steps as nodes. One that blocks has only the span, and one SQL statement sent `times` in a row is one span.
  for (const { root, name, attrs } of rec.spans) { if (attrs.io ? attrs.io !== 'fs' || /^\w+Sync /.test(name) : attrs.kind && !RAW.test(name)) add(root, `${attrs.io ?? attrs.kind}`, +attrs.times || 1); }
  return out;
}

/** Keys of time that belongs to one kind. */
const OWN = /^(?:own|wait|unknown|process|recorder)\|(.*)$/s;
type Counts = Record<string, number>;
const count = (c: Counts, k: string, n = 1) => { c[k] = (c[k] ?? 0) + n; };
/** How events from outside came. `every`: mean time from one to the next. `idle`: how long nothing was at work before one came, as the median and the 90% value; 0 when something was. `together`: how many were at work when one came, with itself. */
type Load = { came: number; every?: number; idle?: Two; together: number; most: number };
type Ended = { us: number; totals: Partial<Record<Cause, number>>; calls: Counts; /** Its time that only its kind can have, by thing. */ own: Counts };
type Kind = { ended: Ended[]; failed: number; open: number; inner: number; load?: Load; /** What events from outside asked for. */ asks: Counts; /** Of all that ended and have one. */ status: Counts };
/** All that is read from one recording. */
export type Side = { title: string; command: string; machine: string; noted: NonNullable<Meta['noted']>; python: boolean; /** The other recording tells the time of perfly itself and this one does not, or the other way round. */ joined: boolean;
  /** For each of the two fixed pieces of work: how long it took each time, sorted. */ pace: number[][]; load?: Load; /** Events from outside that ended, failed or not, and the time that all events lost to what kinds share. */ ended: number; shared: Counts; kinds: Map<string, Kind>; found: { key: string; id: string; title: string; us: number }[] };

/** `joined`: the other recording does not tell the time of the recorder itself, so here too it stays in the code of the program. */
export function side(a: Analysis, joined = false): Side {
  const { roots, meta, threads } = a.rec, kinds: Side['kinds'] = new Map(), shared: Counts = {}, calls = callsOf(a);
  const of = (name: string) => kinds.get(name) ?? kinds.set(name, { ended: [], failed: 0, open: 0, inner: 0, asks: {}, status: {} }).get(name)!;
  roots.forEach((r, i) => {
    const k = of(r.name); if (r.parent < 0) count(k.asks, `${r.attrs.url ?? r.attrs.path ?? ''}`); else k.inner++;
    if (r.t1 < 0) { k.open++; return; }
    if (r.attrs.status !== undefined) count(k.status, `${r.attrs.status}`);
    // What a failed event waited for is its loss too, and the event that it waited behind can be of any kind.
    const L = a.ledger(i), own: Counts = {}; for (const s of L.segs) { const key = joined && s.cause === 'recorder' ? `own|${r.name}` : thing(a, r.name, s), to = OWN.test(key) ? own : shared; to[key] = (to[key] ?? 0) + s.t1 - s.t0; }
    if (r.failed) { k.failed++; return; }
    const { recorder = 0, ...rest } = L.totals, totals = joined && recorder ? { ...rest, run: (rest.run ?? 0) + recorder } : L.totals;
    k.ended.push({ us: r.t1 - r.t0, totals, calls: calls.get(i) ?? {}, own });
  });
  const outer = roots.filter(r => r.parent < 0).sort((x, y) => x.t0 - y.t0), ends = sorted(outer.flatMap(r => r.t1 < 0 ? [] : [r.t1])); let over = 0;
  const came = outer.map((r, i) => { while (over < ends.length && ends[over] <= r.t0) over++; const others = Math.max(0, i - over); return { name: r.name, t: r.t0, together: others + 1, idle: i ? others ? 0 : Math.max(0, r.t0 - ends[over - 1]) : undefined }; });
  const load = (l: typeof came): Load | undefined => { if (!l.length) return; const idle = sorted(l.flatMap(x => x.idle ?? [])); return { came: l.length, every: l.length > 1 ? (l.at(-1)!.t - l[0].t) / (l.length - 1) : undefined, idle: idle.length ? [at(idle, 0.5), at(idle, 0.9)] : undefined, together: mean(l.map(x => x.together)), most: l.reduce((m, x) => Math.max(m, x.together), 0) }; };
  for (const [name, k] of kinds) k.load = load(came.filter(x => x.name === name));
  const pace = meta.pace ?? [];
  return { title: meta.title, command: meta.command, machine: meta.machine, noted: meta.noted ?? [], python: threads.some(t => t.runtime === 'python'), joined, pace: [sorted(pace.map(p => p[1])), sorted(pace.flatMap(p => p[2] ?? []))], load: load(came), ended: ends.length, shared, kinds,
    found: a.findings().flatMap(f => { const key = f.minor ? undefined : about(a, f); return key === undefined ? [] : [{ key, id: f.id, title: f.title, us: sum(f.cost.map(c => c.us)) }]; }) };
}

/* ---------- the words ---------- */
const num = (n: number) => n.toLocaleString('en-US'), few = (x: number) => `${x >= 1 ? +x.toFixed(1) : +x.toPrecision(2)}`;
/** Such as "82% less" or "3.2 times the time". */
function by([was, now]: Two): string {
  if (was === now) return 'the same'; if (ms(was) === ms(now)) return 'the same when rounded'; if (!was) return 'none before'; if (!now) return 'none after'; if (now >= 2 * was) return `${(now / was).toFixed(1)} times the time`;
  const part = Math.abs(1 - now / was) * 100; return `${part < 1 || part > 99 ? Math.min(99.9, Math.max(0.1, part)).toFixed(1) : Math.round(part)}% ${now < was ? 'less' : 'more'}`;
}
/** Two values that differ never look the same: they get as many digits as that needs. */
function apart(a: number, b: number, say: (x: number) => string): Two<string> {
  if (a === b || say(a) !== say(b)) return [say(a), say(b)];
  const unit = say === ms ? ' ms' : '', k = say === ms ? 1000 : 1; for (let d = 2; d < 17; d++) { const [x, y] = [a, b].map(v => `${+(v / k).toPrecision(d)}${unit}`); if (x !== y) return [x, y]; } return [say(a), say(b)];
}
const known = (x: string | null) => x ?? '–';
export const sayWas = (p: Pair) => known(p.was), sayNow = (p: Pair) => known(p.now), sayPair = (p: Pair) => `${p.what} ${sayWas(p)} → ${sayNow(p)}`;
const pairOf = (what: string, x: number | undefined, y: number | undefined, say: (x: number) => string, other: boolean): Marked => { const [was, now] = x === undefined || y === undefined ? [x, y].map(v => v === undefined ? null : say(v)) : other ? apart(x, y, say) : [say(x), say(y)]; return { what, was, now, other }; };
/** The numbers of the load, and which of them are not the same. */
function loads(a?: Load, b?: Load): Marked[] {
  const big = Math.max(a?.every ?? 0, b?.every ?? 0), one = (what: string, x: number | undefined, y: number | undefined, say: (x: number) => string, of?: number) => pairOf(what, x, y, say, x !== undefined && y !== undefined && far(x, y, of)), n: Two = [a?.came ?? 0, b?.came ?? 0];
  return [pairOf('came', n[0], n[1], num, n[0] !== n[1]), one('one every', a?.every, b?.every, ms), one('idle before', a?.idle?.[0], b?.idle?.[0], ms, big), one('idle before, 90%', a?.idle?.[1], b?.idle?.[1], ms, big), one('at once', a?.together, b?.together, few), one('at once, most', a?.most, b?.most, num)].filter(p => p.was !== null || p.now !== null);
}
/** What is not the same in the answers and in what was asked for. */
function mix(a: Kind, b: Kind): string[] {
  const all = (c: Counts) => sum(Object.values(c)), keys = (x: Counts, y: Counts) => [...new Set([...Object.keys(x), ...Object.keys(y)])], out: string[] = [], [m, n] = [all(a.status), all(b.status)], [p, q] = [all(a.asks), all(b.asks)];
  if (m && n) for (const k of keys(a.status, b.status)) { const x = a.status[k] ?? 0, y = b.status[k] ?? 0; if (x * n !== y * m) out.push(`status ${k} ${num(x)} → ${num(y)}`); }
  if (p && q) { const l = keys(a.asks, b.asks).map(k => ({ k, d: (b.asks[k] ?? 0) / q - (a.asks[k] ?? 0) / p })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)), part = sum(l.map(x => Math.abs(x.d))) / 2 * 100, k = l[0].k; if (part > 1e-9) out.push(`other addresses for ${part < 1 ? 'less than 1' : Math.round(part)}%, such as ${k.length > 80 ? `${k.slice(0, 80)}…` : k || 'none'} (${num(a.asks[k] ?? 0)} → ${num(b.asks[k] ?? 0)})`); }
  return out;
}
/** The runtime and the settings of the two, when they are not the same. A recording that noted only the runtime is compared by that. */
function settings(a: Side, b: Side): string | undefined {
  type Of = Side['noted']; const all = [...a.noted, ...b.noted], full = all.every(p => p.settings); if (!a.noted.length || !b.noted.length || !all.every(p => p.by)) return;
  const say = (p: Of[number]) => `${p.by!.replace(/ light$/, ' (recorded with --light)')}${full ? Object.entries(p.settings!).map(([k, v]) => ` ${k}=${v}`).join('') : ''}`, set = (l: (string | undefined)[]) => [...new Set(l.filter(x => x !== undefined))].sort().join(' and ');
  const diff = (l: Of, m: Of) => { const x = set(l.map(say)), y = set(m.map(say)), names = full ? [...new Set(l.flatMap(p => Object.keys(p.marks ?? {})))].filter(k => { const [x, y] = [l, m].map(l => set(l.map(p => p.marks?.[k]))); return y && x !== y; }) : []; return [...(x !== y ? [`${x}  →  ${y}`] : []), ...names.map(k => `${k} has another value`)].join(', '); };
  // The same settings can also be on other programs.
  return diff(a.noted, b.noted) || [...new Set(a.noted.map(p => p.of))].flatMap(of => { const [l, m] = [a, b].map(s => s.noted.filter(p => p.of === of)), d = m.length ? diff(l, m) : ''; return d ? [`${of}: ${d}`] : []; }).join('; ') || undefined;
}
/** How far one part of the mean moved. */
export const moves = (k: { was: number | null; now: number | null }) => Math.abs((k.now ?? 0) - (k.was ?? 0));
/** How many failed or did not end, or on which side the kind is. */
function ends(x: Change): string | undefined {
  const [m, n] = x.ran; if (!m || !n) return `${x.name}: only in the ${m ? 'first' : 'second'} recording`;
  const say = (v: Two, what: string) => v[0] || v[1] ? [`${num(v[1])} of ${num(n)} ${what}, before ${num(v[0])} of ${num(m)}`] : [], all = [...say(x.failed, 'failed'), ...say(x.open, 'did not end')]; return all.length ? `${x.name}: ${all.join('; ')}` : undefined;
}
const medians = (x: Change) => { const [a, b] = x.p50.map(v => ms(v ?? 0)), one = Math.max(...x.ok) === 1; return !x.by ? undefined : `${x.name}: ${a === b ? `${one ? 'it took' : 'the median is'} ${a} in both` : `${one ? `it took ${a}, then ${b}` : `the median went from ${a} to ${b}`}, ${x.by}`}`; };
/** Another part of the events failed or did not end. */
const broke = (x: Change) => { const [m, n] = x.ran; return !!m && !!n && [x.failed, x.open].some(v => Math.abs(v[0] / m - v[1] / n) > FAR); };
/** How many ran, and how they ended when not all ended well. */
export const countsOf = (x: Change): Pair[] => { const p = (what: string, v: Two) => pairOf(what, v[0], v[1], num, false), bad = [p('failed', x.failed), p('did not end', x.open)].filter((_, i) => [x.failed, x.open][i].some(n => n)), part = x.inner.some((n, i) => n && n < x.ran[i]); return [p('ran', x.ran), ...(bad.length ? [p('ended well', x.ok)] : []), ...bad, ...(part ? [p('began inside other events', x.inner)] : [])]; };
/** The same without `ran`, such as "ended well 40 → 0, failed 0 → 40". */
export const endsNote = (x: Change) => countsOf(x).slice(1).map(sayPair).join(', ');

export const compare = (before: Analysis, after: Analysis): Comparison => { const joined = !before.rec.meta.apart !== !after.rec.meta.apart; return compareSides(side(before, joined), side(after, joined)); };
export function compareSides(A: Side, B: Side): Comparison {
  const both = <T>(f: (s: Side) => T): Two<T> => [f(A), f(B)], none: Kind = { ended: [], failed: 0, open: 0, inner: 0, asks: {}, status: {} };
  // The fixed work, at five places of its spread. It always holds 1: the machine can also have been the same.
  const work = [0, 1].filter(k => A.pace[k].length && B.pace[k].length), ratios = work.flatMap(k => [0.1, 0.25, 0.5, 0.75, 0.9].map(p => at(B.pace[k], p) / at(A.pace[k], p))), pace: Two | undefined = work.length ? [Math.min(1, ...ratios), Math.max(1, ...ratios)] : undefined;

  const changes = [...new Set([...A.kinds.keys(), ...B.kinds.keys()])].map((name): Change => {
    const k = both(s => s.kinds.get(name) ?? none), two = <T>(f: (k: Kind) => T): Two<T> => [f(k[0]), f(k[1])], d = two(k => sorted(k.ended.map(r => r.us))), has = two(k => k.ended.length > 0), of = <T>(f: (i: 0 | 1) => T): Two<T | null> => [has[0] ? f(0) : null, has[1] ? f(1) : null], per = (k: Kind, f: (r: Ended) => number) => k.ended.length ? mean(k.ended.map(f)) : undefined;
    const causes = CAUSES.map(cause => { const [was, now] = two(k => per(k, r => r.totals[cause] ?? 0) ?? null); return { cause, was, now }; }).filter(c => c.was || c.now).sort((x, y) => moves(y) - moves(x));
    const bins = (l: number[]) => { const m = new Map<number, number>(); for (const us of l) { const k = Math.floor(Math.log10(Math.max(1, us)) * STEPS); m.set(k, (m.get(k) ?? 0) + 1); } return [...m]; };
    const mid = d.map(l => at(l, 0.5)) as Two, timed = has[0] && has[1], load = k[0].load || k[1].load ? loads(k[0].load, k[1].load) : undefined;
    // The calls of all events added up, so that one more call in a thousand events is seen.
    const calls = Object.keys(CALLS).flatMap(c => { const [x, y] = two(k => sum(k.ended.map(r => r.calls[c] ?? 0))), [m, n] = two(k => k.ended.length); return x || y ? [pairOf(CALLS[c], m ? x / m : undefined, n ? y / n : undefined, few, timed && x * n !== y * m)] : []; }).sort((x, y) => +y.other - +x.other);
    const x: Change = { name, ran: two(k => k.ended.length + k.failed + k.open), ok: two(k => k.ended.length), failed: two(k => k.failed), open: two(k => k.open), inner: two(k => k.inner), p50: of(i => mid[i]), p95: of(i => at(d[i], 0.95)), mean: of(i => mean(d[i])), by: timed ? by(mid) : undefined, machine: timed && pace ? [mid[0] * pace[0], mid[0] * pace[1]] : undefined,
      bins: [bins(d[0]), bins(d[1])], causes, calls, load, differs: [] };
    const load1 = (load ?? []).filter(p => p.other), counts = countsOf(x).filter(p => p.was !== p.now && p.what !== 'ended well' && !(p.what === 'ran' && load1.some(q => q.what === 'came' && q.was === p.was && q.now === p.now)));
    x.differs = [...[...counts, ...load1].map(sayPair), ...calls.filter(p => p.other).map(p => `${sayPair(p)} for each`), ...mix(...k)]; return x;
  });
  // First the kinds that fail or hang in another part of the events, then by the time that moved.
  const moved = (x: Change) => Math.abs((x.mean[1] ?? 0) - (x.mean[0] ?? 0)) * Math.min(...x.ok), whole = (x: Change) => Math.max(...x.mean.map((m, i) => (m ?? 0) * x.ok[i]));
  changes.sort((x, y) => +broke(y) - +broke(x) || moved(y) - moved(x) || whole(y) - whole(x));

  const largest = (s: Side, key: string) => { const f = s.found.filter(f => f.key === key).sort((x, y) => y.us - x.us)[0]; return f && { id: f.id, title: f.title }; };
  const lost = [...new Set([...A.found, ...B.found].map(f => f.key))].map((key): Lost & { all: number } => {
    const who = OWN.exec(key)?.[1], of = both(s => who === undefined ? undefined : s.kinds.get(who)?.ended ?? []), count = both(s => s.ended).map((n, i) => of[i]?.length ?? n) as Two, all = both(s => s.shared[key] ?? 0).map((us, i) => of[i] ? sum(of[i].map(r => r.own[key] ?? 0)) : us) as Two, cost = all.map((us, i) => count[i] ? us / count[i] : null) as Lost['cost'];
    return { key, name: nameOf(key), cause: CAUSE[key.split('|')[0]], cost, count, by: cost[0] === null || cost[1] === null ? undefined : by(cost as Two), found: [largest(A, key), largest(B, key)], all: Math.max(...all) };
  }).sort((x, y) => y.all - x.all).map(({ all, ...x }) => x);

  const text = (s: string) => s.replace(/\s*\n\s*/g, ' '), differs: Comparison['differs'] = [], put = (what: string, x: string, y: string) => { if (x !== y) differs.push({ what, text: `${text(x)}  →  ${text(y)}` }); };
  put('Command', A.command, B.command); const set = settings(A, B); if (set) differs.push({ what: 'Settings', text: set }); put('Machine', A.machine, B.machine);
  const outside = changes.filter(x => x.load), load = outside.length > 1 ? loads(A.load, B.load).filter(p => p.other) : []; if (load.length) differs.push({ what: 'Load', text: load.map(sayPair).join(', ') });
  for (const x of changes) if (x.differs.length) differs.push({ what: x.name, text: x.differs.join(', ') });

  const [x] = changes, lines = (x: Change) => { const l = [medians(x), x.failed[0] !== x.failed[1] || x.open[0] !== x.open[1] || !x.by ? ends(x) : undefined]; return (broke(x) ? l.reverse() : l).filter(s => s !== undefined); };
  const inner = changes.filter(x => !x.load && x.ran[0] && x.ran[1] && far(x.ran[0] / (A.load?.came ?? 1), x.ran[1] / (B.load?.came ?? 1))).map(x => `${x.name} ran ${num(x.ran[1])} times inside other events, before ${num(x.ran[0])}`);
  const more = x ? [...lines(x).slice(1), ...changes.slice(1).flatMap(y => lines(y).filter(s => s !== medians(y))), ...inner] : [], most = 4;
  const old = both(s => !s.noted.length || s.noted.some(p => !p.settings)), noted = old[0] || old[1] ? ` The ${old[0] && old[1] ? 'two recordings are' : old[0] ? 'first recording is' : 'second recording is'} from before perfly noted settings such as NODE_OPTIONS, so a difference there is not shown.` : '', hidden = !old[0] && !old[1] && (A.noted.some(p => Object.keys(p.marks ?? {}).length) || B.noted.some(p => Object.keys(p.marks ?? {}).length)) ? ' "(not stored)" is a value that can be a path or a secret.' : '';
  const limits = `${NOT_WHY}: it does not compare the code, the data, the order of the events, most environment variables, or what other services did.${noted}${hidden}${A.joined ? ' One recording does not tell the work of perfly itself, so in both it is in the own code.' : ''}${A.python || B.python ? ' In Python, only calls that took 0.1 ms or more are counted.' : ''}`;
  const machine = !pace ? 'not measured, so nothing here says how much of a change it can make.' : `${work.length > 1 ? 'two fixed pieces of CPU work' : 'a fixed piece of CPU work'} took ${pace.map(r => r.toFixed(2)).join(' to ')} times as long in the second recording (measured ${num(A.pace[0].length)} and ${num(B.pace[0].length)} times). "Machine alone" is the median before, times that. It is an estimate: the disk, the network and a busy machine can change a time more.`;
  return { titles: both(s => s.title), title: x ? lines(x)[0] ?? x.name : 'Nothing ran in either recording', first: x?.name, more: more.length > most ? [...more.slice(0, most - 1), `${more.length - most + 1} more like these, below`] : more, limits, machine, pace, differs, changes, lost };
}

/** One side of a time: a dash when nothing ended well there. */
export const timeOf = (x: Change, of: 'p50' | 'p95' | 'mean', i: 0 | 1) => { const v = x[of][i]; return v === null ? '–' : ms(v); };
/** A part of the mean. */
export const partOf = (v: number | null) => v === null ? '–' : ms(v);
export const costOf = (x: Lost, i: 0 | 1) => x.cost[i] === null ? '–' : ms(x.cost[i]);
/** The parts of the mean that moved by 3% of it or more. */
export const movedOf = (x: Change) => x.causes.filter(k => moves(k) >= Math.max(...x.mean.map(m => m ?? 0)) * 0.03);
export const signed = (us: number) => `${us > 0 ? '+' : us < 0 ? '−' : ''}${ms(Math.abs(us))}`;

export function compareText(c: Comparison): string {
  const out = [c.titles.join('  →  '), '', `${c.title}.`, ...c.more.map(m => `${m}.`), '', c.limits, '', `Machine: ${c.machine}`, ''], two = (x: Change, of: 'p50' | 'p95' | 'mean') => `${timeOf(x, of, 0)} → ${timeOf(x, of, 1)}`, most = 12, shown = c.changes.slice(0, most), cut = new Set(c.changes.slice(most).map(x => x.name)), differs = c.differs.filter(d => !cut.has(d.what));
  out.push(c.differs.length ? 'Not the same in the two recordings, beside the times' : `Not the same in the two recordings, beside the times: ${NOTHING}`, ...differs.map(d => `  ${d.what}: ${d.text}`), ...(differs.length < c.differs.length ? [`  ${c.differs.length - differs.length} more kinds, in the page and in --json`] : []), '');
  for (const x of shown) {
    const moved = x.by ? movedOf(x).slice(0, 4) : [];
    out.push(x.name, `    median ${two(x, 'p50')}${x.by ? `, ${x.by}` : ''}    95% under ${two(x, 'p95')}${x.machine ? `    machine alone ${x.machine.map(ms).join(' to ')}` : ''}`, `    ${countsOf(x).map(sayPair).join(', ')}`);
    if (moved.length) out.push(`    mean ${two(x, 'mean')}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${signed(k.now! - k.was!)}`).join(', ')}`);
    if (x.calls.length) out.push(`    calls seen for each: ${x.calls.map(sayPair).join(', ')}`);
    out.push(`    load: ${x.load ? x.load.map(sayPair).join(', ') : 'begun inside other events'}`);
  }
  if (cut.size) out.push(`${cut.size} more kinds`);
  if (c.lost.length) out.push('', 'What costs time, for each event of its kind, or for each from outside when kinds share it, before → after', ...c.lost.slice(0, most).map(x => `  ${costOf(x, 0).padStart(9)} → ${costOf(x, 1).padEnd(9)}  ${x.name}${x.by ? `: ${x.by}` : ''}`), ...(c.lost.length > most ? [`  ${c.lost.length - most} more`] : []));
  return out.join('\n');
}
