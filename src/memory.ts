/** Memory over time: what the heap held, what the process had in RAM, and what each root allocated. The page and the terminal both use it.
 *  A thread's heap is known at each reading and at the start and end of each collection. What it grew in between was allocated. */
import type { ByType, Id, Inside, Kept, Recording, Us, Variable } from './recording.ts';

type Line = { t: Us[]; /** Bytes on the heap. */ v: number[]; /** All that was allocated until then. */ made: number[] };
export type Fact = { t: Us; v: number };

/** A recorder's own code is never the code that made something, wherever perfly lies. */
export const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$/;
const ownCode = (rec: Recording) => (f: Id) => rec.frames[f].kind === 'own' && !RECORDER.test(rec.frames[f].file) && !rec.frames[f].file.startsWith('async node:');

/** A large allocation: a stretch of one event's code in which the heap grew by much. The size and the time are measured. `frame` is
 *  only likely: the function of the user that was on the CPU in the most of the `of` samples inside that code, in `hits` of them.
 *  -1: no sample shows a function of the user, so none is named. */
export type Big = { thread: Id; t0: Us; t1: Us; bytes: number; root: Id; frame: Id; hits: number; of: number;
  /** The runs of code that make it up. */ runs: [Us, Us][] };

/** One function, also when it has no name of its own. */
const fnOf = (rec: Recording, f: Id) => { const r = rec.frames[f]; return r.name === '(anonymous)' ? `${r.file}|${r.line}` : `${r.file}|${r.name}`; };

/** At most 60, the largest first. Each is over 1 MB and over 0.25% of all that such code made. */
function large(rec: Recording, made: (th: Id, t0: Us, t1: Us) => number, own: (f: Id) => boolean): Big[] {
  // Runs of one event with under 3 ms between them are one stretch.
  const found: { thread: Id; root: Id; t0: Us; t1: Us; bytes: number; runs: [Us, Us][] }[] = [];
  for (const r of rec.runs) {
    const bytes = made(r.thread, r.t0, r.t1); if (bytes < 2e4) continue;
    const root = rec.nodes[r.node].root, had = found.at(-1);
    if (had && had.thread === r.thread && had.root === root && r.t0 - had.t1 < 3000) { had.t1 = r.t1; had.bytes += bytes; had.runs.push([r.t0, r.t1]); }
    else found.push({ thread: r.thread, root, t0: r.t0, t1: r.t1, bytes, runs: [[r.t0, r.t1]] });
  }
  const least = Math.max(1e6, found.reduce((s, x) => s + x.bytes, 0) / 400);
  const samples = rec.threads.map(() => ({ t: [] as Us[], stack: [] as Id[] }));
  for (const s of rec.samples) { samples[s.thread].t.push(s.t); samples[s.thread].stack.push(s.stack); }
  return found.filter(x => x.bytes > least).sort((x, y) => y.bytes - x.bytes).slice(0, 60).map(x => {
    const by = new Map<string, { f: Id; n: number }>(), S = samples[x.thread]; let of = 0;
    for (const [t0, t1] of x.runs) for (let i = before(S.t, t0 - 1) + 1; i < S.t.length && S.t[i] <= t1; i++) {
      const stack = rec.stacks[S.stack[i]] ?? [], f = stack.findLast(f => own(f) && !RECORDER.test(rec.frames[f].file));
      if (f === undefined && stack.some(f => RECORDER.test(rec.frames[f].file))) continue; // the recorder's own work
      of++; if (f === undefined) continue;
      const k = fnOf(rec, f), had = by.get(k); if (had) had.n++; else by.set(k, { f, n: 1 });
    }
    const top = [...by.values()].sort((x, y) => y.n - x.n)[0];
    return { ...x, frame: top?.f ?? -1, hits: top?.n ?? 0, of };
  });
}

/** A full collection can run while an event still holds its data, so one high value says little. Each takes the lowest of itself and
 *  the next two. It is never above what was read, and the last one stays as it was read. */
const calm = (v: number[]) => v.map((_, i) => Math.min(...v.slice(i, i + 3)));

