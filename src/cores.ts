/** How many cores the program kept busy, and why not more. Each process tells its CPU time as it goes on, and on macOS also how long it was ready and had no core.
 *  The page and the terminal both use this. */
import type { Cores, Id, Recording, Us } from './recording.ts';
import { frameText, offCpu, site } from './engine/graph.ts';
import { CAUSE_TEXT, ms, type Analysis, type Cause } from './engine/index.ts';

/** What a count that only grows was at a time. */
function at(t: Us[], v: Us[], x: Us): number {
  if (!t.length || x <= t[0]) return v[0] ?? 0; if (x >= t.at(-1)!) return v.at(-1)!;
  let lo = 0, hi = t.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m; else hi = m; }
  return v[lo] + (v[hi] - v[lo]) * (x - t[lo]) / (t[hi] - t[lo] || 1);
}
/** With a first row of nothing where the system started the process. */
const from0 = (c: Cores, v: Us[]): [Us[], Us[]] => { const t0 = c.born ?? c.t[0]; return t0 < c.t[0] ? [[t0, ...c.t], [0, ...v]] : [c.t, v]; };
/** Of each of n parts of a time: how many cores the program had, how many more its threads wanted, and how many other programs had. */
export function coreBins(rec: Recording, t0: Us, t1: Us, n: number) {
  const busy = new Float64Array(n), ready = new Float64Array(n), others = new Float64Array(n), w = (t1 - t0) / n || 1;
  const add = (to: Float64Array, t: Us[], v: Us[]) => {
    const first = Math.max(0, Math.floor((t[0] - t0) / w)), last = Math.min(n - 1, Math.floor((t.at(-1)! - t0) / w)); let was = at(t, v, t0 + first * w);
    for (let i = first; i <= last; i++) { const now = at(t, v, t0 + (i + 1) * w); to[i] += Math.max(0, now - was) / w; was = now; }
  };
  for (const c of rec.cores ?? []) { if (!c.t.length) continue; add(busy, ...from0(c, c.cpu)); if (c.ready) add(ready, ...from0(c, c.ready)); }
  const all = rec.meta.machineCpu; if (all && all.length > 1) { add(others, all.map(x => x[0]), all.map(x => x[1])); for (let i = 0; i < n; i++) others[i] = Math.max(0, others[i] - busy[i]); }
  return { busy, ready, others };
}

/** Processes of one program that one kind of process started. */
export type Crew = { name: string; roots: Id[]; pids: number[]; cores: Cores[]; /** The most that were there at once. */ most: number; /** How long at least one of them was there. */ span: Us;
  cpu: Us; wall: Us; ready?: Us; /** What they waited for beside a core, by cause. */ waits: [Cause, Us][];
  /** One of them used more than one core, so its waits are not the rest of its time. */ wide: boolean };
type Process = { c: Cores; root: Id; name: string; kind: string; t0: Us; t1: Us };

/** Each process with the event that stands for it. */
function processes(a: Analysis): Process[] {
  const { rec } = a, threadOf = new Map<Id, Id>(), by = new Map<number, Id>(); for (const r of rec.runs) if (!threadOf.has(r.node)) threadOf.set(r.node, r.thread);
  rec.roots.forEach((r, i) => { const t = r.kind === 'command' ? threadOf.get(r.first) : undefined, pid = t === undefined ? undefined : rec.threads[t].pid; if (pid !== undefined && !by.has(pid)) by.set(pid, i); });
  const kinds = new Map<Id, string>(), program = (name: string) => { const w = name.split(' '); return w.slice(0, /^-[mce]$/.test(w[1] ?? '') ? 3 : 2).join(' '); };
  const kind = (i: Id): string => { let k = kinds.get(i); if (k === undefined) { kinds.set(i, ''); const r = rec.roots[i]; kinds.set(i, k = `${r.parent >= 0 ? `${kind(r.parent)} > ` : ''}${program(r.name)}`); } return k; };
  return (rec.cores ?? []).flatMap(c => { const root = by.get(c.pid); return root === undefined || !c.t.length ? [] : [{ c, root, name: rec.roots[root].name, kind: kind(root), t0: Math.max(0, c.born ?? c.t[0]), t1: c.t.at(-1)! }]; });
}
/** What the names have in common, in whole words. */
function common(names: string[]): string { let w = names[0].split(' '); for (const n of names) { const v = n.split(' '); let i = 0; while (i < w.length && w[i] === v[i]) i++; w = w.slice(0, i); } return w.length === names[0].split(' ').length ? names[0] : `${w.join(' ')} …`; }
const last = (c: Cores, v: Us[] | undefined) => v?.at(-1) ?? 0;

