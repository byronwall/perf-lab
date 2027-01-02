/** Processes that a program starts: what they load again before their work, and which of their waits hold up nobody. */
import type { Id, Us } from '../recording.ts';
import { offCpu, type Graph } from './graph.ts';
import type { Ledger } from './ledger.ts';

type Spans = [Us, Us][];
export const union = (l: Spans): Spans => { const o: Spans = []; for (const [a, b] of l.sort((x, y) => x[0] - y[0])) { const e = o.at(-1); if (e && a <= e[1]) e[1] = Math.max(e[1], b); else if (b > a) o.push([a, b]); } return o; };
const both = (x: Spans, y: Spans): Spans => { const o: Spans = []; for (let i = 0, j = 0; i < x.length && j < y.length;) { const a = Math.max(x[i][0], y[j][0]), b = Math.min(x[i][1], y[j][1]); if (b > a) o.push([a, b]); if (x[i][1] < y[j][1]) i++; else j++; } return o; };
/** The times of `l` without those of `cut`. Both are in order. */
export function less(l: Spans, cut: Spans): Spans { if (!cut.length) return l; const gaps: Spans = []; let t = -Infinity; for (const [a, b] of cut) { gaps.push([t, a]); t = b; } gaps.push([t, Infinity]); return both(l, gaps); }
/** How much of a to b is in these times, which are in order. */
export function within(l: Spans, a: Us, b: Us): Us {
  let lo = 0, hi = l.length, us = 0; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m][1] <= a) lo = m + 1; else hi = m; }
  for (; lo < l.length && l[lo][0] < b; lo++) us += Math.min(l[lo][1], b) - Math.max(l[lo][0], a); return us;
}

/** The main file of its parent that a process loaded before its work. */
export type Load = { root: Id; file: string; t0: Us; t1: Us; cpu: Us; /** By the line of the file that was running and what it called: one line can do several things. */ lines: Map<string, { at: number; frame: Id; /** What the line calls. */ calls: Id; imports: boolean; cpu: Us }> };
/** In a stack, where `multiprocessing` runs the main file of the parent: with `spawn` in each new process, and with `forkserver` in the server or in each. */
export function loadsMain(g: Graph, stack: Id): number {
  const { frames } = g.rec; return (g.rec.stacks[stack] ?? []).findIndex(f => (frames[f].name === '_fixup_main_from_path' || frames[f].name === '_fixup_main_from_name') && /multiprocessing[\\/]spawn\.py$/.test(frames[f].file));
}
export function loads(g: Graph, rootOf: (pid: number) => Id | undefined, byRoot: Map<Id, Ledger>): Load[] {
  const { rec } = g, { frames } = rec, by = new Map<Id, Load>(), at = new Map<Id, number>();
  /** Where the main file is in a stack: the code that `runpy` runs. -1 before that, and nothing in a stack with no such load. */
  const main = (stack: Id): number | undefined => { let i = at.get(stack); if (i === undefined) at.set(stack, i = loadsMain(g, stack)); return i < 0 ? undefined : rec.stacks[stack].findIndex((f, k, st) => k > i! && frames[f].name === '<module>' && frames[st[k - 1]].name === '_run_code'); };
  const grow = (root: Id, t0: Us, t1: Us, stack: Id, m: number): Load => {
    const x = by.get(root) ?? by.set(root, { root, file: '', t0, t1, cpu: 0, lines: new Map() }).get(root)!;
    x.t0 = Math.min(x.t0, t0); x.t1 = Math.max(x.t1, t1); if (m >= 0) x.file = frames[rec.stacks[stack][m]].file; return x;
  };
  for (const s of rec.samples) {
    const m = main(s.stack), root = m === undefined ? undefined : rootOf(rec.threads[s.thread].pid!); if (m === undefined || root === undefined) continue;
    const x = grow(root, s.t - s.us, s.t, s.stack, m); if (offCpu(rec, s.stack)) continue;
    x.cpu += s.us; if (m < 0) continue; // `runpy` itself, before the file
    const st = rec.stacks[s.stack], file = frames[st[m]], next = st[m + 1], imports = next !== undefined && frames[next].file.startsWith('<frozen importlib'), key = `${file.line}|${imports ? 'import' : next === undefined ? '' : frames[next].name}`, l = x.lines.get(key) ?? x.lines.set(key, { at: file.line, frame: st[m], calls: next ?? -1, imports, cpu: 0 }).get(key)!; l.cpu += s.us;
  }
  // The sampler does not look while a call blocks the thread, so the waits of the file are added here.
  for (const [root, L] of byRoot) if (rec.roots[root].kind === 'command') for (const s of L.segs) { const stack = s.cause === 'run' || s.node < 0 ? -1 : rec.nodes[s.node].stack, m = stack < 0 ? undefined : main(stack); if (m !== undefined) grow(root, s.t0, s.t1, stack, m); }
  return [...by.values()].filter(x => x.file);
}

