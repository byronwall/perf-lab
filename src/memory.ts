/** Memory over time: what the heap held, what the process had in RAM, and what each root allocated. The page and the terminal both use it.
 *  A thread's heap is known at each reading and at the start and end of each collection. What it grew in between was allocated. */
import type { Id, Recording, Us } from './recording.ts';

type Line = { t: Us[]; /** Bytes on the heap. */ v: number[]; /** All that was allocated until then. */ made: number[] };
export type Fact = { t: Us; v: number };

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
  const last = (l: { t: Us[]; v: number[] }, t: Us) => { const i = before(l.t, t), j = i + 1; return i < 0 ? 0 : j < l.t.length ? l.v[i] + (l.v[j] - l.v[i]) * (t - l.t[i]) / (l.t[j] - l.t[i] || 1) : t > l.t[i] + 20_000 ? 0 : l.v[i]; };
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
  return { hasHeap, hasRam, heaps, rams, made, heapAt, ramAt, byRoot, bins,
    madeAll: (t0: Us, t1: Us) => heaps.reduce((s, _, th) => s + made(th, t0, t1), 0),
    peakHeap: (t0: Us, t1: Us) => peak(heaps, t0, t1), peakRam: (t0: Us, t1: Us) => peak([...rams.values()], t0, t1),
    collections: (t0: Us, t1: Us, th?: Id) => rec.pauses.filter(p => p.kind === 'gc' && p.t1 > t0 && p.t0 < t1 && (th === undefined || p.thread === th)) };
}
export type MemoryOf = ReturnType<typeof memory>;

/** Bytes in words, with three digits at most. */
export const size = (b: number) => { const k = [[1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']] as const; for (const [n, u] of k) if (b >= n * 0.9995) { const v = b / n; return `${v >= 99.95 ? Math.round(v) : v >= 9.95 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(1)} ${u}`; } return `${Math.round(b)} B`; };
/** The user's functions that made the objects: each allocation counts for the innermost one on its stack. */
export function allocators(rec: Recording, own: (f: Id) => boolean = f => rec.frames[f].kind === 'own' && !/\/perf-lab\/record\//.test(rec.frames[f].file)) {
  const by = new Map<string, { f: Id; bytes: number }>(); let rest = 0, sum = 0;
  for (const x of rec.allocs) { sum += x.bytes; const f = rec.stacks[x.stack]?.findLast(own) ?? -1; if (f < 0) { rest += x.bytes; continue; } const r = rec.frames[f], k = r.name === '(anonymous)' ? `${r.file}|${r.line}` : `${r.file}|${r.name}`, had = by.get(k); if (had) had.bytes += x.bytes; else by.set(k, { f, bytes: x.bytes }); }
  return { list: [...by.values()].sort((x, y) => y.bytes - x.bytes), rest, sum };
}
