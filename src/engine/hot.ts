/** Where the CPU time of a whole recording is, in every kind of code: the user's, a library's and the runtime's.
 *  `whole` names only the user's functions, so a program that works in a library got no line at all.
 *  Each number is a sum of samples. Nothing here says what a change saves. */
import { frameText, offCpu, type Graph } from './graph.ts';
import type { Frame, Id, Us } from '../recording.ts';

export type HotRow = {
  /** How far below the first row. A row is under the nearest row above it with a smaller depth. */ depth: number;
  /** Such as `checkSourceFile (_tsc.js:88612)`. */ where: string; file: string; line: number; kind: Frame['kind'];
  /** The package of a library, 'runtime' for Node or Python itself, '' for the user's code. */ pack: string;
  /** The time in this function and in what it calls. */ us: Us; share: number;
  /** The time in the functions of the row itself: from the first function of its chain to the one that names it. */ self: Us;
};
export type HotSelf = { where: string; file: string; line: number; pack: string; us: Us; share: number; /** The caller with the most of that time. '' when it has none. */ from: string };
export type Hot = {
  /** The CPU time in the samples. `gc` and `runtime` are parts of it with no function of the program. */ sampled: Us; gc: Us; runtime: Us;
  /** The part in which Node read, compiled or changed the code of a module. */ loading: Us;
  /** The least part of `sampled` that a row has. */ floor: number;
  rows: HotRow[]; self: HotSelf[];
  /** By the code that ran, not by who called it. '' is the user's code. */ packs: { name: string; us: Us; share: number }[];
};

/** The recorder itself, and the hooks of Node that run only because the recorder asked for them. */
const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$|^node:internal\/async_hooks$/;
const LOADER = /^node:internal\/(modules\/|deps\/amaro|bootstrap\/realm|vm)|^wasm:/;
/** A chain is one row while the next function has this part of the time of its first one. */
const TOGETHER = 0.85, MOST = 10;

