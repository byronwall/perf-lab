// A program that allocates and keeps known amounts. Its own process.memoryUsage() in a run without the recorder is the truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { allocators, keeps, memory, outside } from '../src/memory.ts';
import { recorderEnv } from '../src/run.ts';
import type { Recording } from '../src/recording.ts';

const repo = join(import.meta.dirname, '..');
/** Each job copies an array of 125,000 doubles, so 1 MB a time, that are garbage at once. `keep` holds 40 MB. */
const PROGRAM = `
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { root, span } from ${JSON.stringify(join(repo, 'sdk/js/index.js'))};
const sleep = ms => new Promise(r => setTimeout(r, ms)), kept = [], base = Array.from({ length: 125_000 }, (_, k) => k + 0.5);
function garbage(mb) { let s = 0; for (let i = 0; i < mb; i++) { s += base.slice()[7]; } return s; }
// The loop after each copy makes nothing. It only holds keep() on the CPU long enough to be sampled.
function keep(mb) { let s = 0; for (let i = 0; i < mb; i++) { kept.push(base.slice()); for (let k = 0; k < 1_000_000; k++) s ^= k; } return s; }
await sleep(20);
await root('small', async () => { await sleep(5); garbage(5); await sleep(5); });
await root('large', async () => { await sleep(5); garbage(60); await sleep(5); });
await root('none', async () => { await sleep(10); });
await root('keep', async () => { await sleep(5); keep(40); await sleep(5); });
// The recorder keeps a stack, a span and its name for each of these calls. The program keeps nothing.
const long = 'x'.repeat(200); for (let i = 0; i < 20_000; i++) await span(long + i, async () => {});
await sleep(5); setFlagsFromString('--expose-gc'); runInNewContext('gc')();
const m = process.memoryUsage(); console.log(JSON.stringify([m.heapUsed, m.external]));
`;

