/** Two recordings of one program, side by side: what was measured, what the machine can have moved, how many calls each event made, and what else was not the same.
 *
 *  It never says why a time changed, for two recordings cannot show that. Every number here is read from the recordings. The one estimate is `machine`, and it says so.
 *  The terminal, `--json`, the page and the picture print the words and numbers of one `Comparison`. None of them has a rule of its own. */
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Cause, type Finding, type Seg } from './engine/index.ts';

type Two<T = number> = [before: T, after: T];
/** One measure on both sides, ready to print. */
export type Pair = { what: string; was: string; now: string };
export type Change = {
  name: string;
  /** Events that ended without a failure. The times and the calls are of these. `open`: had not ended when the recording stopped. */
  count: Two; failed: Two; open: Two;
  p50: Two; p95: Two; mean: Two;
  /** How the median changed, such as "43% less". Absent when one side has no time. */
  by?: string;
  /** An estimate: where the median before would be if this kind had felt the machine as the fixed work did. */
  machine?: Two;
  /** How the times lie: `[step, number of events]` for each step of a log scale with `STEPS` steps for each factor of 10. */
  bins: Two<[number, number][]>;
  /** Mean time of an event by where it went, largest change first. They add up to `mean`. */
  causes: { cause: Cause; was: number; now: number }[];
  /** Calls that the recorder saw one event make to the system and to other services, on average. Those that differ come first. */
  calls: Pair[];
  /** How the events came. Absent when they all began inside other events. */
  load?: (Pair & { other: boolean })[];
  /** What was not the same for this kind beside the times. */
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

/** Calls that the recorder saw, by root. A file operation is one step on the disk, so one `readFile` is several. Sockets that no library names are not counted, for one call can wait for them any number of times. */
const CALLS: Record<string, string> = { fs: 'file operations', net: 'network calls', db: 'database calls', child: 'child processes', threadpool: 'thread pool jobs', dns: 'DNS lookups' };
const RAW = /^[A-Z0-9_]+$|^(accept|connect|socket|TLS)\b/;
function callsOf({ rec }: Analysis): Map<number, Counts> {
  const out = new Map<number, Counts>(), add = (root: number, kind: string) => { if (root >= 0 && kind in CALLS) count(out.get(root) ?? out.set(root, {}).get(root)!, kind); };
  // Crypto and compression that block have a node too, but nothing ever runs after it, for they use no other thread.
  const ran = new Set(rec.runs.map(r => r.node));
  rec.nodes.forEach((n, i) => { if (n.io && (n.io.kind === 'threadpool' ? ran.has(i) : ['net', 'db', 'child'].includes(n.io.kind) ? !RAW.test(n.type) : n.type !== 'FILEHANDLE' && n.type !== 'STATWATCHER')) add(n.root, n.io.kind); });
  // Node names an async file call as a span and shows its steps as nodes. One that blocks has only the span.
  for (const { root, name, attrs } of rec.spans) { if (attrs.io ? attrs.io !== 'fs' || /^\w+Sync /.test(name) : attrs.kind && !RAW.test(name)) add(root, `${attrs.io ?? attrs.kind}`); }
  return out;
}

/** Keys of time that belongs to one kind. */
const OWN = /^(?:own|wait|unknown|process)\|(.*)$/s;
type Counts = Record<string, number>;
const count = (c: Counts, k: string) => { c[k] = (c[k] ?? 0) + 1; };
/** How events from outside came. `every`: mean time from one to the next. `idle`: how long nothing was at work before one came, as the median and the 90% value; 0 when something was. `together`: how many were at work when one came, with itself. */
type Load = { came: number; every?: number; idle?: Two; together: number; most: number };
type Ended = { us: number; totals: Partial<Record<Cause, number>>; calls: Counts; /** Its time that only its kind can have, by thing. */ own: Counts };
type Kind = { ended: Ended[]; failed: number; open: number; load?: Load; /** What events from outside asked for. */ asks: Counts; /** Of all that ended and have one. */ status: Counts };
/** All that is read from one recording. */
export type Side = { title: string; command: string; machine: string; /** The runtime and its settings for each process. Absent in a recording from before they were noted. */ settings?: { of: string; set: string }[]; python: boolean;
  /** For each of the two fixed pieces of work: how long it took each time, sorted. */ pace: number[][]; load?: Load; /** Events from outside that ended, failed or not, and the time that all events lost to what kinds share. */ ended: number; shared: Counts; kinds: Map<string, Kind>; found: { key: string; id: string; title: string; us: number }[] };

export function side(a: Analysis): Side {
  const { roots, meta, threads } = a.rec, kinds: Side['kinds'] = new Map(), shared: Counts = {}, calls = callsOf(a);
  const of = (name: string) => kinds.get(name) ?? kinds.set(name, { ended: [], failed: 0, open: 0, asks: {}, status: {} }).get(name)!;
  roots.forEach((r, i) => {
    const k = of(r.name); if (r.parent < 0) count(k.asks, `${r.attrs.url ?? r.attrs.path ?? ''}`);
    if (r.t1 < 0) { k.open++; return; }
    if (r.attrs.status !== undefined) count(k.status, `${r.attrs.status}`);
    // What a failed event waited for is its loss too, and the event that it waited behind can be of any kind.
    const L = a.ledger(i), own: Counts = {}; for (const s of L.segs) { const key = thing(a, r.name, s), to = OWN.test(key) ? own : shared; to[key] = (to[key] ?? 0) + s.t1 - s.t0; }
    if (r.failed) { k.failed++; return; }
    k.ended.push({ us: r.t1 - r.t0, totals: L.totals, calls: calls.get(i) ?? {}, own });
  });
  const outer = roots.filter(r => r.parent < 0).sort((x, y) => x.t0 - y.t0), ends = sorted(outer.flatMap(r => r.t1 < 0 ? [] : [r.t1])); let over = 0;
  const came = outer.map((r, i) => { while (over < ends.length && ends[over] <= r.t0) over++; const others = Math.max(0, i - over); return { name: r.name, t: r.t0, together: others + 1, idle: i ? others ? 0 : Math.max(0, r.t0 - ends[over - 1]) : undefined }; });
  const load = (l: typeof came): Load | undefined => { if (!l.length) return; const idle = sorted(l.flatMap(x => x.idle ?? [])); return { came: l.length, every: l.length > 1 ? (l.at(-1)!.t - l[0].t) / (l.length - 1) : undefined, idle: idle.length ? [at(idle, 0.5), at(idle, 0.9)] : undefined, together: mean(l.map(x => x.together)), most: l.reduce((m, x) => Math.max(m, x.together), 0) }; };
  for (const [name, k] of kinds) k.load = load(came.filter(x => x.name === name));
  const pace = meta.pace ?? [];
  return { title: meta.title, command: meta.command, machine: meta.machine, settings: meta.settings, python: threads.some(t => t.runtime === 'python'), pace: [sorted(pace.map(p => p[1])), sorted(pace.flatMap(p => p[2] ?? []))], load: load(came), ended: ends.length, shared, kinds,
    found: a.findings().flatMap(f => { const key = f.minor ? undefined : about(a, f); return key === undefined ? [] : [{ key, id: f.id, title: f.title, us: sum(f.cost.map(c => c.us)) }]; }) };
}

/* ---------- the words ---------- */
const num = (n: number) => n.toLocaleString('en-US'), few = (x: number) => `${x >= 1 ? +x.toFixed(1) : +x.toPrecision(2)}`;
/** Such as "82% less" or "3.2 times the time". */
function by([was, now]: Two): string {
  if (ms(was) === ms(now)) return 'the same'; if (!was) return 'none before'; if (!now) return 'none after'; if (now >= 2 * was) return `${(now / was).toFixed(1)} times the time`;
  const part = Math.abs(1 - now / was) * 100; return `${part < 1 || part > 99 ? Math.min(99.9, Math.max(0.1, part)).toFixed(1) : Math.round(part)}% ${now < was ? 'less' : 'more'}`;
}
const pair = (what: string, x: string | undefined, y: string | undefined): Pair => ({ what, was: x ?? '–', now: y ?? '–' });
export const sayPair = (p: Pair) => `${p.what} ${p.was} → ${p.now}`;
/** The numbers of the load, and which of them are not the same. A difference that rounds away is none. */
function loads(a?: Load, b?: Load): (Pair & { other: boolean })[] {
  const both = a && b, big = Math.max(a?.every ?? 0, b?.every ?? 0), time = (x?: number) => x === undefined ? undefined : ms(x);
  const one = (what: string, x: number | undefined, y: number | undefined, text: (x?: number) => string | undefined, of?: number) => { const p = pair(what, text(x), text(y)); return { ...p, other: !!both && x !== undefined && y !== undefined && p.was !== p.now && far(x, y, of) }; };
  const n: Two = [a?.came ?? 0, b?.came ?? 0], number = (f: (x: number) => string) => (x?: number) => x === undefined ? undefined : f(x);
  return [{ ...pair('came', num(n[0]), num(n[1])), other: n[0] !== n[1] }, one('one every', a?.every, b?.every, time), one('idle before', a?.idle?.[0], b?.idle?.[0], time, big), one('idle before, 90%', a?.idle?.[1], b?.idle?.[1], time, big),
    one('at once', a?.together, b?.together, number(few)), one('at once, most', a?.most, b?.most, number(num))].filter(p => p.was !== '–' || p.now !== '–');
}
/** What is not the same in the answers and in what was asked for. */
function mix(a: Kind, b: Kind): string[] {
  const all = (c: Counts) => sum(Object.values(c)), keys = (x: Counts, y: Counts) => [...new Set([...Object.keys(x), ...Object.keys(y)])], out: string[] = [], [m, n] = [all(a.status), all(b.status)], [p, q] = [all(a.asks), all(b.asks)];
  if (m && n) for (const k of keys(a.status, b.status)) { const x = a.status[k] ?? 0, y = b.status[k] ?? 0; if (x * n !== y * m) out.push(`status ${k} ${num(x)} → ${num(y)}`); }
  if (p && q) { const l = keys(a.asks, b.asks).map(k => ({ k, d: (b.asks[k] ?? 0) / q - (a.asks[k] ?? 0) / p })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)), part = sum(l.map(x => Math.abs(x.d))) / 2, k = l[0].k; if (part > FAR) out.push(`other addresses for ${Math.round(part * 100)}%, such as ${k.length > 80 ? `${k.slice(0, 80)}…` : k || 'none'} (${num(a.asks[k] ?? 0)} → ${num(b.asks[k] ?? 0)})`); }
  return out;
}
/** The settings of the two, when they are not the same. */
function settings(a: Side, b: Side): string | undefined {
  if (!a.settings || !b.settings) return; const sets = (l: { set: string }[]) => [...new Set(l.map(x => x.set))].sort().join(' and '), x = sets(a.settings), y = sets(b.settings); if (x !== y) return `${x}  →  ${y}`;
  // The same settings, but on other programs.
  const own = (l: { of: string; set: string }[], of: string) => sets(l.filter(x => x.of === of)), moved = [...new Set(a.settings.map(x => x.of))].filter(of => { const [x, y] = [own(a.settings!, of), own(b.settings!, of)]; return y && x !== y; });
  return moved.length ? moved.map(of => `${of}: ${own(a.settings!, of)}  →  ${own(b.settings!, of)}`).join('; ') : undefined;
}
const came = (x: Change): Two => [x.count[0] + x.failed[0] + x.open[0], x.count[1] + x.failed[1] + x.open[1]];
/** How many failed or did not end, or on which side the kind is. */
function ends(x: Change): string | undefined {
  const [m, n] = came(x); if (!m || !n) return `${x.name}: only in the ${m ? 'first' : 'second'} recording`;
  const say = (v: Two, what: string) => v[0] || v[1] ? [`${num(v[1])} of ${num(n)} ${what}, before ${num(v[0])} of ${num(m)}`] : [], all = [...say(x.failed, 'failed'), ...say(x.open, 'did not end')]; return all.length ? `${x.name}: ${all.join('; ')}` : undefined;
}
const medians = (x: Change) => { const [a, b] = x.p50.map(ms), one = Math.max(...x.count) === 1; return !x.by ? undefined : `${x.name}: ${x.by === 'the same' ? `${one ? 'it took' : 'the median is'} ${a} in both` : `${one ? `it took ${a}, then ${b}` : `the median went from ${a} to ${b}`}, ${x.by}`}`; };
/** Another part of the events failed or did not end. */
const broke = (x: Change) => { const [m, n] = came(x); return !!m && !!n && [x.failed, x.open].some(v => Math.abs(v[0] / m - v[1] / n) > FAR); };
/** Such as "0 → 40 failed", or nothing when all ended well. */
export const failedNote = (x: Change) => ([['failed', x.failed], ['did not end', x.open]] as const).flatMap(([t, v]) => v[0] || v[1] ? [`${v.map(num).join(' → ')} ${t}`] : []).join(', ');