function crews(a: Analysis, all: Process[]): Crew[] {
  const by = new Map<string, Process[]>(); for (const p of all) (by.get(p.kind) ?? by.set(p.kind, []).get(p.kind)!).push(p);
  return [...by.values()].filter(l => l.length > 1).map(l => {
    const edges = l.flatMap(p => [[p.t0, 1], [p.t1, -1]]).sort((x, y) => x[0] - y[0] || x[1] - y[1]); let now = 0, most = 0, span = 0, since = 0;
    for (const [t, d] of edges) { if (!now) since = t; now += d; most = Math.max(most, now); if (!now) span += t - since; }
    const waits = new Map<Cause, Us>(); for (const p of l) for (const [k, us] of Object.entries(a.ledger(p.root).totals) as [Cause, Us][]) if (!['run', 'self', 'gc', 'recorder'].includes(k)) waits.set(k, (waits.get(k) ?? 0) + us);
    return { name: common(l.map(p => p.name)), roots: l.map(p => p.root), pids: l.map(p => p.c.pid), cores: l.map(p => p.c), most, span, cpu: l.reduce((s, p) => s + last(p.c, p.c.cpu), 0), wall: l.reduce((s, p) => s + p.t1 - p.t0, 0), ready: l.every(p => p.c.ready) ? l.reduce((s, p) => s + last(p.c, p.c.ready), 0) : undefined,
      waits: [...waits].sort((x, y) => y[1] - x[1]), wide: l.some(p => last(p.c, p.c.cpu) > 1.1 * (p.t1 - p.t0)) };
  }).sort((x, y) => y.cpu - x.cpu);
}

/** One core or less: less than this. */
const FEW = 1.5, STEP = 20_000;
function read(a: Analysis) {
  const { rec } = a, { end } = rec.meta, all = processes(a), cores = rec.cores!, n = Math.max(1, Math.min(5000, Math.round(end / STEP))), w = end / n, { busy, ready, others } = coreBins(rec, 0, end, n), mean = (v: Float64Array) => v.reduce((s, x) => s + x, 0) / n;
  // While one core or none was busy: what ran, and what the processes waited for when nothing did.
  const few = [...busy].map(x => x < FEW), idle = [...busy].map(x => x < 0.5), none = idle.map((x, i) => x && ready[i] < 0.5), part = (on: boolean[], t0: Us, t1: Us) => { let s = 0; for (let i = Math.max(0, Math.floor(t0 / w)); i < n && i * w < t1; i++) if (on[i]) s += Math.min(t1, (i + 1) * w) - Math.max(t0, i * w); return s; };
  const ran = new Map<string, Us>(), waited = new Map<Cause, Us>();
  for (const s of rec.samples) { if (!rec.stacks[s.stack]?.length || offCpu(rec, s.stack)) continue; const us = part(few, s.t - s.us, s.t); if (us) { const f = frameText(rec, site(rec, s.stack)) || 'code with no line'; ran.set(f, (ran.get(f) ?? 0) + us); } }
  // A wait for a child is no answer: the child waits for something else, or it computes.
  for (const p of all) for (const s of a.ledger(p.root).segs) if (!['run', 'self', 'child', 'process', 'gc', 'recorder', 'unknown'].includes(s.cause)) { const us = part(none, s.t0, s.t1); if (us) waited.set(s.cause, (waited.get(s.cause) ?? 0) + us); }
  const sum = (f: (c: Cores) => number | undefined) => cores.reduce((s, c) => s + (f(c) ?? 0), 0), cpu = sum(c => last(c, c.cpu)), told = cores.filter(c => c.cycles && c.cpu.length), own = told.reduce((s, c) => s + last(c, c.cpu), 0);
  // The children that a process waited for have their time in `kids`, with a recorder or not.
  const pids = new Set(cores.map(c => c.pid)), tops = cores.filter(c => !pids.has(c.ppid ?? -1) && c.kids !== undefined), inside = (c: Cores): number => cores.filter(x => x.ppid === c.pid && x !== c).reduce((s, x) => s + last(x, x.cpu) + inside(x), 0);
  return { of: rec.meta.cores, mean: mean(busy), most: Math.max(...busy), others: rec.meta.machineCpu ? mean(others) : undefined, cpu, ready: cores.every(c => c.ready) ? sum(c => last(c, c.ready)) : undefined,
    /** Cycles for each nanosecond on a core, and the part of the CPU time that was on fast cores. */ ghz: own ? told.reduce((s, c) => s + c.cycles!, 0) / own / 1000 : undefined, fast: own ? told.reduce((s, c) => s + (c.fast ?? 0), 0) / own : undefined, instructions: own ? told.reduce((s, c) => s + (c.instructions ?? 0), 0) : undefined,
    few: { us: few.filter(Boolean).length * w, none: none.filter(Boolean).length * w, /** Threads were ready then, and the machine had no core for them. */ kept: idle.filter((x, i) => x && !none[i]).length * w, ran: [...ran].sort((x, y) => y[1] - x[1]), waited: [...waited].sort((x, y) => y[1] - x[1]) },
    /** CPU time of programs that have no recorder. */ unseen: Math.max(0, tops.reduce((s, c) => s + c.kids! - inside(c), 0)), crews: crews(a, all), services: rec.meta.services ?? [] };
}
export type CoresUse = ReturnType<typeof read>;
const cache = new WeakMap<Recording, CoresUse>();
/** Nothing in a recording from before the processes told their CPU time. */
export function coresUse(a: Analysis): CoresUse | undefined { if (!a.rec.cores?.some(c => c.t.length > 1)) return; let u = cache.get(a.rec); if (!u) cache.set(a.rec, u = read(a)); return u; }

