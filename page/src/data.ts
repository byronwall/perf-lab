/** The recording, its analysis and what is in scope. Everything here comes from the engine; this file only filters and adds up. */
import { createMemo, createRoot, createSignal } from 'solid-js';
import { analyze, fnName as nameOf, site, CAUSES, ms, type Analysis, type Cause, type Change, type Cohort, type Finding, type Ledger, type Seg } from '../../src/engine/index.ts';
import type { Frame, Id } from '../../src/recording.ts';
import { RECORDER } from '../../src/memory.ts';
import type { PageData } from './shape.ts';
import type { Answer, Ask } from './worker.ts';
import { GROUP_OF, GROUPS, type Group } from './look.ts';
import { at, pair } from './state.ts';
import ReplayWorker from './worker.ts?worker&inline';

export let data: PageData;
export let a: Analysis;
let calls = new Map<string, string>();
export let main: Uint8Array;
let worker: Worker | undefined;

export function start(d: PageData, bytes: Uint8Array<ArrayBuffer>) {
  data = d; calls = callsOf(d); for (const x of d.compare?.result.lost ?? []) for (const f of x.found) if (f) f.title = tidy(f.title); for (const f of d.findings) { const t = f.change?.map(targetOf)[0]; if (t?.fn !== undefined) f.title = f.title.replace(/\(anonymous\)(?! \()/, fnName(t.fn)); f.title = tidy(f.title); f.how = tidy(f.how); f.limits = tidy(f.limits); f.next = tidy(f.next); f.saving.text = tidy(f.saving.text); for (const e of f.evidence) e.text = tidy(e.text); }
  a = analyze(d.rec);
  main = Uint8Array.from(a.ledgers(), L => GROUPS.indexOf(mainGroup(L.totals)));
  S = makeScope();
  // After the first picture: the worker reads the recording too, and would slow it down.
  requestAnimationFrame(() => setTimeout(() => startWorker(bytes)));
}
function startWorker(bytes: Uint8Array<ArrayBuffer>) {
  try {
    worker = new ReplayWorker();
    worker.onmessage = (e: MessageEvent<Answer>) => { const w = waiting; waiting = undefined; w?.done(e.data); next(); };
    worker.onerror = e => { console.error(e.message); worker = undefined; setStuck(true); };
    worker.postMessage(bytes, [bytes.buffer]); next();
  } catch (e) { console.error(e); setStuck(true); }
}
/** True when the browser does not let the page start a worker: replays then stay empty, and the page says so. */
export const [stuck, setStuck] = createSignal(false);

/** What a change is about: a speed-up, or code that leaves the loop. */
export const targetOf = (c: Change): { root?: Id; fn?: Id } | undefined => 'speed' in c ? c.speed as { root?: Id; fn?: Id } : 'away' in c ? (c as { away: { root?: Id; fn?: Id } }).away : undefined;

/** Made at first use and kept. */
export function once<T>(f: () => T) { let v: T | undefined; return () => v ??= f(); }
/** A memo made at first use, that outlives the part which reads it first. */
export function later<T>(f: () => T, equals?: (x: T, y: T) => boolean): () => T { let m: (() => T) | undefined; return () => (m ??= createRoot(() => createMemo(f, undefined, equals ? { equals } : undefined)))(); }

/* ---------- words ---------- */
/** A request of a server, a click in a page, a job, or a step of a command: the page calls each one an event. */
export const noun = (n = 2) => n === 1 ? 'event' : 'events';
export const count = (n: number) => n.toLocaleString('en-US');
export const many = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
export const pct = (x: number) => x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`;
export const elapsed = (i: Id) => { const r = data.rec.roots[i]; return (r.t1 < 0 ? data.rec.meta.end : r.t1) - r.t0; };
export { ms };
/** A thread by name, with the process when another thread has the same name. */
export const threadName = (i: Id) => { const t = data.rec.threads[i]; return !t ? '' : data.rec.threads.some((x, j) => j !== i && x.name === t.name && x.pid === t.pid) ? `${t.name} ${data.rec.threads.slice(0, i + 1).filter(x => x.name === t.name).length}` : data.rec.threads.some((x, j) => j !== i && x.name === t.name) ? `${t.name} ${t.pid}` : t.name; };

/* ---------- commands ---------- */
/** A command line without `env` and assignments. */
export const program = (t: string) => t.replace(/^(?:\S*\/)?env\s+(?=\S)/, '').replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '');
/** What to call a command in a sentence: the program and its first word, such as `git hash-object`. */
export function shortCmd(t: string): string {
  const w = program(t).match(/"[^"]*"|'[^']*'|\S+/g) ?? []; let i = 1; while (w[i]?.startsWith('-')) i += /^-[Cc]$/.test(w[i]) ? 2 : 1;
  const bare = (x = '') => x.split('/').pop()!, next = bare(w[i]); return next && next.length <= 24 && !/["'\s]/.test(next) ? `${bare(w[0])} ${next}` : bare(w[0]) || t;
}
/** Every command line of the recording, whole and as the engine shortens it, with its name. */
function callsOf(d: PageData): Map<string, string> {
  const all = new Set<string>(), out = new Map<string, string>(); for (const n of d.rec.nodes) if (n.io?.kind === 'child' && n.io.detail) all.add(n.io.detail);
  for (const t of all) { const s = shortCmd(t); if (s === t) continue; out.set(t, s); if (t.length > 80) out.set(`${t.slice(0, 45)} … ${t.slice(-30)}`, s); if (t.length > 120) out.set(`${t.slice(0, 70)} … ${t.slice(-45)}`, s); } return out;
}
const short = (t: string) => { if (!calls.size || !t.includes(' ')) return t; const s = calls.get(t); if (s) return s; for (const [k, v] of calls) if (t.includes(k)) t = t.replaceAll(k, v); return t; };
/** What an I/O call asked for, in a few words. */
export const callName = (io?: { detail: string }) => io ? calls.get(io.detail) ?? io.detail : '';

/* ---------- places in the code ---------- */
export const isOwn = (f: Frame) => f.kind === 'own' && !RECORDER.test(f.file) && !f.file.startsWith('async node:');
/** The place that made a node: the innermost frame of the user's own code. -1 when there is none. */
export const placeOf = (stack: Id): Id => { const f = site(data.rec, stack); return f >= 0 && isOwn(data.rec.frames[f]) ? f : -1; };
export const fileOf = (f: { file: string }) => (f.file.split('/').pop() ?? '').replace(/^\((.*)\)$/, '$1');
/** The engine's name, so that the page and the command line say the same. A function with no name is called by its place. */
export const fnName = (f: Id): string => nameOf(data.rec, f);
const byPlace = (f: Id) => fnName(f).startsWith('the function at ');
/** For a narrow place: the place is the part that must not be cut. */
export const brief = (n: string) => n.replace('the function at ', '');
/** What to write beside the name: the place, or, when the name is the place, what the function is given to. */
export const beside = (f: Id): string => { const x = data.rec.frames[f]; return !x ? '' : byPlace(f) ? data.names[f] ?? '' : x.line > 0 ? `${fileOf(x)}:${x.line}` : fileOf(x); };
export const fnText = (f: Id): string => { const x = data.rec.frames[f]; return !x ? '' : x.file && x.line > 0 && !byPlace(f) ? `${fnName(f)} (${fileOf(x)}:${x.line})` : fnName(f); };
/** The engine's words with each "(anonymous) (file:line)" named. */
export function named(t: string): string {
  return !t.includes('anonymous') ? t : t.replace(/(^|[ (])\(?anonymous\)?((?: → [^ ]+)?) \(([^\s()]+:\d+)\)/g, '$1the function at $3$2');
}
export const linesAt = (f: { file: string; line: number }, around = 6) => {
  const s = data.sources[f.file]?.find(s => s.from <= f.line && f.line < s.from + s.lines.length);
  if (!s) return undefined;
  const from = Math.max(s.from, f.line - around), to = Math.min(s.from + s.lines.length - 1, f.line + around);
  return { from, lines: s.lines.slice(from - s.from, to - s.from + 1) };
};

/* ---------- causes ---------- */
export type Totals = Partial<Record<Cause, number>>;
export const sum = (t: Totals) => { let s = 0; for (const c in t) s += t[c as Cause]!; return s; };
export function topGroup(t: Totals): Group {
  const g: Record<Group, number> = { work: 0, blocked: 0, held: 0, outside: 0, unknown: 0 };
  for (const c in t) g[GROUP_OF[c as Cause]] += t[c as Cause]!;
  return GROUPS.reduce((x, y) => g[y] > g[x] ? y : x);
}
/** The color of a request: a queue or a holder first when it took over a quarter of the time. Else the largest group. */
export function mainGroup(t: Totals): Group {
  let blocked = 0, held = 0, all = 0; for (const c in t) { const us = t[c as Cause]!, g = GROUP_OF[c as Cause]; all += us; if (g === 'blocked') blocked += us; else if (g === 'held') held += us; }
  return Math.max(blocked, held) > all * 0.25 ? blocked >= held ? 'blocked' : 'held' : topGroup(t);
}
/** Causes in the fixed order of the groups, largest first in a group. */
export const ordered = (t: Totals): Cause[] => CAUSES.filter(c => t[c]).sort((x, y) => GROUPS.indexOf(GROUP_OF[x]) - GROUPS.indexOf(GROUP_OF[y]) || t[y]! - t[x]!);
export const addTotals = (into: Totals, t: Totals) => { for (const c in t) into[c as Cause] = (into[c as Cause] ?? 0) + t[c as Cause]!; return into; };
/** Who or what a segment waited for, in words. A type name of the runtime, such as FILEHANDLECLOSEREQ, says nothing. */
export const culprit = (s: Seg) => { const t = a.culprit(s); return /^[A-Z]{5,}$/.test(t) ? '' : tidy(t); };
/** The engine writes root ids as #r12, and calls them roots. */
export const tidy = (t: string) => named(short(t)).replace(/#r(\d+)/g, '#$1').replace(/\broots\b/g, noun()).replace(/\broot\b(?! \d|\()/g, noun(1)).replace(/\b([Rr])equest(s?)\b(?=[ .,:;]|$)/g, (_, r, s) => `${r === 'R' ? 'E' : 'e'}vent${s}`);
/** The root that a segment blames, or -1. */
export const blamed = (s: Seg): Id => s.via ? s.via.root : s.cause === 'queued' || s.cause === 'self' || s.by.resource >= 0 ? s.by.root : -1;

/* ---------- scope: the time zoom and the name filter ---------- */
export type Scope = { ids: Id[]; has: Uint8Array; range?: [number, number]; kind?: string };
export const quantile = (sorted: ArrayLike<number>, p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : 0;
const makeScope = () => createRoot(() => {
  const range = createMemo(() => pair('t'), undefined, { equals: (x, y) => String(x) === String(y) });
  const scope = createMemo((): Scope => {
    const { roots, meta } = data.rec, r = range(), kind = at('k'), has = new Uint8Array(roots.length), ids: Id[] = [];
    roots.forEach((x, i) => { if (kind !== undefined && x.name !== kind || r && (x.t0 > r[1] || (x.t1 < 0 ? meta.end : x.t1) < r[0])) return; has[i] = 1; ids.push(i); });
    return { ids, has, range: r, kind };
  });
  const finding = createMemo(() => { const id = at('f'); return id === undefined ? undefined : data.findings.find(f => f.id === id); });
  return { scope, finding };
});
/** Made by start(): its memos read the recording. */
export let S: ReturnType<typeof makeScope>;

/* ---------- replays, one at a time in the worker ---------- */
type Job = { ask: Ask; done: (x: Answer) => void; rank: number };
let jobs: Job[] = [], waiting: Job | undefined, serial = 0;
const kept = new Map<string, Promise<Answer>>();
function next() {
  if (waiting || !worker || !jobs.length) return;
  jobs.sort((x, y) => y.rank - x.rank || x.ask.id - y.ask.id);
  waiting = jobs.shift()!; worker.postMessage(waiting.ask);
}
/** rank: a higher one goes first. `only`: drops the waiting jobs of the same name, so that a slider does not make a queue. */
export function replay(changes: Change[], o: { limits?: Id[]; after?: Id; code?: Id; rank?: number; only?: string } = {}): Promise<Answer> {
  const key = JSON.stringify([changes, o.limits, o.after, o.code], (_, v) => v === Infinity ? 'inf' : v);
  const had = kept.get(key);
  if (had) { const j = jobs.find(j => (j as Job & { key?: string }).key === key); if (j) j.rank = Math.max(j.rank, o.rank ?? 0); return had; }
  if (o.only) { for (const j of jobs) if ((j as Job & { only?: string }).only === o.only) kept.delete((j as Job & { key?: string }).key!); jobs = jobs.filter(j => (j as Job & { only?: string }).only !== o.only); }
  const p = new Promise<Answer>(done => jobs.push({ ask: { id: serial++, changes, limits: o.limits, after: o.after, code: o.code }, done, rank: o.rank ?? 0, key, only: o.only } as Job));
  if (kept.size > 80) kept.delete(kept.keys().next().value!);
  kept.set(key, p); next();
  return p;
}
export type { Answer, Cause, Finding, Ledger, Seg, Change, Cohort };
