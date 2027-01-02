/** Recordings of one program before and after, side by side: what was measured, how many calls each event made, what else was not the same, and if a time changed by more than a repeat of the same code can.
 *
 *  It never says why a time changed, for recordings cannot show that. Every number here is read from the recordings. Counts come first, for they are exact where a time is not.
 *  A change of a time is stated only by the rule of `judge`, which needs recordings that repeat. All other times are shown with "needs more recordings" or "too close to tell".
 *  The terminal, `--json`, the page and the picture print the words and numbers of one `Comparison`. None of them has a rule of its own. */
import { CAUSE_TEXT, CAUSES, ledger, ms, type Analysis, type Cause, type Finding, type Seg } from './engine/index.ts';
import type { Ledger } from './engine/ledger.ts';
import { cpuTable } from './engine/cpu.ts';
import { coresUse } from './cores.ts';
import { disk } from './disk.ts';
import { memory, size } from './memory.ts';
import type { Meta } from './recording.ts';

type Two<T = number> = [before: T, after: T];
/** One measure on both sides, ready to print. */
export type Pair = { what: string; /** Null where it was not measured. */ was: string | null; now: string | null };
/** `other`: named as not the same. */
type Marked = Pair & { other: boolean; /** For calls: no recording of one side has the count of a recording of the other. */ apart?: boolean };
export type Change = {
  name: string;
  /** All events of the kind. `ok`: ended without a failure; the times and the calls are of these. `open`: had not ended when the recording stopped. `ran` is `ok`, `failed` and `open` added up. */
  ran: Two; ok: Two; failed: Two; open: Two;
  /** Of these, how many began inside other events. */
  inner: Two;
  /** Null on a side where no event ended without a failure, for nothing was measured there. */
  p50: Two<number | null>; p95: Two<number | null>; mean: Two<number | null>;
  /** `yes`: the time changed by more than a repeat of the same code can, by the rule of `judge`. `more`: more recordings can tell. `close`: the recordings of the two sides are not apart. Absent when one side has no time. */
  told?: Told;
  /** For `yes`, how the median changed, such as "43% less". Else "needs more recordings" or "too close to tell". Absent when one side has no time. */
  by?: string;
  /** Why `told` is what it is, in one sentence without its period. */
  note?: string;
  /** The median of each recording, when a side has more than one. */
  each?: Two<number[]>;
  /** Commands that ended with the same exit code that is not 0 in all recordings count as ended, and this says so. */
  exit?: string;
  /** Where the median before would be if this kind had felt the machine as the fixed work did, at its slowest against its fastest and the reverse, and a quarter more. The rule does not use it. */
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
  told?: Told; by?: string;
  /** The largest finding about it on each side. */
  found: Two<{ id: string; title: string } | undefined>;
};
/** What the whole program used, all processes together: the median of the recordings of a side, and null where no recording has it. */
export type Used = Pair & { key: 'time' | 'cpu' | 'cores' | 'work' | 'pace' | 'ram' | 'disk' | 'copies' | 'left' | 'files'; v: Two<number | null>; /** Only for a time: if it is told. */ by?: string; /** Each recording, when a side has more than one. */ each?: Two<string[]>; /** What the number leaves out or counts too. */ note: string };
export type Told = 'yes' | 'more' | 'close';
export type Comparison = {
  titles: Two<string>;
  /** How many recordings each side has. */
  recordings: Two;
  /** What to record so that the times can be told. Absent when nothing is open. */
  ask?: string;
  /** What to say first, the kind that it is about, and what else stands out. */
  title: string; first?: string; more: string[];
  /** What the comparison cannot tell. */
  limits: string;
  /** How fast the machine was, in words, and the least and the most that the fixed work took after against before, a quarter added. */
  machine: string; pace?: Two;
  differs: { what: string; text: string }[];
  used: Used[]; changes: Change[]; lost: Lost[];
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
  rec.roots.forEach((r, i) => { if (r.sent) add(i, 'net', r.sent); });
  rec.nodes.forEach((n, i) => { if (n.io && !(n.io.kind === 'net' && rec.roots[n.root]?.sent !== undefined) && (n.io.kind === 'threadpool' ? ran.has(i) : ['net', 'db', 'child'].includes(n.io.kind) ? !RAW.test(n.type) : n.type !== 'FILEHANDLE' && n.type !== 'STATWATCHER')) add(n.root, n.io.kind); });
  // Node names an async file call as a span and shows its steps as nodes. One that blocks has only the span, and one SQL statement sent `times` in a row is one span.
  for (const { root, name, attrs } of rec.spans) { if (attrs.io ? attrs.io !== 'fs' || /^\w+Sync /.test(name) : attrs.kind && !RAW.test(name)) add(root, `${attrs.io ?? attrs.kind}`, +attrs.times || 1); }
  return out;
}

