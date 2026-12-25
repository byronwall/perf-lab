// A program that allocates and keeps known amounts. Its own process.memoryUsage() in a run without the recorder is the truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { allocators, memory } from '../src/memory.ts';
import { recorderEnv } from '../src/run.ts';

const repo = join(import.meta.dirname, '..');
/** Each job copies an array of 125,000 doubles, so 1 MB a time, that are garbage at once. `keep` holds 40 MB. */
const PROGRAM = `
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { root, span } from ${JSON.stringify(join(repo, 'sdk/js/index.js'))};
const sleep = ms => new Promise(r => setTimeout(r, ms)), kept = [], base = Array.from({ length: 125_000 }, (_, k) => k + 0.5);
function garbage(mb) { let s = 0; for (let i = 0; i < mb; i++) { s += base.slice()[7]; } return s; }
function keep(mb) { for (let i = 0; i < mb; i++) { kept.push(base.slice()); } }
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
  const out = mkdtempSync(join(tmpdir(), 'perf-lab-memory-'));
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