export const packOf = (f: Frame): string => f.kind === 'own' ? '' : f.kind === 'sys' ? 'runtime' : (f.file.match(/.*(?:node_modules|site-packages)\/((?:@[^/]+\/)?[^/]+)\//)?.[1] ?? 'library');

type Tree = { at: Id; us: Us; self: Us; kids: Map<Id, Tree> };

/** `only`: one thread in one stretch of time, such as the code of one request. A sample counts when it ends in the stretch. */
export function hot(g: Graph, only?: { thread: Id; t0: Us; t1: Us }): Hot {
  // A native thread is left out: its samples in a call that waits are not CPU time, and nothing here tells them apart yet.
  const { rec } = g, first = new Map<string, Id>(), python = rec.threads.map(t => t.runtime === 'python'), native = rec.threads.map(t => t.runtime === 'native');
  // One place for a function: Node writes a file as a path, and after an await as an address. Python's samples have the line that ran.
  const same = (i: Id, py: boolean) => { const f = rec.frames[i], k = `${f.name}\n${f.file.replace(/^(async )?(file:\/\/)?/, '')}${py ? '' : `\n${f.line}`}`; let x = first.get(k); if (x === undefined) first.set(k, x = i); return x; };
  const root: Tree = { at: -1, us: 0, self: 0, kids: new Map() }, own = new Map<Id, { us: Us; from: Map<Id, Us> }>(), packs = new Map<string, Us>();
  let sampled = 0, gc = 0, runtime = 0, loading = 0;
  for (const s of rec.samples) {
    if (native[s.thread] || offCpu(rec, s.stack) || (only && (s.thread !== only.thread || s.t <= only.t0 || s.t > only.t1))) continue;
    const all = rec.stacks[s.stack] ?? [], cut = all.findLastIndex(i => RECORDER.test(rec.frames[i].file));
    // The recorder's own work: no code of the program is above its frame.
    if (cut >= 0 && !all.slice(cut + 1).some(i => rec.frames[i].kind !== 'sys')) continue;
    const st = cut < 0 ? all : all.filter(i => !RECORDER.test(rec.frames[i].file)), leaf = rec.frames[st[st.length - 1]];
    sampled += s.us;
    if (!leaf || leaf.name === '(program)') { runtime += s.us; continue; }
    if (leaf.name === '(garbage collector)') { gc += s.us; continue; }
    for (let i = st.length - 1; i >= 0 && rec.frames[st[i]].kind === 'sys'; i--) if (LOADER.test(rec.frames[st[i]].file)) { loading += s.us; break; }
    const py = python[s.thread]; let n = root; n.us += s.us;
    for (const i of st) { const k = same(i, py); let c = n.kids.get(k); if (!c) n.kids.set(k, c = { at: k, us: 0, self: 0, kids: new Map() }); c.us += s.us; n = c; }
    n.self += s.us;
    const k = n.at, e = own.get(k) ?? { us: 0, from: new Map() }; e.us += s.us; own.set(k, e);
    const up = st.length > 1 ? same(st[st.length - 2], py) : -1; e.from.set(up, (e.from.get(up) ?? 0) + s.us);
    packs.set(packOf(leaf), (packs.get(packOf(leaf)) ?? 0) + s.us);
  }
  const most = (n: Tree) => { let m: Tree | undefined; for (const c of n.kids.values()) if (!m || c.us > m.us) m = c; return m; };
  const cut = (floor: number): HotRow[] => {
    const rows: HotRow[] = [];
    const walk = (n: Tree, depth: number, above: Id[], not?: Tree) => {
      for (const k of [...n.kids.values()].sort((a, b) => b.us - a.us)) {
        if (k.us < floor * sampled) break;
        if (k === not) continue;
        // The chain of calls in which the time stays together. Its name is the deepest function that is not the runtime's.
        const chain = [k]; for (let c = most(k); c && c.us >= TOGETHER * k.us; c = most(c)) chain.push(c);
        const named = chain.findLast(c => rec.frames[c.at].kind !== 'sys') ?? chain[chain.length - 1], f = rec.frames[named.at];
        // A function that calls itself is one row: the row of its first call. What is under a later call is listed under that row.
        // What a function of the chain calls beside the next one is under the row as well.
        const under = (d: number, up: Id[]) => { chain.forEach((c, i) => walk(c, d, up, chain[i + 1])); };
        if (above.includes(named.at)) { under(depth, above); continue; }
        rows.push({ depth, where: frameText(rec, named.at), file: f.file, line: f.line, kind: f.kind, pack: packOf(f), us: named.us, share: named.us / sampled, self: chain.slice(0, chain.indexOf(named) + 1).reduce((a, c) => a + c.self, 0) });
        under(depth + 1, [...above, named.at]);
      }
    };
    walk(root, 0, []); return rows;
  };
  let floor = 0.1, rows = cut(floor); while (rows.length > MOST) rows = cut(floor *= 1.25);
  const self = [...own].sort((a, b) => b[1].us - a[1].us).slice(0, 5).map(([at, e]) => {
    const f = rec.frames[at], from = [...e.from].reduce((a, b) => b[1] > a[1] ? b : a)[0];
    return { where: frameText(rec, at), file: f.file, line: f.line, pack: packOf(f), us: e.us, share: e.us / (sampled || 1), from: from < 0 ? '' : frameText(rec, from) };
  });
  return { sampled, gc, runtime, loading, floor, rows, self: self.filter(x => x.us > 0), packs: [...packs].map(([name, us]) => ({ name, us, share: us / (sampled || 1) })).sort((a, b) => b.us - a.us) };
}

/** The narrowest place that still has half of the CPU time: where to start reading. Absent when no row has half, and when only the
 *  first row has and it is nearly all of the time: that is the program itself, and the time splits under it. */
export function start(h: Hot): HotRow | undefined {
  let at: HotRow | undefined;
  for (const r of h.rows) { if (r.share < 0.5) break; if (!at || r.depth > at.depth) at = r; else break; }
  return at && (at.depth > 0 || at.share < WHOLE) ? at : undefined;
}
/** With no place to start: the largest parts, at most three. They are the rows under the first one when that is the program itself. */
export function parts(h: Hot): HotRow[] {
  const all = h.rows[0]?.share >= WHOLE, end = all ? h.rows.findIndex((r, i) => i > 0 && r.depth === 0) : -1;
  return (all ? h.rows.slice(1, end < 0 ? undefined : end).filter(r => r.depth === 1) : h.rows.filter(r => r.depth === 0)).slice(0, 3);
}
const WHOLE = 0.9;