/** A process has ended when its last reading is longer ago than this. */
const GONE = 20_000;

/** The last index whose time is at or before t, or -1. */
const before = (l: ArrayLike<number>, t: number) => { let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m] <= t) lo = m + 1; else hi = m; } return lo - 1; };

export function memory(rec: Recording) {
  const heaps: Line[] = rec.threads.map(() => ({ t: [], v: [], made: [] })), rams = new Map<number, { t: Us[]; v: number[] }>();
  const points: [Us, number, boolean][][] = rec.threads.map(() => []);
  for (const m of rec.memory) if (m.heap >= 0) points[m.thread].push([m.t, m.heap, false]);
  for (const g of rec.pauses) if (g.kind === 'gc' && g.before >= 0 && points[g.thread].length) points[g.thread].push([g.t0, g.before, false], [g.t1, g.after, true]);
  points.forEach((l, th) => { const h = heaps[th]; let sum = 0; l.sort((x, y) => x[0] - y[0]).forEach(([t, v, freed], i) => { if (i && !freed) sum += v - l[i - 1][1]; h.t.push(t); h.v.push(v); h.made.push(sum); }); });
  // Threads of one process share its RAM: count it once.
  for (const m of [...rec.memory].sort((x, y) => x.t - y.t)) if (m.rss >= 0) { const pid = rec.threads[m.thread].pid, l = rams.get(pid) ?? rams.set(pid, { t: [], v: [] }).get(pid)!; l.t.push(m.t); l.v.push(m.rss); }

  // Only code that runs allocates: what the heap grew between two readings belongs to the runs between them, not to the idle time.
  const busy = rec.threads.map(() => ({ t0: [] as Us[], t1: [] as Us[], sum: [] as Us[] }));
  for (const r of rec.runs) { const b = busy[r.thread]; b.sum.push((b.sum.at(-1) ?? 0) + (b.t1.length ? b.t1.at(-1)! - b.t0.at(-1)! : 0)); b.t0.push(r.t0); b.t1.push(r.t1); }
  const ran = (th: Id, t: Us) => { const b = busy[th], i = before(b.t0, t); return i < 0 ? 0 : b.sum[i] + Math.min(t, b.t1[i]) - b.t0[i]; };
  const upTo = (th: Id, t: Us) => { const h = heaps[th], i = before(h.t, t), j = i + 1; if (i < 0) return 0; if (j >= h.t.length) return h.made[i]; const from = ran(th, h.t[i]), all = ran(th, h.t[j]) - from, k = all > 0 ? (ran(th, t) - from) / all : (t - h.t[i]) / (h.t[j] - h.t[i] || 1); return h.made[i] + (h.made[j] - h.made[i]) * k; };
  /** What a thread allocated in a time. */
  const made = (th: Id, t0: Us, t1: Us) => th >= 0 && heaps[th].t.length ? Math.max(0, upTo(th, t1) - upTo(th, t0)) : 0;
  const hasHeap = heaps.some(h => h.t.length > 1), hasRam = rams.size > 0;
  /** Between two readings: on the line from one to the other. A process that has ended has no memory: the recorder reads it once more at the end. */
  const last = (l: { t: Us[]; v: number[] }, t: Us) => { const i = before(l.t, t), j = i + 1; return i < 0 ? 0 : j < l.t.length ? l.v[i] + (l.v[j] - l.v[i]) * (t - l.t[i]) / (l.t[j] - l.t[i] || 1) : t > l.t[i] + GONE ? 0 : l.v[i]; };
  const heapAt = (t: Us, th?: Id) => th !== undefined ? last(heaps[th], t) : heaps.reduce((s, h) => s + last(h, t), 0);
  const ramAt = (t: Us, pid?: number) => pid !== undefined ? rams.has(pid) ? last(rams.get(pid)!, t) : 0 : [...rams.values()].reduce((s, l) => s + last(l, t), 0);
  /** The highest total of a time, and when. */
  const peak = (lines: { t: Us[]; v: number[] }[], t0: Us, t1: Us): Fact => {
    const now = lines.map(l => last(l, t0)), all = lines.flatMap((l, k) => { const out: [Us, number, number][] = []; for (let i = before(l.t, t0) + 1; i < l.t.length && l.t[i] <= t1; i++) out.push([l.t[i], k, l.v[i]]); if (out.length && l.t.at(-1)! <= t1) out.push([l.t.at(-1)! + 1, k, 0]); return out; }).sort((x, y) => x[0] - y[0]);
    let sum = now.reduce((s, v) => s + v, 0), best: Fact = { t: t0, v: sum }; for (const [t, k, v] of all) { sum += v - now[k]; now[k] = v; if (sum > best.v) best = { t, v: sum }; } return best;
  };
  /** The lowest and the highest total in each of n equal parts of a time. */
  const bins = (t0: Us, t1: Us, n: number, lines: Iterable<{ t: Us[]; v: number[] }>) => {
    const lo = new Float64Array(n), hi = new Float64Array(n), w = (t1 - t0) / n;
    for (const l of lines) { let i = before(l.t, t0) + 1; for (let k = 0; k < n; k++) { const u = last(l, t0 + k * w), z = last(l, t0 + (k + 1) * w); let a = Math.min(u, z || u), b = Math.max(u, z); for (; i < l.t.length && l.t[i] < t0 + (k + 1) * w; i++) { a = Math.min(a, l.v[i]); b = Math.max(b, l.v[i]); } lo[k] += a; hi[k] += b; } }
    return { lo, hi };
  };
  let all: { root: Id; thread: Id; t0: Us; t1: Us; bytes: number }[] | undefined;
  /** What each root allocated in its own runs, in a time. A heap that grows by less than the recorder can see counts as nothing. */
  const byRoot = (t0 = 0, t1 = Infinity) => {
    all ??= rec.runs.filter(r => rec.nodes[r.node].root >= 0).map(r => ({ root: rec.nodes[r.node].root, thread: r.thread, t0: r.t0, t1: r.t1, bytes: made(r.thread, r.t0, r.t1) }));
    const out = new Float64Array(rec.roots.length); for (const r of all) if (r.t1 > t0 && r.t0 < t1) out[r.root] += r.t0 >= t0 && r.t1 <= t1 ? r.bytes : made(r.thread, Math.max(r.t0, t0), Math.min(r.t1, t1)); return out;
  };
  /** What the full collections of each thread left. The snapshot at the end is one more, and it is exact, so it does not make an earlier one lower. */
  const left = heaps.map((h, th) => {
    const l = rec.pauses.filter(g => g.thread === th && g.kind === 'gc' && g.detail === 'major' && g.after >= 0).sort((x, y) => x.t1 - y.t1), k = rec.kept.find(k => mainOf(rec, k) === th), t = l.map(g => g.t1), v = calm(l.map(g => g.after));
    if (k && h.t.length) { t.push(h.t.at(-1)!); v.push(onHeap(k)); }
    return { t, v, ran: l.length > 0 };
  });
  /** What stays of one thread at a time: on the line between the full collections around it. Two that are more than a quarter of the recording
   *  apart, or one that is so far away, say nothing about the time between. Before its first one, a thread counts what that one left, so that the
   *  sum does not jump there. A snapshot alone says nothing about the time before it. Never more than there is then. */
  const far = rec.meta.end / 4, leftOf = (th: Id, t: Us) => {
    const l = left[th]; if (!l.t.length) return; const i = before(l.t, t), j = i + 1, a = l.t[i] ?? t, b = l.t[j] ?? t;
    if (a !== t && b - a > far || i < 0 && !l.ran) return;
    return Math.min(last(heaps[th], t), i < 0 ? l.v[0] : j < l.t.length ? l.v[i] + (l.v[j] - l.v[i]) * (t - a) / (b - a || 1) : l.v[i]);
  };
  /** For Python, which tells no heap: the lowest RAM of each process from each reading on. */
  const lows = new Map([...rams].map(([pid, l]) => { const v = [...l.v]; for (let i = v.length - 2; i >= 0; i--) v[i] = Math.min(v[i], v[i + 1]); return [pid, v]; }));
  /** The heap of the threads of which nothing tells how much stays then. */
  const unknownAt = (t: Us) => hasHeap ? left.reduce((s, _, th) => leftOf(th, t) === undefined ? s + last(heaps[th], t) : s, 0) : 0;
  /** Whether `staysAt` says something: a full collection had run by then, and for most of the heap one ran near that time. */
  const knowsStays = (t: Us) => !hasHeap || left.some(l => l.t.length && l.t[0] <= t) && unknownAt(t) <= heapAt(t) / 3;
  /** What stays at a time: with a heap, what the full collections around it left. With RAM only, what the process never went below after it. */
  const staysAt = (t: Us) => !hasHeap ? [...rams].reduce((s, [pid, l]) => s + Math.min(last(l, t), lows.get(pid)![before(l.t, t) + 1] ?? Infinity), 0)
    : knowsStays(t) ? left.reduce((s, _, th) => s + (leftOf(th, t) ?? 0), 0) : 0;
  /** How far the RAM of a process rose in a time, above where it stood at its start. */
  const ramRise = (t0: Us, t1: Us, pid: number) => {
    const l = rams.get(pid); if (!l) return 0;
    const from = t0 < l.t[0] ? l.v[0] : last(l, t0); let top = from;
    for (let i = before(l.t, t0) + 1; i < l.t.length && l.t[i] <= t1; i++) top = Math.max(top, l.v[i]);
    return Math.max(0, top - from);
  };
  /** The collections of the program. Not those that perfly caused. */
  const collections = (t0: Us, t1: Us, th?: Id) => rec.pauses.filter(p => p.kind === 'gc' && !p.ours && p.t1 > t0 && p.t0 < t1 && (th === undefined || p.thread === th));
  /** When full collections ended, also those that perfly caused: each says what stayed. */
  const fulls = (t0: Us, t1: Us, th?: Id) => rec.pauses.filter(p => p.kind === 'gc' && p.detail === 'major' && p.t1 > t0 && p.t0 < t1 && (th === undefined || p.thread === th)).map(p => p.t1);
  return { hasHeap, hasRam, heaps, rams, made, heapAt, ramAt, byRoot, bins, staysAt, leftOf, knowsStays, unknownAt, ramRise, collections, fulls,
    large: (own: (f: Id) => boolean = ownCode(rec)) => large(rec, made, own),
    /** The bytes of a large allocation that were made inside a time. */
    madeOf: (b: Big, t0: Us, t1: Us) => b.runs.reduce((s, [a, z]) => s + (z > t0 && a < t1 ? made(b.thread, Math.max(a, t0), Math.min(z, t1)) : 0), 0),
    freed: (t0: Us, t1: Us, th?: Id) => collections(t0, t1, th).reduce((s, g) => s + (g.before >= 0 ? Math.max(0, g.before - g.after) : 0), 0),
    /** What the collections freed that perfly caused. The program's own would have freed it later. */
    freedByUs: (t0: Us, t1: Us) => rec.pauses.reduce((s, g) => s + (g.ours && g.t1 > t0 && g.t0 < t1 && g.before >= 0 ? Math.max(0, g.before - g.after) : 0), 0),
    madeAll: (t0: Us, t1: Us) => heaps.reduce((s, _, th) => s + made(th, t0, t1), 0),
    peakHeap: (t0: Us, t1: Us) => peak(heaps, t0, t1), peakRam: (t0: Us, t1: Us) => peak([...rams.values()], t0, t1) };
}
/** How much more RAM a process of Node had outside of the JavaScript heap than at its start, when that is a large part of all its RAM. `frame`: the
 *  function of the program that ran while most of it came, or -1. A heap snapshot shows nothing of it. */