/** Keys of time that belongs to one kind. */
const OWN = /^(?:own|wait|unknown|process|recorder)\|(.*)$/s;
type Counts = Record<string, number>;
const count = (c: Counts, k: string, n = 1) => { c[k] = (c[k] ?? 0) + n; };
/** How events from outside came. `every`: mean time from one to the next. `idle`: how long nothing was at work before one came, as the median and the 90% value; 0 when something was. `together`: how many were at work when one came, with itself. */
type Load = { came: number; every?: number; idle?: Two; /** All times of `idle`, sorted, so that some recordings can be one side. */ idles: number[]; together: number; most: number };
type Ended = { us: number; totals: Partial<Record<Cause, number>>; calls: Counts; /** Its time that only its kind can have, by thing. */ own: Counts };
type Kind = { ended: Ended[]; failed: number; open: number; inner: number; load?: Load; /** What events from outside asked for. */ asks: Counts; /** Of all that ended and have one, such as "status 200" or "exit code 1". */ status: Counts; /** Commands that ended with an exit code that is not 0. They are in `failed` too. */ exits: Ended[]; };
/** All that is read from one recording. */
export type Side = { title: string; command: string; machine: string; /** When it was recorded, for the order of the recordings. */ date?: string; noted: NonNullable<Meta['noted']>; python: boolean; /** Another recording tells the time of perfly itself and this one does not, or the other way round. */ joined: boolean;
  /** For each of the two fixed pieces of work: how long it took each time, sorted. */ pace: number[][]; load?: Load; /** Events from outside that ended, failed or not, and the time that all events lost to what kinds share. */ ended: number; shared: Counts; kinds: Map<string, Kind>; found: { key: string; id: string; title: string; us: number }[];
  /** The command, when it is all that came from outside, and ended. */ whole?: string; used: Partial<Record<Used['key'], number>> };

