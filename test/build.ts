/** Builds small recordings by hand. Times are in milliseconds here and whole microseconds in the recording. */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { TEMPLATE } from '../src/page.ts';
import type { Recording, Node, Id, IoKind } from '../src/recording.ts';

export const ms = (x: number) => Math.round(x * 1000);
export function builder(threads = 1) {
  const rec: Recording = {
    meta: { title: 'test', command: '', date: '', end: 0, machine: '', gaps: [] },
    threads: Array.from({ length: threads }, (_, i) => ({ name: `t${i}`, pid: 1, runtime: 'node' as const, loop: true })),
    roots: [], nodes: [], runs: [], resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], recorder: [], memory: [], allocs: [], kept: [],
  };
  const node = (kind: Node['kind'], root: Id, init: number, creator: Id, more: Partial<Node> = {}): Id =>
    rec.nodes.push({ kind, type: kind, init: ms(init), creator, trigger: -1, root, stack: -1, settled: -1, settler: -1, delay: -1, ...more }) - 1;
  return {
    rec, node,
    root: (name: string, t0: number, t1: number) => rec.roots.push({ kind: 'http', name, t0: ms(t0), t1: t1 < 0 ? -1 : ms(t1), first: -1, last: -1, failed: false, attrs: {}, parent: -1 }) - 1,
    entry: (root: Id, init: number) => node('entry', root, init, -1),
    io: (root: Id, kind: IoKind, init: number, done: number, creator: Id) => node('io', root, init, creator, { io: { kind, detail: '', ...(done >= 0 ? { done: ms(done) } : {}) } }),
    timer: (root: Id, init: number, delay: number, creator: Id) => node('timer', root, init, creator, { delay: ms(delay) }),
    /** A promise, and who settled it when. */
    promise: (root: Id, init: number, creator: Id, settled = -1, settler: Id = -1) => node('reaction', root, init, creator, { settled: settled < 0 ? -1 : ms(settled), settler }),
    reaction: (root: Id, init: number, creator: Id, trigger: Id, more: Partial<Node> = {}) => node('reaction', root, init, creator, { trigger, ...more }),
    settle: (p: Id, t: number, by: Id) => { rec.nodes[p].settled = ms(t); rec.nodes[p].settler = by; },
    run: (n: Id, t0: number, t1: number, thread = 0, turn = -1) => { rec.runs.push({ node: n, thread, t0: ms(t0), t1: ms(t1), turn }); },
    frame: (name: string) => { const f = rec.frames.push({ name, file: 'app.js', line: 1, kind: 'own' }) - 1; return rec.stacks.push([f]) - 1; },
    done: () => {
      rec.runs.sort((a, b) => a.thread - b.thread || a.t0 - b.t0);
      rec.pauses.sort((a, b) => a.thread - b.thread || a.t0 - b.t0);
      rec.meta.end = Math.max(rec.meta.end, ...rec.runs.map(r => r.t1));
      return rec;
    },
  };
}

/** The 100 ms trace of the design's section B. Roots A, B, C on one thread; pool P has room for one. */
export function oracle() {
  const b = builder(), A = b.root('A', 0, 100), B = b.root('B', 10, 50), C = b.root('C', 8, 75);
  b.rec.resources.push({ name: 'P', kind: 'pool', capacity: 1 });
  const a1 = b.entry(A, 0), Q1 = b.io(A, 'net', 2, 30, a1), F1 = b.io(A, 'fs', 2, 12, a1);
  const all = b.promise(A, 2, a1, 53, Q1), a4 = b.reaction(A, 2, a1, all);
  b.rec.holds.push({ resource: 0, root: C, request: ms(9), grant: ms(9), release: ms(75), stack: -1 }, { resource: 0, root: A, request: ms(55), grant: ms(75), release: ms(100), stack: -1 });
  const a5 = b.reaction(A, 55, a4, -1, { hold: 1 }), Q2 = b.io(A, 'db', 76, 96, a5);
  const c1 = b.entry(C, 8), cq = b.io(C, 'db', 9, 74, c1), b1 = b.entry(B, 10);
  b.run(a1, 0, 2); b.run(c1, 8, 10); b.run(b1, 10, 50); b.run(F1, 50, 51); b.run(Q1, 51, 53); b.run(a4, 53, 55);
  b.run(cq, 74, 75); b.run(a5, 75, 76); b.run(Q2, 96, 100);
  Object.assign(b.rec.roots[A], { first: a1, last: Q2 }); Object.assign(b.rec.roots[B], { first: b1, last: b1 }); Object.assign(b.rec.roots[C], { first: c1, last: cq });
  return { rec: b.done(), A, B, C, n: { a1, Q1, F1, all, a4, a5, Q2, c1, cq, b1 } };
}

/** `--page` writes a page only when the page is built, and CI does not build before the tests. */
export function buildPage() {
  const repo = join(import.meta.dirname, '..');
  if (!existsSync(TEMPLATE)) execFileSync(process.execPath, [join(repo, 'node_modules/vite/bin/vite.js'), 'build', 'page'], { cwd: repo, stdio: 'pipe' });
}