export const compare = (before: Analysis, after: Analysis): Comparison => compareSides(side(before), side(after));
export function compareSides(A: Side, B: Side): Comparison {
  const both = <T>(f: (s: Side) => T): Two<T> => [f(A), f(B)], none: Kind = { ended: [], failed: 0, open: 0, asks: {}, status: {} };
  // The fixed work, at five places of its spread. It always holds 1: the machine can also have been the same.
  const work = [0, 1].filter(k => A.pace[k].length && B.pace[k].length), ratios = work.flatMap(k => [0.1, 0.25, 0.5, 0.75, 0.9].map(p => at(B.pace[k], p) / at(A.pace[k], p))), pace: Two | undefined = work.length ? [Math.min(1, ...ratios), Math.max(1, ...ratios)] : undefined;

  const changes = [...new Set([...A.kinds.keys(), ...B.kinds.keys()])].map((name): Change => {
    const k = both(s => s.kinds.get(name) ?? none), two = <T>(f: (k: Kind) => T): Two<T> => [f(k[0]), f(k[1])], d = two(k => sorted(k.ended.map(r => r.us))), per = (k: Kind, f: (r: Ended) => number) => k.ended.length ? mean(k.ended.map(f)) : undefined;
    const causes = CAUSES.map(cause => { const [was = 0, now = 0] = two(k => per(k, r => r.totals[cause] ?? 0)); return { cause, was, now }; }).filter(c => c.was || c.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
    const bins = (l: number[]) => { const m = new Map<number, number>(); for (const us of l) { const k = Math.floor(Math.log10(Math.max(1, us)) * STEPS); m.set(k, (m.get(k) ?? 0) + 1); } return [...m]; };
    const p50 = d.map(l => at(l, 0.5)) as Two, timed = d[0].length > 0 && d[1].length > 0, load = k[0].load || k[1].load ? loads(k[0].load, k[1].load) : undefined;
    const calls = Object.keys(CALLS).flatMap(c => { const v = two(k => per(k, r => r.calls[c] ?? 0)); return v[0] || v[1] ? [pair(CALLS[c], ...v.map(x => x === undefined ? x : few(x)) as Two<string | undefined>)] : []; }).sort((x, y) => +(y.was !== y.now) - +(x.was !== x.now));
    return { name, count: two(k => k.ended.length), failed: two(k => k.failed), open: two(k => k.open), p50, p95: d.map(l => at(l, 0.95)) as Two, mean: two(k => per(k, r => r.us) ?? 0), by: timed ? by(p50) : undefined, machine: timed && pace ? [p50[0] * pace[0], p50[0] * pace[1]] : undefined,
      bins: [bins(d[0]), bins(d[1])], causes, calls, load, differs: [...(load ?? []).filter(p => p.other).map(sayPair), ...mix(...k)] };
  });
  // First the kinds that fail or hang in another part of the events, then by the time that moved.
  const moved = (x: Change) => Math.abs(x.mean[1] - x.mean[0]) * Math.min(...x.count), whole = (x: Change) => Math.max(x.mean[0] * x.count[0], x.mean[1] * x.count[1]);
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
  const inner = changes.filter(x => !x.load && x.by && far(x.count[0] / (A.load?.came ?? 1), x.count[1] / (B.load?.came ?? 1))).map(x => `${x.name} ran ${num(x.count[1])} times inside other events, before ${num(x.count[0])}`);
  const more = x ? [...lines(x).slice(1), ...changes.slice(1).flatMap(y => lines(y).filter(s => s !== medians(y))), ...inner] : [], most = 4;
  const old = both(s => !s.settings), noted = old[0] || old[1] ? ` The ${old[0] && old[1] ? 'two recordings are' : old[0] ? 'first recording is' : 'second recording is'} from before perfly noted settings such as NODE_OPTIONS, so a difference there is not shown.` : '';
  const limits = `${NOT_WHY}: it does not compare the code, the data, the order of the events, most environment variables, or what other services did.${noted}${A.python || B.python ? ' In Python, only calls that took 0.1 ms or more are counted.' : ''}`;
  const machine = !pace ? 'not measured, so nothing here says how much of a change it can make.' : `${work.length > 1 ? 'two fixed pieces of CPU work' : 'a fixed piece of CPU work'} took ${pace.map(r => r.toFixed(2)).join(' to ')} times as long in the second recording (measured ${num(A.pace[0].length)} and ${num(B.pace[0].length)} times). "Machine alone" is the median before, times that. It is an estimate: the disk, the network and a busy machine can change a time more.`;
  return { titles: both(s => s.title), title: x ? lines(x)[0] ?? x.name : 'Nothing ran in either recording', first: x?.name, more: more.length > most ? [...more.slice(0, most - 1), `${more.length - most + 1} more like these, below`] : more, limits, machine, pace, differs, changes, lost };
}

/** One side of a time: a dash when nothing ended well there. */
export const timeOf = (x: Change, of: 'p50' | 'p95' | 'mean', i: 0 | 1) => x.count[i] ? ms(x[of][i]) : '–';
export const costOf = (x: Lost, i: 0 | 1) => x.cost[i] === null ? '–' : ms(x.cost[i]);
/** The parts of the mean that moved by 3% of it or more. */
export const movedOf = (x: Change) => x.causes.filter(k => Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03);
export const signed = (us: number) => `${us > 0 ? '+' : us < 0 ? '−' : ''}${ms(Math.abs(us))}`;

export function compareText(c: Comparison): string {
  const out = [c.titles.join('  →  '), '', `${c.title}.`, ...c.more.map(m => `${m}.`), '', c.limits, '', `Machine: ${c.machine}`, ''], two = (x: Change, of: 'p50' | 'p95' | 'mean') => `${timeOf(x, of, 0)} → ${timeOf(x, of, 1)}`, most = 12, shown = c.changes.slice(0, most), cut = new Set(c.changes.slice(most).map(x => x.name)), differs = c.differs.filter(d => !cut.has(d.what));
  out.push(c.differs.length ? 'Not the same in the two recordings, beside the times' : 'Not the same in the two recordings, beside the times: nothing that perfly compares', ...differs.map(d => `  ${d.what}: ${d.text}`), ...(differs.length < c.differs.length ? [`  ${c.differs.length - differs.length} more kinds`] : []), '');
  for (const x of shown) {
    const failed = failedNote(x), moved = x.count[0] && x.count[1] ? movedOf(x).slice(0, 4) : [];
    out.push(x.name, `    median ${two(x, 'p50')}${x.by ? `, ${x.by}` : ''}    95% under ${two(x, 'p95')}${x.machine ? `    machine alone ${x.machine.map(ms).join(' to ')}` : ''}`, `    count ${x.count.map(num).join(' → ')}${failed && ` (${failed})`}`);
    if (moved.length) out.push(`    mean ${two(x, 'mean')}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${signed(k.now - k.was)}`).join(', ')}`);
    if (x.calls.length) out.push(`    calls seen for each: ${x.calls.map(sayPair).join(', ')}`);
    out.push(`    load: ${x.load ? x.load.map(sayPair).join(', ') : 'begun inside other events'}`);
  }
  if (cut.size) out.push(`${cut.size} more kinds`);
  if (c.lost.length) out.push('', 'What costs time, for each event of its kind, or for each from outside when kinds share it, before → after', ...c.lost.slice(0, most).map(x => `  ${costOf(x, 0).padStart(9)} → ${costOf(x, 1).padEnd(9)}  ${x.name}${x.by ? `: ${x.by}` : ''}`), ...(c.lost.length > most ? [`  ${c.lost.length - most} more`] : []));
  return out.join('\n');
}