export function outside(rec: Recording): { grew: number; buffers: number; frame: Id } | undefined {
  const own = ownCode(rec), pids = new Map<number, Recording['memory']>(); let best: { grew: number; buffers: number; frame: Id } | undefined;
  for (const m of [...rec.memory].sort((x, y) => x.t - y.t)) if (m.held !== undefined && m.rss >= 0) (pids.get(rec.threads[m.thread].pid) ?? pids.set(rec.threads[m.thread].pid, []).get(rec.threads[m.thread].pid)!).push(m);
  for (const l of pids.values()) {
    const heap = new Map<Id, number>(), more = new Map<Id, number>(), sum = (m: Map<Id, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    // A thread that runs one long step tells its heap only after it, and the RAM of the process has that heap before. A reading of another
    // thread in that time says nothing, so only times at which the heap of each thread is known count.
    // Before a worker began, it had none.
    const unsure = l.map(() => false), last = new Map<Id, number>(), pid = rec.threads[l[0].thread].pid, born = rec.nodes.filter(n => n.type === 'WORKER' && rec.threads[rec.runs.find(r => r.node === n.creator)?.thread ?? -1]?.pid === pid).map(n => n.init).sort((a, b) => a - b);
    l.forEach((m, i) => { const k = last.get(m.thread); if (Math.abs(m.held! - (k === undefined ? 0 : l[k].held!)) > 20e6) { const nth = /^worker (\d+)$/.exec(rec.threads[m.thread].name)?.[1], t = k === undefined && nth ? born[+nth - 1] ?? 0 : 0; unsure.fill(true, k === undefined ? l.findIndex(x => x.t >= t) : k + 1, i); } last.set(m.thread, i); });
    const at = l.map((m, i) => { heap.set(m.thread, m.held!); more.set(m.thread, m.buffers); return { m, out: m.rss - sum(heap), buffers: sum(more), known: !unsure[i] }; }).filter(x => x.known);
    if (!at.length) continue;
    const top = at.reduce((a, b) => b.out > a.out ? b : a), grew = top.out - at[0].out;
    if (grew < 100e6 || grew < 0.4 * top.m.rss || grew <= (best?.grew ?? 0)) continue;
    // Each rise is of the innermost function that, with what it calls, has nearly all samples since the reading before: a step can do more than one thing.
    const S = rec.samples.filter(s => rec.threads[s.thread].pid === rec.threads[l[0].thread].pid).sort((a, b) => a.t - b.t), by = new Map<string, { f: Id; v: number }>(); let k = 0, high = at[0].out;
    for (const p of at.slice(1)) {
      const us = new Map<string, { f: Id; us: Us; deep: number }>(); let all = 0;
      for (; k < S.length && S[k].t <= p.m.t; k++) { const st = (rec.stacks[S[k].stack] ?? []).filter(own); if (st.length) all += S[k].us; for (const [d, f] of new Map(st.map((f, d) => [fnOf(rec, f), [d, f] as const])).values()) { const x = us.get(fnOf(rec, f)) ?? us.set(fnOf(rec, f), { f, us: 0, deep: 0 }).get(fnOf(rec, f))!; x.us += S[k].us; x.deep = Math.max(x.deep, d); } }
      const f = [...us.values()].filter(x => x.us >= 0.95 * all).sort((a, b) => b.deep - a.deep)[0]?.f, rise = Math.max(0, p.out - high); high = Math.max(high, p.out); if (f === undefined || !rise) continue;
      const x = by.get(fnOf(rec, f)) ?? by.set(fnOf(rec, f), { f, v: 0 }).get(fnOf(rec, f))!; x.v += rise;
    }
    const most = [...by.values()].sort((a, b) => b.v - a.v)[0];
    best = { grew, buffers: Math.max(0, top.buffers - at[0].buffers), frame: most && most.v >= 0.5 * grew ? most.f : -1 };
  }
  return best;
}
export type MemoryOf = ReturnType<typeof memory>;

/* ---------- the snapshot at the end ---------- */
/** The thread that a snapshot is of. Workers have none. */
const mainOf = (rec: Recording, k: Kept) => rec.threads.findIndex(t => t.pid === k.pid && t.name === 'main');
const onHeap = (k: Kept) => k.total - k.outside - k.rest.recorder;
export type Holder = Variable & { pid: number; end: Us };
export type Keeps = { /** How many processes. */ n: number; pids: number[]; /** When the first of them ended. */ at: Us; /** They ended before the recording did, each at its own time. */ ended: boolean; /** All that they kept, without what only perfly kept: the sum of all that follows. */ total: number;
  variables: Holder[]; smaller: { n: number; bytes: number }; unnamed: number; code: number;
  /** The part of the total that is outside of the heap. */ outside: number; recorder: number;
  /** How far what stays on the heap moved over the last half. Not known when a process had few full collections around the middle. */ change?: number; trend?: 'level' | 'grows' | 'falls';
  /** The bytes of the variables and the smaller ones again, by type. Only when each process has them, and there is a type or a class to name. */ types?: ByType;
  /** Why a process has none, when its sources were not read. */ untyped?: 'late' | 'failed';
  /** What those kept that ended before, when others lived to the end. */ earlier?: Keeps };
/** What is equal by `key` becomes one, with the sum of the counts and the bytes. */
function together<T extends { n: number; bytes: number }>(list: T[], key: (x: T) => string, join: (had: T, x: T) => void = () => {}): T[] {
  const by = new Map<string, T>();
  for (const x of list) { const k = key(x), had = by.get(k); if (!had) by.set(k, { ...x }); else { had.n += x.n; had.bytes += x.bytes; join(had, x); } }
  return [...by.values()].sort((x, y) => y.bytes - x.bytes);
}
const kinds = (list: Inside[]) => together(list, x => x.kind);
/** The types of all processes as one list. */
function typesOf(of: Kept[]): ByType | undefined {
  const all = of.map(k => k.types).filter(t => !!t);
  if (all.length < of.length || !all.some(t => t.typed) || !all.some(t => t.rows.some(r => r.what === 'type' || r.what === 'class'))) return;
  const sum = (f: (t: ByType) => number) => all.reduce((s, t) => s + f(t), 0);
  const rows = together(all.flatMap(t => t.rows), r => `${r.what} ${r.name} ${r.file}:${r.line} ${[...r.fields ?? []].sort()} ${r.more}`, (had, r) => { had.inside = kinds([...had.inside, ...r.inside]); if (r.like) had.like = true; });
  return { typed: true, rows, smaller: { n: sum(t => t.smaller.n), bytes: sum(t => t.smaller.bytes) }, loose: { bytes: sum(t => t.loose.bytes), inside: kinds(all.flatMap(t => t.loose.inside)) },
    raw: all[0].raw.map(x => ({ kind: x.kind, n: sum(t => t.raw.find(y => y.kind === x.kind)!.n), bytes: sum(t => t.raw.find(y => y.kind === x.kind)!.bytes) })) };
}
/** Whether a time is the end of the recording. */
export const atEnd = (rec: Recording, t: Us) => t >= rec.meta.end - GONE;
/** What the snapshots of all processes say together. A process is from another time, and does not count for the end, when
 *  another one began an event after it ended, or when the others ran for more than a quarter of the time that was left. A server that a wrapper
 *  started does count: the wrapper ends later only because it waits for the server's snapshot. */
export function keeps(rec: Recording, m: MemoryOf): Keeps | undefined {
  const { end } = rec.meta, ranAfter = (k: Kept) => rec.runs.reduce((s, r) => s + (r.t1 > k.end && rec.threads[r.thread].pid !== k.pid ? r.t1 - Math.max(r.t0, k.end) : 0), 0);
  const earlier = (k: Kept) => !k.walk?.stopped && !atEnd(rec, k.end) && (rec.roots.some(r => r.t0 > k.end) || ranAfter(k) > (end - k.end) / 4), alive = rec.kept.filter(k => !earlier(k)), gone = rec.kept.filter(earlier);
  const all = (of: Kept[], ended: boolean): Keeps => {
    const sum = (f: (k: Kept) => number) => of.reduce((s, k) => s + f(k), 0);
    return { n: of.length, pids: of.map(k => k.pid), at: Math.min(...of.map(k => k.end)), ended, total: sum(k => k.total - k.rest.recorder), outside: sum(k => k.outside), recorder: sum(k => k.rest.recorder), unnamed: sum(k => k.rest.unnamed), code: sum(k => k.rest.code + k.rest.node), smaller: { n: sum(k => k.smaller.n), bytes: sum(k => k.smaller.bytes) },
      variables: of.flatMap(k => k.variables.map(v => ({ ...v, pid: k.pid, end: k.end }))).sort((x, y) => y.bytes - x.bytes), types: typesOf(of), untyped: of.find(k => k.untyped)?.untyped };
  };
  if (!alive.length) return gone.length ? all(gone, true) : undefined;
  // Only the threads of these snapshots: a worker or the page of Chrome must not make them grow.
  const now = all(alive, false), threads = alive.map(k => mainOf(rec, k)), full = (th: Id, t0: Us, t1: Us) => m.fulls(t0, t1, th).length;
  // Without one in the first half, nothing tells what stayed at the middle.
  const few = threads.some(th => full(th, end * 0.25, end * 0.75) < 3 || !full(th, 0, end / 2));
  // One reading at the end can hold something large that is about to go. So the last full collection must say the same, and the smaller move counts.
  const moved = few ? [] : threads.map((th, i) => { const a = m.leftOf(th, end / 2), b = m.leftOf(th, alive[i].end); if (a === undefined || b === undefined) return NaN; const late = m.fulls(end * 0.75, alive[i].end, th).at(-1), c = late === undefined ? b : m.leftOf(th, late) ?? b; return Math.abs(c - a) < Math.abs(b - a) ? c - a : b - a; }), change = moved.reduce((s, x) => s + x, 0), much = Math.max(1e6, now.total * 0.1);
  if (moved.length && !Number.isNaN(change)) { now.change = change; now.trend = change > much ? 'grows' : change < -much ? 'falls' : 'level'; }
  if (gone.length) now.earlier = all(gone, true);
  return now;
}
/** The verdict in words. */
export const verdict = (k: Keeps) => k.ended ? k.n > 1 ? `${k.n} processes kept ${size(k.total)}, each at its own end` : `It kept ${size(k.total)} when it ended` : `It keeps ${size(k.total)}${k.trend === 'grows' ? ', and that still grows' : k.trend === 'falls' ? ', and that went down' : k.trend ? ', and that is level' : ''}`;
export const placeOf = (v: { file: string; line: number }) => v.file ? `${v.file.split('/').at(-1)}${v.line ? `:${v.line}` : ''}` : '';

/** Bytes in words, with three digits at most. */
export const size = (b: number) => { const k = [[1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']] as const; for (const [n, u] of k) if (b >= n * 0.9995) { const v = b / n; return `${v >= 99.95 ? Math.round(v) : v >= 9.95 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(1)} ${u}`; } return `${Math.round(b)} B`; };
/** The user's functions that made the objects: each allocation counts for the innermost one on its stack. With a range, every slice that
 *  has a part in it counts whole, so nothing made in the range is missing. `from` to `to` is the time that the numbers really cover. */
export function allocators(rec: Recording, own: (f: Id) => boolean = ownCode(rec), range?: [Us, Us]) {
  const by = new Map<string, { f: Id; bytes: number }>(); let rest = 0, sum = 0, from = Infinity, to = -Infinity;
  for (const x of rec.allocs) { if (range && (x.t1 <= range[0] || x.t0 >= range[1])) continue; from = Math.min(from, x.t0); to = Math.max(to, x.t1); sum += x.bytes; const f = rec.stacks[x.stack]?.findLast(own) ?? -1; if (f < 0) { rest += x.bytes; continue; } const k = fnOf(rec, f), had = by.get(k); if (had) had.bytes += x.bytes; else by.set(k, { f, bytes: x.bytes }); }
  return { list: [...by.values()].sort((x, y) => y.bytes - x.bytes), rest, sum, from, to };
}
