/** Where the CPU time of a whole recording is, in every kind of code: the user's, a library's and the runtime's.
 *  `whole` names only the user's functions, so a program that works in a library got no line at all.
 *  Each number is a sum of samples. Nothing here says what a change saves. */
import { fnName, frameText, offCpu, recorderIn, type Graph } from './graph.ts';
import type { Frame, Id, Recording, Us } from '../recording.ts';

export type HotRow = {
  /** How far below the first row. A row is under the nearest row above it with a smaller depth. */ depth: number;
  /** Such as `checkSourceFile (_tsc.js:88612)`, or words for work of Node itself, such as LOADING. */ where: string; /** The function. -1 for words. */ frame: Id; file: string; line: number; kind: Frame['kind'];
  /** The package of a library, 'runtime' for Node or Python itself, '' for the user's code. */ pack: string;
  /** The time in this function and in what it calls. */ us: Us; wasmUs: Us; share: number; /** The part in the function alone. */ self: Us;
};
export type HotSelf = { where: string; frame: Id; file: string; line: number; pack: string; us: Us; share: number; /** The caller with the most of that time. '' when it has none. */ from: string };
export type Hot = {
  /** The CPU time in the samples. `gc` and `runtime` are parts of it with no function. */ sampled: Us; gc: Us; runtime: Us;
  /** The part in which Node found, read, compiled or changed the code of a module. */ loading: Us;
  /** The recorder's own work. It is in no other number here. Absent when the recording does not tell it. */ recorder?: Us;
  /** Samples of native threads, which are in no other number here: in a call that waits they are not CPU time, and nothing here tells them apart yet. */ native: Us;
  /** What the program runs on: Node, Python, or both. */ runsOn: string;
  /** The least part of `sampled` that a row has. */ floor: number;
  rows: HotRow[]; self: HotSelf[];
  /** By the code that ran, not by who called it. '' is the user's code. */ packs: { name: string; us: Us; share: number }[];
};

/** The recorder itself, and the hooks of Node that run only because the recorder asked for them. Python's recorder leaves its frames in the samples. */
const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$|^node:internal\/async_hooks$/;
const LOADER = /^node:internal\/(modules\/|deps\/amaro|bootstrap\/realm)/, TYPE_FILES = /^node:internal\/(deps\/amaro|modules\/typescript)/, REALM = /^node:internal\/bootstrap\/realm/;
/** Work of Node with functions whose names say nothing to a person. */
const LOADING = "Node's loading of modules", TYPES = "Node's removal of types", BUILTIN = "Node's loading of its own modules", TOP = 'the top-level code of modules', WORDS = [LOADING, TYPES, BUILTIN, TOP];
/** A chain is one row while the next function has this part of the time of its first one. */
const TOGETHER = 0.85, MOST = 10;
/** A function with this part of the time is the program itself: it says nothing about where to look. */
export const WHOLE = 0.9;