/* ---------- in words ---------- */
const few = (x: number) => x < 9.95 ? x.toFixed(1) : `${Math.round(x)}`, pct = (x: number) => `${Math.round(x * 100)}%`;
const word = (c: Cause) => CAUSE_TEXT[c];
export const headText = (u: CoresUse) => `${few(u.mean)} busy on average and ${few(u.most)} at the most${u.of ? `, of ${u.of.all}${u.of.fast ? ` (${u.of.fast} fast, ${u.of.all - u.of.fast} slow)` : ''}` : ''}`;
/** Whether the program did some work side by side. */
export const parallel = (u: CoresUse) => u.most >= FEW;
export function fewText(a: Analysis, u: CoresUse): string {
  const { us, none, kept, ran, waited } = u.few, end = a.rec.meta.end; if (!parallel(u) || us < 0.05 * end) return '';
  const code = ran.filter(x => x[1] >= 0.05 * us).slice(0, 3).map(([f, t]) => `${f} ${ms(t)}`), full = kept >= 0.05 * us ? `no free core ${ms(kept)}` : '', idle = none >= 0.05 * us ? `nothing ${ms(none)}${waited.length ? ` (processes waited for: ${waited.slice(0, 2).map(x => word(x[0])).join(', ')})` : ''}` : '';
  return `One core or less for ${ms(us)}, ${pct(us / end)} of the time. Then ran: ${[...code, full, idle].filter(Boolean).join(', ') || 'not known'}`;
}
export const readyText = (u: CoresUse) => u.ready !== undefined && u.ready >= 0.05 * u.cpu && u.ready >= 20_000 ? `Ready, but with no free core: ${ms(u.ready)} over all threads, beside ${ms(u.cpu)} on a core` : '';
/** Where the time of the places went: as many as were there at once, for as long as one was there. */
export function crewParts(c: Crew): { kind: 'ran' | 'core' | 'wait' | 'empty'; what: string; us: Us }[] {
  // The wait for a core is of all threads, also of the one of the recorder, so it can be longer than the process had no core.
  const all = c.most * c.span, ran = Math.min(c.cpu, c.wall), core = Math.min(c.ready ?? 0, c.wall - ran), rest = c.wall - ran - core, named = c.waits.slice(0, 2).map(x => word(x[0]));
  return [{ kind: 'ran' as const, what: 'ran', us: ran }, { kind: 'core' as const, what: 'no free core', us: core }, { kind: 'wait' as const, what: `waited${named.length ? ` for ${named.join(' and ')}` : ''}`, us: rest }, { kind: 'empty' as const, what: `fewer than ${c.most} there`, us: Math.max(0, all - c.wall) }].filter(p => p.us >= 0.005 * all);
}
export const crewAt = (c: Crew) => c.most > 1 ? `${c.most} at once at the most, for ${ms(c.span)}` : `one at a time, for ${ms(c.span)}`;
const brief = (s: string) => s.length > 60 ? `${s.slice(0, 59)}…` : s;
export const crewText = (c: Crew) => `${c.roots.length} × ${brief(c.name)}: ${crewAt(c)}. ${c.wide ? `They had ${few(c.cpu / c.span)} cores on average` : `Of that: ${crewParts(c).map(p => `${p.what} ${pct(p.us / (c.most * c.span))}`).join(', ')}`}`;
export const speedText = (u: CoresUse) => u.ghz ? `The cores ran at ${u.ghz.toFixed(1)} GHz on average${u.fast !== undefined && u.of?.fast ? `, ${pct(u.fast)} of the CPU time on fast ones` : ''}. A core is slower when more of them work` : '';
export const othersText = (u: CoresUse) => [u.others !== undefined && u.others >= 0.5 ? `Other programs on the machine had ${few(u.others)} cores` : '', u.services.length ? `${u.others !== undefined && u.others >= 0.5 ? 'of' : 'Cores of'} the services of the system: ${u.services.slice(0, 3).map(s => `${s.name} ${few(s.cores)}`).join(', ')}. That can be work for this program or for another` : ''].filter(Boolean).join('; ');
export const unseenText = (u: CoresUse) => u.unseen >= 0.05 * u.cpu && u.unseen >= 50_000 ? `Programs without a recorder had ${ms(u.unseen)} of CPU more, which is not in these numbers` : '';