test('memory: what each event allocated, what the heap held, and who allocated it', () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-memory-'));
  try {
    const file = join(out, 'program.mjs'); writeFileSync(file, PROGRAM);
    const run = (env: NodeJS.ProcessEnv) => JSON.parse(execFileSync(process.execPath, [file], { env, encoding: 'utf8' })).map((b: number) => b / 1e6) as number[];
    const [heap, buffers] = run(process.env); run(recorderEnv(out)); // the truth is a run without the recorder
    const rec = load(out), m = memory(rec), made = m.byRoot();
    const of = (name: string) => made[rec.roots.findIndex(r => r.name === name)] / 1e6, near = (is: number, want: number, by: number, what: string) => assert.ok(Math.abs(is - want) <= by, `${what}: ${is.toFixed(1)} MB, not ${want}`);
    near(of('small'), 5, 1.5, 'small'); near(of('large'), 60, 6, 'large'); near(of('keep'), 40, 4, 'keep'); near(of('none'), 0, 0.5, 'none');
    near(m.heapAt(rec.meta.end) / 1e6, heap, 4, 'the heap at the end'); near(rec.memory.at(-1)!.buffers / 1e6, buffers, 1, 'the buffers at the end');
    const by = allocators(rec), f = (name: string) => (by.list.find(x => rec.frames[x.f].name === name)?.bytes ?? 0) / 1e6;
    near(f('garbage'), 65, 10, 'garbage()'); near(f('keep'), 40, 8, 'keep()');
    // The large allocations are those that the program makes: the most in `large`, by garbage(), then `keep`, by keep().
    const big = m.large(), of1 = (name: string) => big.filter(b => rec.roots[b.root]?.name === name);
    assert.equal(rec.roots[big[0].root].name, 'large');
    for (const [name, mb, fn] of [['large', 60, 'garbage'], ['keep', 40, 'keep']] as const) { near(of1(name).reduce((s, b) => s + b.bytes, 0) / 1e6, mb, mb / 10, `large allocations of ${name}`); assert.equal(rec.frames[of1(name)[0].frame]?.name, fn); }
    assert.equal(of1('none').length, 0);
    assert.ok(m.peakRam(0, rec.meta.end).v > 60e6 && m.peakHeap(0, rec.meta.end).v >= 40e6);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

const blank = { meta: { end: 1000 }, roots: [], nodes: [], runs: [], samples: [], recorder: [], allocs: [], frames: [], stacks: [], kept: [] };
/** A recording by hand: heaps in MB, read at each time, and full collections that left so much. */
function hand(threads: { read: [number, number][]; left: [number, number][] }[]) {
  return memory({
    ...blank, threads: threads.map((_, i) => ({ pid: i })),
    memory: threads.flatMap((th, thread) => th.read.map(([t, mb]) => ({ t, thread, heap: mb * 1e6, rss: -1, buffers: 0 }))),
    pauses: threads.flatMap((th, thread) => th.left.map(([t, mb]) => ({ kind: 'gc', detail: 'major', thread, t0: t - 1, t1: t, before: (mb + 1) * 1e6, after: mb * 1e6 }))),
  } as unknown as Recording);
}

test('memory: what stays is what the full collections left', () => {
  const stays = (m: ReturnType<typeof memory>, ...t: number[]) => t.map(t => m.staysAt(t) / 1e6);
  // A leak ends higher than it began, and the end shows what the last collection left.
  const leak = hand([{ read: [[0, 90], [900, 90]], left: [[100, 10], [200, 20], [300, 30], [400, 40]] }]);
  assert.deepEqual(stays(leak, 100, 400, 600), [10, 40, 40]);
  // Too long after the last one, nothing tells what stays.
  assert.equal(leak.knowsStays(800), false);
  // A collection that ran while an event still held its data is not what stays.
  const high = hand([{ read: [[0, 90], [900, 90]], left: [[100, 10], [200, 50], [300, 10]] }]);
  assert.deepEqual(stays(high, 100, 200, 300), [10, 10, 10]);
  // A second process has its first full collection late. Before it, it counts what that one left, or all it has when that is less.
  const two = hand([{ read: [[0, 90], [900, 90]], left: [[100, 10]] }, { read: [[0, 3], [150, 3], [200, 8], [900, 8]], left: [[300, 5]] }]);
  assert.deepEqual(stays(two, 120, 250, 300), [13, 15, 15]);
  // A process that never had one adds nothing to what stays, and its heap is not known.
  const none = hand([{ read: [[0, 90], [900, 90]], left: [[100, 10]] }, { read: [[0, 8], [900, 8]], left: [] }]);
  assert.deepEqual(stays(none, 300), [10]); assert.equal(none.unknownAt(300), 8e6); assert.equal(two.unknownAt(120), 0);
  // Before the first full collection of any thread nothing is known.
  assert.equal(two.knowsStays(50), false); assert.equal(two.staysAt(50), 0); assert.equal(two.knowsStays(100), true);
});

test('memory: the snapshots at the end are the last points of what stays, and say if it grows', () => {
  const gc = (thread: number) => ([t, mb, small]: number[]) => ({ kind: 'gc', detail: small ? 'minor' : 'major', thread, t0: t - 1, t1: t, before: 91e6, after: mb * 1e6 });
  const snapshot = (pid: number, mb: number, end: number) => ({ pid, end, total: (mb + 5 + 2) * 1e6, outside: 5e6, variables: [], smaller: { n: 0, bytes: 0 }, rest: { unnamed: mb * 1e6, code: 5e6, node: 0, recorder: 2e6 } });
  const E = 1e6, make = (left: number[][], page: number[][], kept: object[], began = 0, runs: object[] = []) => { const rec = { ...blank, meta: { end: E }, roots: [{ t0: began }], runs, threads: [{ pid: 7, name: 'main' }, { pid: 8, name: 'page' }], memory: [0, 1].flatMap(thread => [0, E].map(t => ({ t, thread, heap: thread ? 30e6 : 90e6, rss: -1, buffers: 0 }))), pauses: [...left.map(gc(0)), ...page.map(gc(1))], kept } as unknown as Recording, m = memory(rec); return { m, k: keeps(rec, m)! }; };
  const mid = (mb: number[]) => mb.map((v, i) => [3e5 + i * 1e5, v]);
  const trend = (left: number[][], page: number[][] = []) => make([...left, [8e5, 40]], page, [snapshot(7, 40, E)]).k.trend;
  assert.deepEqual([trend(mid([10, 15, 20, 25])), trend(mid([39, 41, 40, 40])), trend(mid([80, 80, 80, 80, 80])), trend([[5e5, 39]])], ['grows', 'level', 'falls', undefined]);
  assert.equal(trend([[4e5, 39], [5e5, 39, 1], [6e5, 40]]), undefined, 'a small collection says nothing');
  assert.equal(trend(mid([39, 41, 40, 40]), [...mid([5, 5, 5, 5]), [9e5, 29]]), 'level', 'a thread with no snapshot does not count');
  // A leak with one early collection that ran while much was open: nothing says what stayed in between, and the snapshot does not change what that one left.
  const { m, k } = make([[1e5, 66]], [], [snapshot(7, 40, E)]); assert.equal(m.leftOf(0, 1e5), 66e6); assert.equal(m.leftOf(0, 5e5), undefined); assert.equal(m.knowsStays(5e5), false); assert.equal(m.leftOf(0, E), 40e6); assert.equal(k.total, 45e6);
  assert.equal(make([], [], [snapshot(7, 40, E)]).m.leftOf(0, 9e5), undefined, 'a snapshot alone');
  assert.equal(trend([[5.5e5, 40], [6e5, 40], [7e5, 40]]), undefined, 'no full collection before the middle');
  // A process that ended before another began an event does not count for the end. A server does whose wrapper only waited for its snapshot.
  const two = make([], [], [snapshot(7, 40, E), snapshot(8, 30, 3e5)], 5e5).k; assert.deepEqual([two.total, two.earlier!.total, two.earlier!.ended], [45e6, 35e6, true]);
  assert.equal(make([], [], [snapshot(7, 40, E), snapshot(8, 30, 9e5)], 5e5).k.total, 80e6);
  // A build that works on after its child has no new event. A wrapper that waits runs almost nothing.
  const after = (ms: number) => make([], [], [snapshot(7, 40, E), snapshot(8, 30, 3e5)], 0, [{ thread: 0, t0: 0, t1: 3e5 + ms * 1e3 }]).k.total;
  assert.deepEqual([after(500), after(20)], [45e6, 80e6]);
  assert.equal(make([], [], [snapshot(7, 40, 2e5), snapshot(8, 30, 3e5)], 5e5).k.total, 80e6);
});

test('memory: RAM that native code or WebAssembly takes is told, with the function that took it, and a large heap is not', () => {
  const run = (body: string) => {
    const out = mkdtempSync(join(tmpdir(), 'perfly-memory-'));
    try {
      const file = join(out, 'program.mjs');
      writeFileSync(file, `const sleep = ms => new Promise(r => setTimeout(r, ms)), kept = [];\n${body}\nfor (let i = 0; i < 5; i++) { grow(); await sleep(5); }`);
      execFileSync(process.execPath, [file], { env: recorderEnv(out) }); const rec = load(out), x = outside(rec);
      return x && { grew: x.grew / 1e6, buffers: x.buffers / 1e6, by: rec.frames[x.frame]?.name };
    } finally { rmSync(out, { recursive: true, force: true }); }
  };
  const x = run('function grow() { const m = new WebAssembly.Memory({ initial: 800 }); new Uint8Array(m.buffer).fill(1); kept.push(m); }')!; // 52 MB each
  assert.ok(x && x.grew > 200 && x.grew < 400 && x.buffers > 200, JSON.stringify(x)); assert.equal(x.by, 'grow');
  assert.equal(run('function grow() { kept.push(Array.from({ length: 5_000_000 }, (_, i) => i + 0.5)); }'), undefined); // 40 MB each, on the heap
  // A worker grows its heap by 300 MB in one step, and can tell it only after the step. The main thread sees the RAM grow before.
  const at = (thread: number, t: number, rss: number, held: number) => ({ thread, t, rss: rss * 1e6, heap: held * 1e6, held: held * 1e6, buffers: 0 }), thread = { name: '', pid: 1, runtime: 'node', loop: true };
  const of = (last: number) => outside({ threads: [thread, thread], samples: [], stacks: [], frames: [], nodes: [], runs: [], memory: [at(0, 0, 60, 10), at(1, 1, 70, 10), at(0, 2, 200, 10), at(0, 3, 360, 10), at(1, 4, 370, last), at(0, 5, 370, 10)] } as unknown as Recording);
  assert.equal(of(310), undefined); assert.ok(of(10)!.grew > 250e6);
  // What came before a worker began is known, also when the worker begins with a large heap.
  const late = outside({ threads: [thread, { ...thread, name: 'worker 1' }], samples: [], stacks: [], frames: [], nodes: [{ type: 'WORKER', init: 3, creator: 0 }], runs: [{ node: 0, thread: 0 }], memory: [at(0, 0, 60, 10), at(0, 2, 270, 10), at(0, 4, 320, 10), at(1, 5, 320, 50)] } as unknown as Recording);
  assert.ok(late!.grew >= 200e6 && late!.grew < 230e6);
});