export const wasm = (f: Pick<Frame, 'file'>) => f.file.startsWith('wasm://');
export const packOf = (f: Frame): string => wasm(f) ? 'WebAssembly' : f.kind === 'own' ? '' : f.kind === 'sys' ? 'runtime' : (f.file.match(/.*(?:node_modules|site-packages)\/((?:@[^/]+\/)?[^/]+)\//)?.[1] ?? 'library');

/** `at`: a frame, or -1 less the place in WORDS. */
type Tree = { at: number; us: Us; wasmUs: Us; self: Us; kids: Map<number, Tree> };
const word = (w: string) => -1 - WORDS.indexOf(w);

/** A blocked thread and the recorder's own work do not consume program CPU.
 * Keep the program's callback when a recorder hook passes the call on to it. */
export function cpuStack(rec: Recording, stack: Id): Id[] | undefined {
  if (offCpu(rec, stack)) return;
  const all = rec.stacks[stack] ?? [], hook = (i: Id) => RECORDER.test(rec.frames[i].file);
  const cut = all.findLastIndex(hook);
  if (cut < 0) return all;
  if (all.slice(cut + 1).some(i => rec.frames[i].kind !== 'sys')) return all.filter(i => !hook(i));
}

/** A stretch of time, such as the code of one request, and the threads in which to look. No threads: all. */
export type Where = { threads?: Id[]; t0: Us; t1: Us };
/** `only`: the part of each sample that lies there. */
export function hot(g: Graph, only?: Where): Hot {
  const { rec } = g, first = new Map<string, Id>(), python = rec.threads.map(t => t.runtime === 'python'), isNative = rec.threads.map(t => t.runtime === 'native');
  // One place for a function: Node writes a file as a path, and after an await as an address. Python's samples have the line that ran, so there the line
  // is no part of the place, but a function with no name of its own, such as `main.<locals>.<genexpr>`, has the line where it begins.
  const same = (i: Id, py: boolean) => { const f = rec.frames[i], k = `${f.name}\n${f.file.replace(/^(async )?(file:\/\/)?/, '')}${!py ? `\n${f.line}` : /<\w+>$/.test(f.name) ? `\n${f.def ?? f.line}` : ''}`; let x = first.get(k); if (x === undefined) first.set(k, x = i); return x; };
  const sys = (i: Id) => rec.frames[i].kind === 'sys', file = (i: Id) => rec.frames[i].file;
  /** The stack as a person reads it. A frame of the runtime between two functions of the program only passes the call on, so it goes. What the runtime does itself stays, and loading a module is one thing. */
  const seen = new Map<string, number[]>();
  const read = (st: Id[], py: boolean): number[] => {
    // V8 calls the code of an ES module `evaluate`, with no file. A function of the program can have that name too, and then it has a file.
    const starts = (i: Id, k: number) => sys(i) && rec.frames[i].name === 'evaluate' && !file(i) && k > 0 && LOADER.test(file(st[k - 1]));
    const out: number[] = [], last = st.findLastIndex(i => !sys(i)), from = Math.max(last, st.findLastIndex(starts)) + 1;
    st.slice(0, from).forEach((i, k) => { if (starts(i, k)) out.push(word(TOP)); else if (!sys(i)) out.push(same(i, py)); });
    const tail = st.slice(from).map(file), k = tail.findIndex(f => LOADER.test(f)), load = k < 0 ? [] : tail.slice(k);
    for (const i of st.slice(from, k < 0 ? undefined : from + k)) out.push(same(i, py));
    const what = load.some(f => TYPE_FILES.test(f)) ? TYPES : load.some(f => REALM.test(f)) ? BUILTIN : '';
    if (load.some(f => LOADER.test(f) && !TYPE_FILES.test(f) && !REALM.test(f))) out.push(word(LOADING));
    if (what) out.push(word(what));
    // A loader can run WebAssembly itself. Keep its leaf for exclusive time.
    if (load.length && wasm(rec.frames[st.at(-1)!])) out.push(same(st.at(-1)!, py));
    return out;
  };
  const root: Tree = { at: NaN, us: 0, wasmUs: 0, self: 0, kids: new Map() }, own = new Map<number, { us: Us; from: Map<number, Us> }>(), packs = new Map<string, Us>();
  let sampled = 0, gc = 0, runtime = 0, loading = 0, native = 0;
  for (const s of rec.samples) {
    const us = !only ? s.us : only.threads && !only.threads.includes(s.thread) ? 0 : Math.min(s.t, only.t1) - Math.max(s.t - s.us, only.t0);
    if (us <= 0) continue;
    if (isNative[s.thread]) { if (!offCpu(rec, s.stack)) native += us; continue; }
    const st = cpuStack(rec, s.stack); if (!st) continue;
    const leaf = rec.frames[st[st.length - 1]], py = python[s.thread];
    sampled += us;
    if (!leaf || leaf.name === '(program)') { runtime += us; continue; }
    if (leaf.name === '(garbage collector)') { gc += us; continue; }
    const key = `${s.stack}|${py}`; let path = seen.get(key); if (!path) seen.set(key, path = read(st, py));
    let n = root; n.us += us;
    for (const k of path) { let c = n.kids.get(k); if (!c) n.kids.set(k, c = { at: k, us: 0, wasmUs: 0, self: 0, kids: new Map() }); c.us += us; n = c; if (wasm(leaf)) n.wasmUs += us; }
    n.self += us; if (path.some(i => i < 0 && i !== word(TOP))) loading += us;
    const e = own.get(n.at) ?? { us: 0, from: new Map() }, up = path.length > 1 ? path[path.length - 2] : NaN; e.us += us; own.set(n.at, e); e.from.set(up, (e.from.get(up) ?? 0) + us);
    packs.set(packOf(leaf), (packs.get(packOf(leaf)) ?? 0) + us);
  }
  const place = (at: number) => { const f = rec.frames[at]; return at < 0 ? { where: WORDS[-1 - at], frame: -1, file: '', line: 0, kind: 'sys' as const, pack: 'runtime' } : { where: /^\(?anonymous\)?$|^$/.test(f.name) ? fnName(rec, at) : frameText(rec, at), frame: at, file: f.file, line: f.line, kind: f.kind, pack: packOf(f) }; };
  const program = (at: number) => at >= 0 && !sys(at), most = (n: Tree) => { let m: Tree | undefined; for (const c of n.kids.values()) if (!m || c.us > m.us) m = c; return m; };
  type Row = { at: number; us: Us; wasmUs: Us; self: Us; under: Tree[] };
  /** The rows for these parts of the tree. No time is in two of them. */
  const open = (list: Iterable<Tree>, above: number[], into = new Map<number, Row>()) => {
    for (const k of list) {
      // The chain of calls in which the time stays together. The row has the deepest function of it that is not the runtime's, and only the time in that one. What the others of the chain call beside it gets rows next to it.
      const chain = [k]; for (let c = most(k); c && c.us >= TOGETHER * k.us; c = most(c)) chain.push(c);
      let i = chain.findLastIndex(c => program(c.at)); if (i < 0) i = chain.length - 1;
      i = chain.findIndex(c => c.at === chain[i].at); // of a function that calls itself, the first call: a later one has less of its time
      // Keep the application call above a WebAssembly bridge visible even when all its time goes through one wrapper.
      if (k.wasmUs > k.us / 2) {
        const caller = chain.findLastIndex(c => c.at >= 0 && rec.frames[c.at].kind === 'own' && !wasm(rec.frames[c.at]));
        if (caller >= 0) i = caller;
      }
      const n = chain[i]; for (let j = 0; j < i; j++) open([...chain[j].kids.values()].filter(c => c !== chain[j + 1]), above, into);
      // A function that calls itself is one row: the row of its first call. What is under a later call is listed under that row.
      if (above.includes(n.at)) { open(n.kids.values(), above, into); continue; }
      const r = into.get(n.at); if (r) { r.us += n.us; r.wasmUs += n.wasmUs; r.self += n.self; r.under.push(...n.kids.values()); } else into.set(n.at, { at: n.at, us: n.us, wasmUs: n.wasmUs, self: n.self, under: [...n.kids.values()] });
    }
    return into;
  };
  const rows = (floor: number): HotRow[] => {
    const l: HotRow[] = [];
    const walk = (list: Iterable<Tree>, depth: number, above: number[]) => {
      for (const r of [...open(list, above).values()].filter(r => r.us >= floor * sampled).sort((a, b) => b.us - a.us)) { l.push({ depth, ...place(r.at), us: r.us, wasmUs: r.wasmUs, share: r.us / sampled, self: r.self }); walk(r.under, depth + 1, [...above, r.at]); }
    };
    walk(root.kids.values(), 0, []); return l;
  };
  let floor = 0.1, list = rows(floor); while (list.length > MOST) list = rows(floor *= 1.25);
  const self = [...own].sort((a, b) => b[1].us - a[1].us).slice(0, 5).map(([at, e]) => {
    const { where, frame, file, line, pack } = place(at), from = [...e.from].reduce((a, b) => b[1] > a[1] ? b : a)[0];
    return { where, frame, file, line, pack, us: e.us, share: e.us / sampled, from: Number.isNaN(from) ? '' : place(from).where };
  });
  // Its samples, and the collections that it caused.
  const from = only?.t0 ?? -Infinity, to = only?.t1 ?? Infinity, looked = (i: Id) => !only?.threads || only.threads.includes(i);
  const recorder = rec.meta.apart && rec.threads.reduce((a, _, i) => looked(i) ? a + recorderIn(rec, i, from, to) : a, 0) + rec.pauses.reduce((a, p) => p.ours && looked(p.thread) ? a + Math.max(0, Math.min(p.t1, to) - Math.max(p.t0, from)) : a, 0);
  const runsOn = !python.includes(true) ? 'Node' : python.every(p => p) ? 'Python' : 'Node or Python';
  return { sampled, gc, runtime, loading, ...(recorder === undefined ? {} : { recorder }), native, runsOn, floor, rows: list, self, packs: [...packs].map(([name, us]) => ({ name, us, share: us / sampled })).sort((a, b) => b.us - a.us) };
}

/** Where a thread waited the longest in a call that blocks it, such as a command that the program waits for. The ledger has that time in the program's own code. */
export function blocked({ rec }: Graph, thread: Id, t0: Us, t1: Us): { where: string; us: Us } | undefined {
  const sums = new Map<string, Us>(); let most: { where: string; us: Us } | undefined;
  for (const s of rec.samples) {
    const us = s.thread === thread && offCpu(rec, s.stack) ? Math.min(s.t, t1) - Math.max(s.t - s.us, t0) : 0, at = us > 0 ? rec.stacks[s.stack].findLast(i => rec.frames[i].kind !== 'sys' && !RECORDER.test(rec.frames[i].file)) : undefined; if (at === undefined) continue;
    const where = /^\(?anonymous\)?$|^$/.test(rec.frames[at].name) ? fnName(rec, at) : frameText(rec, at), sum = (sums.get(where) ?? 0) + us; sums.set(where, sum); if (!most || sum > most.us) most = { where, us: sum };
  }
  return most;
}

/** Whether there is enough to show: a millisecond of samples, and one row. */
export const shows = (h: Hot) => h.sampled >= 1000 && h.rows.length > 0;
/** By the code that ran: what has 5% or more, at most four kinds and garbage collection. */
export const kinds = (h: Hot): { text: string; share: number }[] => [...h.packs.filter(p => p.share >= 0.05).slice(0, 4).map(p => ({ text: p.name === 'runtime' ? `${h.runsOn} itself` : p.name || 'your code', share: p.share })), ...(h.gc >= 0.05 * h.sampled ? [{ text: 'garbage collection', share: h.gc / h.sampled }] : [])];
/** The package to write beside each row: not when the row above has the same, and not beside words, which say it already. */
export const tags = (h: Hot): string[] => { const all = h.rows.map(r => r.frame < 0 ? '' : r.pack); return all.map((t, i) => t === all[i - 1] ? '' : t); };
/** What to do about a place where the time is. */
export const advice = (r: HotRow) => r.where === LOADING || r.where === BUILTIN ? `Load fewer modules, or load some only when they are needed. ${r.where} has ${Math.round(100 * r.share)}% of the CPU time.` : r.where === TYPES ? `Run JavaScript that is compiled before. ${TYPES} has ${Math.round(100 * r.share)}% of the CPU time.` : `Start in ${r.where}.`;

const under = (h: Hot, i: number) => { const out: number[] = []; for (let k = i + 1; k < h.rows.length && h.rows[k].depth > (i < 0 ? -1 : h.rows[i].depth); k++) if (h.rows[k].depth === (i < 0 ? 0 : h.rows[i].depth + 1)) out.push(k); return out; };
/** A row that is the program itself, or only the start of its modules, says nothing about where to look when other rows divide it. */
const splits = (h: Hot, i: number) => under(h, i).length > 0 && (h.rows[i].share >= WHOLE || h.rows[i].where === TOP);
/** The narrowest place that still has half of the CPU time: where to start reading. Absent when the time splits above it. */
export function start(h: Hot): HotRow | undefined {
  let i = -1; for (let k: number | undefined; (k = under(h, i).find(k => h.rows[k].share >= 0.5)) !== undefined;) i = k;
  // The bridge can have half the samples even when no single module function does.
  if (i >= 0 && (wasm(h.rows[i]) || (h.rows[i].kind === 'lib' && h.rows[i].wasmUs > h.rows[i].us / 2))) {
    let depth = h.rows[i].depth;
    for (let j = i - 1; j >= 0; j--) {
      const r = h.rows[j];
      if (r.depth >= depth) continue;
      depth = r.depth;
      if (r.kind === 'own' && !wasm(r)) return r;
    }
    if (wasm(h.rows[i])) return undefined;
  }
  return i < 0 || splits(h, i) ? undefined : h.rows[i];
}
/** With no place to start: the largest parts, at most three. */
export function parts(h: Hot): HotRow[] {
  const open = (i: number): number[] => i < 0 || splits(h, i) ? under(h, i).flatMap(open) : [i];
  return open(-1).map(i => h.rows[i]).sort((a, b) => b.us - a.us).slice(0, 3);
}
