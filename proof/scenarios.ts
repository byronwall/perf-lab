/** The scenarios. Each is one real program with one knob, and the change that a user would ask the engine about before the edit.
 *  A pick reads the recording from before the edit only, by names, kinds and delays. */
import type { Analysis, Change } from '../src/engine/index.ts';

/** The roots to judge (all the roots of their names), and the change. */
export type Pick = { root: number | number[]; changes: Change[] };
export type Scenario = { name: string; held?: boolean; file: string; before: (string | number)[]; after: (string | number)[]; /** One row for each. */ picks: Record<string, (a: Analysis) => Pick> };

const some = <T>(list: T[], what: string): T[] => { if (!list.length) throw new Error(`the recording has no ${what}`); return list; };
const all = (a: Analysis, name: string) => some(a.rec.roots.flatMap((r, i) => r.name === name ? [i] : []), `root ${name}`);
/** The roots of other processes that these roots called. */
const callees = (a: Analysis, roots: number[]) => some(a.rec.roots.flatMap((r, i) => roots.includes(r.parent) ? [i] : []), 'called root');
/** The timers of these roots with a delay of `ms`. */
const timers = (a: Analysis, roots: number[], ...ms: number[]) => some(a.rec.nodes.flatMap((n, i) => n.kind === 'timer' && roots.includes(n.root) && ms.includes(Math.round(n.delay / 1000)) ? [i] : []), `timer of ${ms} ms`);
const faster = (nodes: number[], k: number): Change[] => nodes.map(node => ({ speed: { node }, k }));
const resource = (a: Analysis, ok: (r: Analysis['resources'][number]) => boolean) => some(a.resources.flatMap((r, i) => ok(r) ? [i] : []), 'such resource')[0];
/** The frame of this function that has CPU samples. The stacks of awaits have frames of their own. */
const sampled = (a: Analysis, name: string) => { const seen = new Set(a.rec.samples.flatMap(x => a.rec.stacks[x.stack])); return some(a.rec.frames.flatMap((f, i) => f.name === name && seen.has(i) ? [i] : []), `sample of ${name}`)[0]; };

/** The caller waits for a service whose timer of `ms` gets k times shorter. */
const callee = (ms: number, k: number) => (a: Analysis): Pick => { const root = all(a, 'caller'); return { root, changes: faster(timers(a, callees(a, root), ms), k) }; };

export const scenarios: Scenario[] = [
  { name: 'slow-service', file: 'service.mjs', before: [150], after: [15], picks: { '': callee(150, 10) } },
  { name: 'timeout-race', file: 'timeout.mjs', before: [150], after: [15], picks: { '': callee(150, 10) } },
  { name: 'parts-whole', file: 'parts.mjs', before: [150], after: [15], picks: { '': callee(150, 10) } },
  { name: 'pool-size', file: 'pool.mjs', before: [2], after: [4], picks: { '': a => ({ root: all(a, 'query'), changes: [{ capacity: resource(a, r => r.name === 'connections'), n: 4 }] }) } },
  { name: 'loop-blocked', file: 'hog.mjs', before: [80], after: [8], picks: { '': a => ({ root: all(a, 'victim'), changes: all(a, 'hog').map(root => ({ speed: { root }, k: 10 })) }) } },
  { name: 'moved-to-worker', file: 'hog.mjs', before: [80, 'loop'], after: [80, 'worker'], picks: {
    victim: a => ({ root: all(a, 'victim'), changes: all(a, 'hog').map(root => ({ away: { root } })) }),
    hog: a => ({ root: all(a, 'hog'), changes: all(a, 'hog').map(root => ({ away: { root } })) }) } },
  { name: 'serial-to-parallel', file: 'serial.mjs', before: ['serial'], after: ['parallel'], picks: { '': a => { const root = all(a, 'order'); return { root, changes: [{ parallel: timers(a, root, 40, 30, 20) }] }; } } },
  { name: 'fanout-branch', file: 'fanout.mjs', before: [80], after: [30], picks: { '': a => { const root = all(a, 'fanout'); return { root, changes: faster(timers(a, root, 80), 80 / 30) }; } } },
  { name: 'repeating-timer', file: 'interval.mjs', before: [20], after: [10], picks: { '': a => { const root = all(a, 'poll'); return { root, changes: faster(timers(a, root, 20), 2) }; } } },
  { name: 'shared-socket', file: 'six.mjs', before: [40], after: [10], picks: { '': a => ({ root: all(a, 'caller'), changes: faster(timers(a, all(a, 'GET /item'), 40), 4) }) } },
  { name: 'streams', file: 'stream.mjs', before: [20], after: [5], picks: { '': callee(20, 4) } },
  { name: 'py-threadpool', file: 'threadpool.py', before: [2], after: [4], picks: { '': a => ({ root: all(a, 'batch'), changes: [{ capacity: resource(a, r => r.kind === 'threads'), n: 4 }] }) } },

  // Written last and run once before any look at the result.
  { name: 'parts-early', held: true, file: 'early.mjs', before: [150], after: [15], picks: { '': callee(150, 10) } },
  { name: 'lock', held: true, file: 'lock.mjs', before: [30], after: [10], picks: { '': a => { const root = all(a, 'transfer'); return { root, changes: faster(timers(a, root, 30), 3) }; } } },
  { name: 'faster-function', held: true, file: 'function.mjs', before: [60], after: [20], picks: { '': a => ({ root: all(a, 'report'), changes: [{ speed: { fn: sampled(a, 'slowSort') }, k: 3 }] }) } },
  { name: 'child-process', held: true, file: 'child.mjs', before: [200], after: [50], picks: { '': a => { const root = all(a, 'build'); return { root, changes: faster(timers(a, callees(a, root), 200), 4) }; } } },
  { name: 'fetch-keepalive', held: true, file: 'six-fetch.mjs', before: [40], after: [10], picks: { '': callee(40, 4) } },
  { name: 'py-asyncio', held: true, file: 'semaphore.py', before: [0.06], after: [0.02], picks: { '': a => { const root = all(a, 'handle'); return { root, changes: faster(timers(a, root, 60), 3) }; } } },
];