/** With the collections that perfly ran as code of the program: a ledger that is not divided has the rest of its work there. */
function inCode(L: Ledger): Ledger {
  const { recorder, ...totals } = L.totals; if (!recorder) return L;
  return { ...L, totals: { ...totals, run: (totals.run ?? 0) + recorder }, segs: L.segs.map(s => s.cause === 'recorder' ? { ...s, cause: 'run' } : s) };
}
/** `joined`: the other recording does not tell the time of the recorder itself, so here too it stays in the code of the program. */
export function side(a: Analysis, joined = false): Side {
  const { roots, meta, threads } = a.rec, kinds: Side['kinds'] = new Map(), shared: Counts = {}, calls = callsOf(a);
  const of = (name: string) => kinds.get(name) ?? kinds.set(name, { ended: [], failed: 0, open: 0, inner: 0, asks: {}, status: {}, exits: [] }).get(name)!;
  roots.forEach((r, i) => {
    const k = of(r.name); if (r.parent < 0) count(k.asks, `${r.attrs.url ?? r.attrs.path ?? ''}`); else k.inner++;
    if (r.t1 < 0) { k.open++; return; }
    if (r.attrs.status !== undefined) count(k.status, `status ${r.attrs.status}`); else if (r.kind === 'command' && r.failed) count(k.status, `exit code ${r.attrs.exit ?? 'not 0'}`);
    // What a failed event waited for is its loss too, and the event that it waited behind can be of any kind.
    const L = joined ? inCode(ledger(a.rec, i)) : a.ledger(i), own: Counts = {}; for (const s of L.segs) { const key = thing(a, r.name, s), to = OWN.test(key) ? own : shared; to[key] = (to[key] ?? 0) + s.t1 - s.t0; }
    const e: Ended = { us: r.t1 - r.t0, totals: L.totals, calls: calls.get(i) ?? {}, own };
    if (r.failed) { k.failed++; if (r.kind === 'command') k.exits.push(e); return; }
    k.ended.push(e);
  });
  const outer = roots.filter(r => r.parent < 0).sort((x, y) => x.t0 - y.t0), ends = sorted(outer.flatMap(r => r.t1 < 0 ? [] : [r.t1])); let over = 0;
  const came = outer.map((r, i) => { while (over < ends.length && ends[over] <= r.t0) over++; const others = Math.max(0, i - over); return { name: r.name, t: r.t0, together: others + 1, idle: i ? others ? 0 : Math.max(0, r.t0 - ends[over - 1]) : undefined }; });
  const load = (l: typeof came): Load | undefined => { if (!l.length) return; const idle = sorted(l.flatMap(x => x.idle ?? [])); return { came: l.length, every: l.length > 1 ? (l.at(-1)!.t - l[0].t) / (l.length - 1) : undefined, idle: idle.length ? [at(idle, 0.5), at(idle, 0.9)] : undefined, idles: idle, together: mean(l.map(x => x.together)), most: l.reduce((m, x) => Math.max(m, x.together), 0) }; };
  for (const [name, k] of kinds) k.load = load(came.filter(x => x.name === name));
  // A program can end before the first sample falls. That is no CPU time in the samples, and not a recording that cannot tell.
  const sampled = threads.some(t => t.runtime === 'node' || t.runtime === 'python') && !meta.gaps.some(g => /CPU samples is not recorded|The sampler stopped/.test(g));
  const pace = meta.pace ?? [], whole = outer.length === 1 && outer[0].kind === 'command' && outer[0].t1 >= 0 ? outer[0] : undefined, m = memory(a.rec), d = disk(a.rec), c = coresUse(a), cpu = c?.cpu ?? (cpuTable(a.rec).sampled || (sampled ? 0 : undefined));
  const used: Side['used'] = { ...(whole && { time: whole.t1 - whole.t0 }), ...(cpu !== undefined && { cpu }), ...(c && whole && { cores: c.mean }), ...(c?.instructions && { work: c.instructions, pace: c.instructions / c.cpu * 1e6 }), ...(m.hasRam && { ram: m.peakRam(0, meta.end).v }), ...(d && { disk: d.peak.v, copies: d.copiedAtPeak, left: d.left, files: d.files }) };
  return { title: meta.title, command: meta.command, machine: meta.machine, date: meta.date, noted: meta.noted ?? [], python: threads.some(t => t.runtime === 'python'), joined, pace: [sorted(pace.map(p => p[1])), sorted(pace.flatMap(p => p[2] ?? []))], load: load(came), ended: ends.length, shared, kinds, whole: whole?.name, used,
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
  if (m && n) for (const k of keys(a.status, b.status)) { const x = a.status[k] ?? 0, y = b.status[k] ?? 0; if (x * n !== y * m) out.push(`${k} ${num(x)} → ${num(y)}`); }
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
const medians = (x: Change) => { const [a, b] = x.p50.map(v => ms(v ?? 0)), one = Math.max(...x.ok) === 1; return !x.by ? undefined : `${x.name}: ${a === b ? `${one ? 'it took' : 'the median is'} ${a} in both` : `${one ? `it took ${a}, then ${b}` : `the median went from ${a} to ${b}`}${x.told === 'yes' ? `, ${x.by}` : ''}`}${x.told === 'yes' ? '' : ` (${x.by})`}`; };
/** The calls of a kind that are not the same, such as "4 file operations for each, then 2". With more recordings on a side, only those where no recording of one side has the count of one of the other. */
const counted = (x: Change) => x.calls.filter(p => p.other && p.apart).map(p => `${sayWas(p)} ${p.what} for each, then ${sayNow(p)}`);
/** Another part of the events failed or did not end. */
const broke = (x: Change) => { const [m, n] = x.ran; return !!m && !!n && [x.failed, x.open].some(v => Math.abs(v[0] / m - v[1] / n) > FAR); };
/** How many ran, and how they ended when not all ended well. */
export const countsOf = (x: Change): Pair[] => { const p = (what: string, v: Two) => pairOf(what, v[0], v[1], num, false), bad = [p('failed', x.failed), p('did not end', x.open)].filter((_, i) => [x.failed, x.open][i].some(n => n)), part = x.inner.some((n, i) => n && n < x.ran[i]); return [p('ran', x.ran), ...(bad.length ? [p('ended well', x.ok)] : []), ...bad, ...(part ? [p('began inside other events', x.inner)] : [])]; };
/** The same without `ran`, such as "ended well 40 → 0, failed 0 → 40". */
export const endsNote = (x: Change) => countsOf(x).slice(1).map(sayPair).join(', ');

/* ---------- the rule ---------- */
/** The fewest recordings of each side that tell a time by themselves, with no measure of the machine. */
export const ENOUGH = 3;
/** The measured band of the machine is made wider by this part. It is shown, and the rule does not use it. */
const MARGIN = 1.25;
/** The fixed work must have run this many times in a recording for its spread to be known: one second. */
const PACED = 10;
/** What the fixed work can have moved between two recordings: its slow times after against its fast times before, and the reverse, for each piece of work. It always holds 1. */
function band(a: Side, b: Side): Two | undefined {
  const r = [0, 1].filter(k => a.pace[k].length >= PACED && b.pace[k].length >= PACED).flatMap(k => [at(b.pace[k], 0.9) / at(a.pace[k], 0.1), at(b.pace[k], 0.1) / at(a.pace[k], 0.9)]);
  return r.length ? [Math.min(1, ...r) / MARGIN, Math.max(1, ...r) * MARGIN] : undefined;
}
/** Made in turn: the recordings of neither side lie in one block of time. Then a machine that changed for a while changed both sides. */
function inTurn(A: Side[], B: Side[]): boolean {
  const all = [...A.map(s => ({ t: Date.parse(s.date ?? ''), b: false })), ...B.map(s => ({ t: Date.parse(s.date ?? ''), b: true }))].sort((x, y) => x.t - y.t); if (all.some(x => Number.isNaN(x.t))) return false;
  // The recordings of one side that lie in one block of time can all have had another machine.
  const block = (b: boolean) => { const at = all.flatMap((x, i) => x.b === b ? [i] : []); return at.at(-1)! - at[0] === at.length - 1; };
  return !block(false) && !block(true);
}
type Judged = { told: Told; note: string };
/** If the values of one measure changed by more than a repeat of the same code can. `a` and `b`: one value for each recording, such as the median of a kind.
 *
 *  A change is stated in one case only: `ENOUGH` recordings on each side, all of one side under all of the other, the two sides farther apart than the recordings of one side are, and the sides recorded in turn.
 *  No measure of the machine can stand in for the repeats: the fixed work does not feel the disk, and the recorder does not see each call that blocks.
 *  All else is `more` when more recordings can tell, and `close` when they did not. */
export function judge(a: number[], b: number[], turn: boolean): Judged {
  const k = Math.min(a.length, b.length), [a0, a1, b0, b1] = [Math.min(...a), Math.max(...a), Math.min(...b), Math.max(...b)], less = b1 < a0, more = b0 > a1, n = (x: number) => `${x} recording${x === 1 ? '' : 's'}`;
  if (k < ENOUGH) return { told: 'more', note: `${a.length === b.length ? `${n(k)} of each side` : `${n(a.length)} before and ${n(b.length)} after`} cannot tell a change from a repeat of the same code${(less || more) || a.length + b.length === 2 ? '' : ', and the two sides overlap'}` };
  if (!less && !more) return { told: 'close', note: `the ${n(a.length)} before and the ${n(b.length)} after overlap` };
  // The nearest two recordings of the two sides, and the farthest two of one side.
  // A cost that is gone is 0 in each recording of its side, and then that side has no spread.
  const gap = less ? a0 / b1 : b0 / a1, spread = Math.max(a1 && a1 / a0, b1 && b1 / b0);
  if (!(gap > spread)) return { told: 'close', note: 'the two sides are no farther apart than the recordings of one side are' };
  if (!turn) return { told: 'more', note: 'the recordings of one side lie in one block of time, so a machine that changed for a while looks the same. Record the sides in turn' };
  return { told: 'yes', note: `all ${a.length * b.length} pairs of a recording before and one after agree, by ${apartBy(gap, less)} or more, and the sides were recorded in turn` };
}
const apartBy = (gap: number, less: boolean) => less ? `${Math.floor((1 - 1 / gap) * 100)}%` : gap >= 2 ? `${(Math.floor(gap * 10) / 10).toFixed(1)} times` : `${Math.floor((gap - 1) * 100)}%`;
const TOLD: Record<Exclude<Told, 'yes'>, string> = { more: 'needs more recordings', close: 'too close to tell' };

/** Commands that ended with the same known exit code that is not 0 in every recording that has them, on both sides, count as ended: a linter that finds errors ran to its end. Returns the sides with these, and what to say for each such kind. */
function sameEnd(A: Side[], B: Side[]): { sides: Side[]; said: Map<string, string> } {
  const said = new Map<string, string>(), all = [...A, ...B];
  for (const name of new Set(all.flatMap(s => [...s.kinds.keys()]))) {
    const l = all.flatMap(s => s.kinds.get(name) ?? []), codes = new Set(l.flatMap(k => Object.keys(k.status)));
    if (codes.size === 1 && /^exit code -?\d+$/.test([...codes][0]) && [A, B].every(x => x.some(s => s.kinds.has(name))) && l.every(k => !k.ended.length && !k.open && k.exits.length && k.exits.length === k.failed)) said.set(name, `ended with ${[...codes][0]} in ${l.length === 2 ? 'both recordings' : `all ${l.length} recordings`}, and counts as ended`);
  }
  return { said, sides: !said.size ? all : all.map(s => ({ ...s, kinds: new Map([...s.kinds].map(([name, k]) => [name, said.has(name) ? { ...k, ended: k.exits, failed: 0, exits: [] } : k])) })) };
}
/** The command has its arguments in its name. Where they are not the same on all sides it is still the one thing to compare, so it gets one name. */
export const COMMAND = 'The command';
function oneName(A: Side[], B: Side[]): [Side[], Side[]] {
  if (![...A, ...B].every(s => s.whole !== undefined) || new Set([...A, ...B].map(s => s.whole)).size === 1) return [A, B];
  const named = (s: Side): Side => {
    const key = (k: string) => k.endsWith(`|${s.whole}`) ? k.slice(0, -s.whole!.length) + COMMAND : k, keys = (c: Counts) => Object.fromEntries(Object.entries(c).map(([k, n]) => [key(k), n])), all = (l: Ended[]) => l.map(e => ({ ...e, own: keys(e.own) }));
    return { ...s, whole: COMMAND, shared: keys(s.shared), found: s.found.map(f => ({ ...f, key: key(f.key) })), kinds: new Map([...s.kinds].map(([name, k]) => [name === s.whole ? COMMAND : name, { ...k, ended: all(k.ended), exits: all(k.exits) }])) };
  };
  return [A.map(named), B.map(named)];
}
/** Some recordings of one side as one: all events together. */
function merge(l: Side[]): Side {
  if (l.length === 1) return l[0];
  const add = (cs: Counts[]) => { const out: Counts = {}; for (const c of cs) for (const k in c) count(out, k, c[k]); return out; }, kinds: Side['kinds'] = new Map();
  const loads = (ls: (Load | undefined)[]): Load | undefined => { const d = ls.filter(x => x !== undefined), came = sum(d.map(x => x.came)), gaps = came - d.length; if (!d.length) return;
    // A recording counts by its gaps: the time between two recordings is none.
    const idles = sorted(d.flatMap(x => x.idles)); return { came, every: gaps ? sum(d.map(x => (x.every ?? 0) * (x.came - 1))) / gaps : undefined, idle: idles.length ? [at(idles, 0.5), at(idles, 0.9)] : undefined, idles, together: came ? sum(d.map(x => x.together * x.came)) / came : 0, most: Math.max(...d.map(x => x.most)) }; };
  for (const name of new Set(l.flatMap(s => [...s.kinds.keys()]))) { const ks = l.flatMap(s => s.kinds.get(name) ?? []); kinds.set(name, { ended: ks.flatMap(k => k.ended), exits: ks.flatMap(k => k.exits), failed: sum(ks.map(k => k.failed)), open: sum(ks.map(k => k.open)), inner: sum(ks.map(k => k.inner)), load: loads(ks.map(k => k.load)), asks: add(ks.map(k => k.asks)), status: add(ks.map(k => k.status)) }); }
  const same = (f: (s: Side) => string) => [...new Set(l.map(f))].sort().join('; ');
  return { ...l[0], command: same(s => s.command), machine: same(s => s.machine), noted: l.flatMap(s => s.noted), python: l.some(s => s.python), pace: [0, 1].map(k => sorted(l.flatMap(s => s.pace[k]))), load: loads(l.map(s => s.load)), ended: sum(l.map(s => s.ended)), shared: add(l.map(s => s.shared)), kinds, found: l.flatMap(s => s.found) };
}

const USED: [Used['key'], string, (x: number) => string, string][] = [
  ['time', 'time', ms, 'from the start of the command to its end'],
  ['cpu', 'CPU', ms, 'all processes and threads added up, with the recorder. In an older recording it is from samples: 0 when it ended before the first one'],
  ['cores', 'cores busy on average', x => x.toFixed(1), 'the CPU time by the time that it took'],
  ['work', 'instructions', x => `${(x / 1e9).toFixed(1)} billion`, 'how much was computed, on any core, with the recorder'],
  ['pace', 'instructions for each second of CPU', x => `${(x / 1e9).toFixed(1)} billion`, 'less on a slow core, and when many cores work or wait for memory'],
  ['ram', 'RAM at its peak', size, 'all processes together, with what the recorder keeps'],
  ['disk', 'disk at its peak', size, 'what the files hold alone, so a clone that shares its blocks is 0 B'],
  ['copies', 'of that, copies of files', size, 'a copy-on-write copy takes none of it until a file changes'],
  ['left', 'disk at the end', size, 'what it made and did not delete'],
  ['files', 'files made', num, 'also those that it deleted again']];
/** us: a sample stands for about 1 ms, so less CPU time than this is a few samples, and two such times are not told apart. */
const FEW = 5000;
function usedOf(A: Side[], B: Side[], told: (f: (s: Side) => number | undefined, least: number) => string | undefined): Used[] {
  return USED.flatMap(([key, what, say, note]) => {
    const [x, y] = [A, B].map(l => l.flatMap(s => s.used[key] ?? [])), v = [x, y].map(l => l.length ? at(sorted(l), 0.5) : null) as Used['v']; if (![...x, ...y].some(n => n)) return [];
    const both = v[0] !== null && v[1] !== null; if (key === 'time' && !both) return [];
    return [{ key, what, v, was: v[0] === null ? null : say(v[0]), now: v[1] === null ? null : say(v[1]), note, by: both && (key === 'time' || key === 'cpu') ? told(s => s.used[key], key === 'cpu' ? FEW : 0) : undefined, each: A.length + B.length > 2 ? [x.map(say), y.map(say)] : undefined }];
  });
}
/** The measures for bars side by side: those of the peak, and not their parts. */
export const barsOf = (c: Comparison) => c.used.filter(u => ['time', 'cpu', 'ram', 'disk'].includes(u.key));

const list = <T>(x: T | T[]) => Array.isArray(x) ? x : [x];
/** One recording or more on each side. With more, the numbers are of all events of a side together, and the rule of `judge` gets one value for each recording. */
export const compare = (before: Analysis | Analysis[], after: Analysis | Analysis[]): Comparison => {
  const all = [...list(before), ...list(after)], joined = new Set(all.map(a => !a.rec.meta.apart)).size > 1, of = (x: Analysis | Analysis[]) => list(x).map(a => side(a, joined));
  return compareSides(of(before), of(after));
};
export function compareSides(before: Side | Side[], after: Side | Side[]): Comparison {
  const { sides, said } = sameEnd(...oneName(list(before), list(after))), As = sides.slice(0, list(before).length), Bs = sides.slice(As.length), A = merge(As), B = merge(Bs);
  const both = <T>(f: (s: Side) => T): Two<T> => [f(A), f(B)], none: Kind = { ended: [], failed: 0, open: 0, inner: 0, asks: {}, status: {}, exits: [] };
  // What the fixed work moved, at the widest of all pairs of one recording before and one after. Absent when a recording is too short to know.
  const bands = As.flatMap(a => Bs.map(b => band(a, b))), pace: Two | undefined = bands.every(x => x) ? [Math.min(...bands.map(x => x![0])), Math.max(...bands.map(x => x![1]))] : undefined;
  /** One value for each recording that has one. */
  const each = (f: (s: Side) => number | undefined): Two<number[]> => [As.flatMap(s => f(s) ?? []), Bs.flatMap(s => f(s) ?? [])];
  /** The rule for one measure. Only the recordings that have it count, also for the order in time. */
  const judged = (f: (s: Side) => number | undefined) => { const has = (l: Side[]) => l.filter(s => f(s) !== undefined); return judge(...each(f), inTurn(has(As), has(Bs))); };
  const say = (j: Judged | undefined, v: Two) => j && (j.told === 'yes' ? by(v) : TOLD[j.told]);

  const changes = [...new Set([...A.kinds.keys(), ...B.kinds.keys()])].map((name): Change => {
    const k = both(s => s.kinds.get(name) ?? none), two = <T>(f: (k: Kind) => T): Two<T> => [f(k[0]), f(k[1])], d = two(k => sorted(k.ended.map(r => r.us))), has = two(k => k.ended.length > 0), of = <T>(f: (i: 0 | 1) => T): Two<T | null> => [has[0] ? f(0) : null, has[1] ? f(1) : null], per = (k: Kind, f: (r: Ended) => number) => k.ended.length ? mean(k.ended.map(f)) : undefined;
    const causes = CAUSES.map(cause => { const [was, now] = two(k => per(k, r => r.totals[cause] ?? 0) ?? null); return { cause, was, now }; }).filter(c => c.was || c.now).sort((x, y) => moves(y) - moves(x));
    const bins = (l: number[]) => { const m = new Map<number, number>(); for (const us of l) { const k = Math.floor(Math.log10(Math.max(1, us)) * STEPS); m.set(k, (m.get(k) ?? 0) + 1); } return [...m]; };
    const mid = d.map(l => at(l, 0.5)) as Two, timed = has[0] && has[1], load = k[0].load || k[1].load ? loads(k[0].load, k[1].load) : undefined;
    // The calls of all events added up, so that one more call in a thousand events is seen. `apart`: no recording of one side has the count of a recording of the other.
    const calls = Object.keys(CALLS).flatMap(c => { const [x, y] = two(k => sum(k.ended.map(r => r.calls[c] ?? 0))), [m, n] = two(k => k.ended.length), [p, q] = each(s => { const e = s.kinds.get(name)?.ended; return e?.length ? sum(e.map(r => r.calls[c] ?? 0)) / e.length : undefined; });
      return x || y ? [{ ...pairOf(CALLS[c], m ? x / m : undefined, n ? y / n : undefined, few, timed && x * n !== y * m), apart: timed && (Math.max(...p) < Math.min(...q) || Math.max(...q) < Math.min(...p)) }] : []; }).sort((x, y) => +y.other - +x.other);
    const med = (s: Side) => { const e = s.kinds.get(name)?.ended; return e?.length ? at(sorted(e.map(r => r.us)), 0.5) : undefined; }, meds = each(med), j = timed ? judged(med) : undefined;
    const x: Change = { name, ran: two(k => k.ended.length + k.failed + k.open), ok: two(k => k.ended.length), failed: two(k => k.failed), open: two(k => k.open), inner: two(k => k.inner), p50: of(i => mid[i]), p95: of(i => at(d[i], 0.95)), mean: of(i => mean(d[i])), told: j?.told, by: say(j, mid), note: j?.note, each: timed && As.length + Bs.length > 2 ? meds : undefined, exit: said.get(name), machine: timed && pace ? [mid[0] * pace[0], mid[0] * pace[1]] : undefined,
      bins: [bins(d[0]), bins(d[1])], causes, calls, load, differs: [] };
    const load1 = (load ?? []).filter(p => p.other), counts = countsOf(x).filter(p => p.was !== p.now && p.what !== 'ended well' && !(p.what === 'ran' && load1.some(q => q.what === 'came' && q.was === p.was && q.now === p.now)));
    x.differs = [...[...counts, ...load1].map(sayPair), ...calls.filter(p => p.other).map(p => `${sayPair(p)} for each`), ...mix(...k)]; return x;
  });
  // First the command itself, when nothing else came from outside. Then the kinds that fail or hang in another part of the events, then those with a change that is told, then those with other counts, then by the time that moved.
  const moved = (x: Change) => Math.abs((x.mean[1] ?? 0) - (x.mean[0] ?? 0)) * Math.min(...x.ok), total = (x: Change) => Math.max(...x.mean.map((m, i) => (m ?? 0) * x.ok[i])), all = [...As, ...Bs], command = all.every(s => s.whole !== undefined && s.whole === A.whole) ? A.whole : undefined, rank = (x: Change) => +(x.name === command) * 8 + +broke(x) * 4 + +(x.told === 'yes') * 2 + +(counted(x).length > 0);
  changes.sort((x, y) => rank(y) - rank(x) || moved(y) - moved(x) || total(y) - total(x));
  const used = usedOf(As, Bs, (f, least) => { const j = judged(s => { const x = f(s); return x === undefined ? x : Math.max(x, least); }), v = each(f).map(l => at(sorted(l), 0.5)) as Two; return say(j, v); });

  const largest = (s: Side, key: string) => { const f = s.found.filter(f => f.key === key).sort((x, y) => y.us - x.us)[0]; return f && { id: f.id, title: f.title }; };
  const lost = [...new Set([...A.found, ...B.found].map(f => f.key))].map((key): Lost & { all: number } => {
    const who = OWN.exec(key)?.[1], kind = key.split('|')[0], sums = (s: Side) => { const of = who === undefined ? undefined : s.kinds.get(who)?.ended ?? [], n = of?.length ?? s.ended; return { n, us: of ? sum(of.map(r => r.own[key] ?? 0)) : s.shared[key] ?? 0 }; };
    const t = both(sums), count = t.map(x => x.n) as Two, cost = t.map(x => x.n ? x.us / x.n : null) as Lost['cost'], timed = cost[0] !== null && cost[1] !== null;
    const j = timed ? judged(s => { const x = sums(s); return x.n ? x.us / x.n : undefined; }) : undefined;
    return { key, name: nameOf(key), cause: CAUSE[kind], cost, count, told: j?.told, by: say(j, cost as Two), found: [largest(A, key), largest(B, key)], all: Math.max(...t.map(x => x.us)) };
  }).sort((x, y) => y.all - x.all).map(({ all, ...x }) => x);

  const text = (s: string) => s.replace(/\s*\n\s*/g, ' '), differs: Comparison['differs'] = [], put = (what: string, x: string, y: string) => { if (x !== y) differs.push({ what, text: `${text(x)}  →  ${text(y)}` }); };
  if (As.length !== Bs.length) differs.push({ what: 'Recordings', text: `${As.length}  →  ${Bs.length}, and each count here is of all recordings of a side` });
  const several = (f: (s: Side) => string) => [As, Bs].some(l => new Set(l.map(f)).size > 1);
  // With other commands inside one side, the two sides can have the same set, and the times are still of a mix.
  if (A.command === B.command && several(s => s.command)) differs.push({ what: 'Command', text: `not the same in all recordings of a side: ${text(A.command)}` });
  put('Command', A.command, B.command); const set = settings(A, B); if (set) differs.push({ what: 'Settings', text: set }); put('Machine', A.machine, B.machine);
  const outside = changes.filter(x => x.load), load = outside.length > 1 ? loads(A.load, B.load).filter(p => p.other) : []; if (load.length) differs.push({ what: 'Load', text: load.map(sayPair).join(', ') });
  for (const x of changes) if (x.differs.length) differs.push({ what: x.name, text: x.differs.join(', ') });

  // Counts first, for they are exact. Then the time, with what the rule says of it. Of the command as a whole the time is first, and what it used is beside it.
  const [x] = changes, lines = (x: Change) => { const c = counted(x), l = [c.length ? `${x.name}: ${c.join(', ')}` : undefined, medians(x), x.failed[0] !== x.failed[1] || x.open[0] !== x.open[1] || !x.by ? ends(x) : undefined]; return (broke(x) ? l.reverse() : x.name === command ? [l[1], l[0], l[2]] : l).filter(s => s !== undefined); };
  const inner = changes.filter(x => !x.load && x.ran[0] && x.ran[1] && far(x.ran[0] / (A.load?.came ?? 1), x.ran[1] / (B.load?.came ?? 1))).map(x => `${x.name} ran ${num(x.ran[1])} times inside other events, before ${num(x.ran[0])}`);
  const open = changes.filter(x => x.told === 'more'), ask = !open.length ? undefined : `To tell ${open.length === 1 ? 'this time' : 'these times'}, record each side ${ENOUGH} times or more, in turn (before, after, before, after), and give all of them: perfly compare BEFORE... -- AFTER...`;
  // A change that is told is of the recordings, and not of the code alone: what else was not the same stands beside it.
  const also = differs.slice(0, differs.length - changes.filter(y => y.differs.length).length).flatMap(d => d.what === 'Recordings' ? [] : [`the ${d.what.toLowerCase()}`]), mine = x?.differs.filter(d => !x.calls.some(p => p.other && d.startsWith(p.what))) ?? [];
  const beside = x?.told === 'yes' && (also.length || mine.length) ? [`Beside the time, this was not the same: ${[...mine, ...also].join(', ')}`] : [];
  const [room, copies] = ['disk', 'copies'].map(k => used.find(u => u.key === k)), took = room && room.v[0] !== null && room.v[1] !== null && Math.max(...room.v as Two) >= 1e6 && far(...room.v as Two) ? [`At its peak the program had ${room.was} on the disk, then ${room.now}${copies ? `. Of that, ${copies.was} was copies of other files, then ${copies.now}` : ''}`] : [];
  const why = x?.note ? [`${x.told === 'yes' ? 'More than a repeat of the same code can do' : 'Not told'}: ${x.note}`, ...beside] : [], exits = changes.flatMap(x => x.exit ? [`${x.name} ${x.exit}`] : []);
  const more = x ? [...lines(x).slice(1), ...took, ...why, ...changes.slice(1).flatMap(y => lines(y).filter(s => s !== medians(y) || y.told === 'yes')), ...inner, ...exits] : [], most = 5;
  const old = both(s => !s.noted.length || s.noted.some(p => !p.settings)), noted = old[0] || old[1] ? ` The ${old[0] && old[1] ? 'two recordings are' : old[0] ? 'first recording is' : 'second recording is'} from before perfly noted settings such as NODE_OPTIONS, so a difference there is not shown.` : '', hidden = !old[0] && !old[1] && (A.noted.some(p => Object.keys(p.marks ?? {}).length) || B.noted.some(p => Object.keys(p.marks ?? {}).length)) ? ' "(not stored)" is a value that can be a path or a secret.' : '';
  const limits = `${NOT_WHY}: it does not compare the code, the data, the order of the events, most environment variables, or what other services did. A time is said to have changed only when it moved by more than a repeat of the same code can; a count is exact.${noted}${hidden}${A.joined ? ' Not every recording tells the work of perfly itself, so in all of them it is in the own code.' : ''}${A.python || B.python ? ' In Python, only calls that took 0.1 ms or more are counted.' : ''}`;
  const works = [0, 1].filter(k => A.pace[k].length && B.pace[k].length).length, machine = !pace ? `not measured${works ? ' for long enough (one second for each recording)' : ''}.` : `${works > 1 ? 'two fixed pieces of CPU work' : 'a fixed piece of CPU work'} took ${pace.map(r => r.toFixed(2)).join(' to ')} times as long after as before, from the fast tenth of one side against the slow tenth of the other, and a quarter more (measured ${num(A.pace[0].length)} and ${num(B.pace[0].length)} times). "Machine alone" is the median before, times that. It is an estimate for code that waits for nothing: the disk, the network and other programs are not measured, so a time outside it is not told by that.`;
  return { titles: both(s => s.title), recordings: [As.length, Bs.length], ask, title: x ? lines(x)[0] ?? x.name : 'Nothing ran in either recording', first: x?.name, more: more.length > most ? [...more.slice(0, most - 1), `${more.length - most + 1} more like these, below`] : more, limits, machine, pace, differs, used, changes, lost };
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
  const n = c.recordings, out = [c.titles.join('  →  ') + (n[0] + n[1] > 2 ? `    (${n[0]} recording${n[0] === 1 ? '' : 's'} before, ${n[1]} after)` : ''), '', `${c.title}.`, ...c.more.map(m => `${m}.`), ...(c.ask ? ['', c.ask] : []), '', c.limits, '', `Machine: ${c.machine}`, ''], two = (x: Change, of: 'p50' | 'p95' | 'mean') => `${timeOf(x, of, 0)} → ${timeOf(x, of, 1)}`, most = 12, shown = c.changes.slice(0, most), cut = new Set(c.changes.slice(most).map(x => x.name)), differs = c.differs.filter(d => !cut.has(d.what));
  out.push(c.differs.length ? 'Not the same in the two recordings, beside the times' : `Not the same in the two recordings, beside the times: ${NOTHING}`, ...differs.map(d => `  ${d.what}: ${d.text}`), ...(differs.length < c.differs.length ? [`  ${c.differs.length - differs.length} more kinds, in the page and in --json`] : []), '');
  if (c.used.length) { const w = Math.max(...c.used.map(u => u.what.length)); out.push('What the whole program used, before → after', ...c.used.map(u => `  ${u.what.padEnd(w)}  ${sayWas(u).padStart(9)} → ${sayNow(u).padEnd(9)}${u.by ? `  ${u.by}` : ''}${u.each ? `  (${u.each.map(l => l.join(', ')).join(' → ')})` : ''}`.trimEnd()), ''); }
  for (const x of shown) {
    const moved = x.by ? movedOf(x).slice(0, 4) : [];
    out.push(x.name, `    median ${two(x, 'p50')}${x.by ? `: ${x.by}` : ''}    95% under ${two(x, 'p95')}${x.machine ? `    machine alone ${x.machine.map(ms).join(' to ')}` : ''}`);
    if (x.note) out.push(`    ${x.told === 'yes' ? 'told' : 'not told'}: ${x.note}`);
    if (x.each) out.push(`    median of each recording: ${x.each.map(l => l.map(ms).join(', ')).join(' → ')}`);
    out.push(`    ${countsOf(x).map(sayPair).join(', ')}${x.exit ? ` (${x.exit})` : ''}`);
    if (moved.length) out.push(`    mean ${two(x, 'mean')}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${signed(k.now! - k.was!)}`).join(', ')}`);
    if (x.calls.length) out.push(`    calls seen for each: ${x.calls.map(sayPair).join(', ')}`);
    out.push(`    load: ${x.load ? x.load.map(sayPair).join(', ') : 'begun inside other events'}`);
  }
  if (cut.size) out.push(`${cut.size} more kinds`);
  if (c.lost.length) out.push('', 'What costs time, for each event of its kind, or for each from outside when kinds share it, before → after', ...c.lost.slice(0, most).map(x => `  ${costOf(x, 0).padStart(9)} → ${costOf(x, 1).padEnd(9)}  ${x.name}${x.by ? `: ${x.by}` : ''}`), ...(c.lost.length > most ? [`  ${c.lost.length - most} more`] : []));
  return out.join('\n');
}