/** A wait that another process ends when it writes: no change of this process can make it shorter. */
export const forInput = (detail: string | undefined) => detail === 'input from another process' || detail === 'a message from another process';
/** `needless`: times in which the parent of a process waits for another child, and that one works. A wait for input from another process holds up nobody then. For
 *  any other wait this proves nothing: the parent can need this process later, and then an earlier end helps. `helpers`: times in which a process that it started
 *  works. The time after that work is done is not in it, so a late look at the end is not explained by it. */
export function needless(g: Graph, byRoot: Map<Id, Ledger>, pidOf: (root: Id) => number | undefined): { needless: (root: Id) => Spans; helpers: (root: Id) => Spans } {
  const { rec } = g, done = new Map<Id, Spans>(), owner = new Map<number, Id>(); rec.roots.forEach((r, i) => { const p = r.kind === 'command' ? pidOf(i) : undefined; if (p !== undefined && !owner.has(p)) owner.set(p, i); });
  const up = new Map((rec.cores ?? []).map(c => [c.pid, c.ppid])), born = new Map((rec.cores ?? []).map(c => [c.pid, c.born]));
  const kids = (i: Id) => (g.kids.get(i) ?? []).filter(k => rec.roots[k].kind === 'command' && byRoot.has(k));
  /** The recorded process with this pid, or the one that a launcher with this pid started, such as `uv run`. */
  const childOf = (i: Id, c: number | undefined): Id | undefined => c === undefined ? undefined : owner.get(c) ?? kids(i).find(k => up.get(pidOf(k)!) === c);
  /** The time in which a process works: all but waits that do not say for what, and sleeps. Such a wait is work too while a process that it started works. */
  const works = (i: Id): Spans => {
    let w = done.get(i); if (w) return w; done.set(i, []);
    const own: Spans = [], open: Spans = []; for (const s of byRoot.get(i)!.segs) {
      // A wait for a recorded child is work while that child works. Of a child with no recorder nobody knows more, so it counts as work.
      const c = s.cause === 'child' ? childOf(i, rec.nodes[s.node]?.io?.child) : undefined; if (c !== undefined && c !== i) { own.push(...both([[s.t0, s.t1]], works(c))); continue; }
      (['io', 'process', 'timer', 'unknown'].includes(s.cause) ? open : own).push([s.t0, s.t1]);
    }
    // Before its first step the process starts: Python itself, and the recorder.
    const L = byRoot.get(i)!, b = born.get(pidOf(i)!), up0 = byRoot.get(rec.roots[i].parent ?? -1)?.t0; if (b !== undefined && up0 !== undefined && b >= up0 && b < L.t0) own.push([b, L.t0]);
    w = union([...own, ...both(union(open), union(kids(i).flatMap(works)))]); done.set(i, w); return w;
  };
  const needless = (i: Id): Spans => {
    const r = rec.roots[i], p = r.parent ?? -1; if (r.kind !== 'command' || p < 0 || !byRoot.has(p)) return [];
    const pid = pidOf(i), others: Spans = [];
    for (const s of byRoot.get(p)!.segs) {
      const c = s.cause === 'child' ? rec.nodes[s.node]?.io?.child : undefined; if (c === undefined || c === pid || c === up.get(pid!)) continue;
      const k = childOf(p, c); if (k !== undefined && k !== i) others.push(...both([[s.t0, s.t1]], works(k)));
    }
    return union(others);
  };
  return { needless, helpers: i => union(kids(i).flatMap(works)) };
}
