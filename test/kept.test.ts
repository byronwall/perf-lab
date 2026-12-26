// A program that keeps known amounts. The sizes come from the program: a text of n letters takes n + 16 bytes, and a number with a fraction takes 8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { heapsRead, recorderEnv } from '../src/run.ts';

const PROGRAM = `const text = (n, c) => Buffer.alloc(n, c).toString();
export const rows = Array.from({ length: 100 }, (_, i) => ({ row: i + 0.5, secret: text(9_984, 'zq' + i + ' ') }));
const byName = new Map(rows.map(r => ['name ' + r.row, r]));
const half = rows.slice(0, 50);
const same = Array.from({ length: 50 }, () => text(504, 'same '));
function maker(n) {
  const store = [];
  return { fill() { store.push(new Array(n).fill(0.5)); }, see: () => store };
}
const makers = [10_000, 20_000, 30_000].map(maker); makers.forEach(m => m.fill());
{ const store = text(50_000, 'other '); globalThis.see = () => [byName, half, same, makers, store]; }
const cache = new WeakMap(rows.map(r => [r, text(1_984, 'weak' + r.row)]));
class Pool { static free = text(30_000, 'pool '); static see() { return cache; } }
globalThis.pool = () => Pool;
console.log('done'); process.exitCode = 3;
`;

/** Runs it with the recorder. A reader that fails must change nothing for the program. */
async function run(reader = process.execPath) {
  const out = mkdtempSync(join(tmpdir(), 'perf-lab-kept-')), file = join(out, 'program.mjs'); writeFileSync(file, PROGRAM);
  try {
    let code = 0, said = ''; try { execFileSync(process.execPath, [file], { env: { ...recorderEnv(out), PERF_LAB_HEAP: reader }, encoding: 'utf8', stdio: 'pipe' }); } catch (e) { ({ status: code, stdout: said } = e as { status: number; stdout: string }); }
    await heapsRead(out); const files = readdirSync(out).sort().map(f => f.replace(/\d+/, 'N')), heap = readdirSync(out).find(f => f.startsWith('heap-'));
    return { code, said, files, rec: load(out), written: heap ? readFileSync(join(out, heap), 'utf8') : '' };
  } finally { rmSync(out, { recursive: true, force: true }); }
}

test('heap: each byte counts once, for the variable that keeps it', async () => {
  const { code, said, files, rec, written } = await run(), [k] = rec.kept, line = (part: string) => PROGRAM.split('\n').findIndex(l => l.includes(part)) + 1;
  assert.deepEqual([code, said, files], [3, 'done\n', ['heap-N.json', 'proc-N.json', 'program.mjs']]);
  assert.equal(k.variables.reduce((s, v) => s + v.bytes, 0) + k.smaller.bytes + k.rest.unnamed + k.rest.code + k.rest.node + k.rest.recorder, k.total);
  assert.doesNotMatch(written, /zq|same |other |pool |weak\d/, 'no text of the program');

  const at = (name: string, l: number) => { const v = k.variables.find(v => v.name === name && v.line === l); assert.ok(v, `${name} at line ${l}`); return v; };
  const near = (is: number, want: number, what: string) => assert.ok(Math.abs(is - want) <= want * 0.02, `${what}: ${is}, not ${want}`);
  // byName reaches the most: the rows, their texts, and names of its own. rows and half hold the same data, so little goes when one lets go.
  const byName = at('byName', line('const byName')); near(byName.bytes, 100 * 10_000 + 100 * (24 + 24 + 32 + 16) + 5_400, 'byName');
  assert.ok(byName.frees < 20_000); assert.deepEqual([byName.largest.what, byName.largest.entries, byName.largest.sure], ['Map', 100, 'exact']);
  const also = Object.fromEntries(byName.also.map(a => [a.name, a])); near(also.rows.bytes, 1_004_800, 'rows holds the same'); near(also.half.bytes, 502_400, 'half holds the same'); assert.equal(also.rows.line, line('export const rows'));
  // Three stores from one declaration, and another variable with the same name.
  const store = at('store', line('const store = []')); assert.equal(store.times, 3); near(store.bytes, 8 * 60_000, 'the three stores'); near(store.frees, 8 * 60_000, 'what goes with them'); near(store.largest.bytes, 8 * 30_000, 'the largest store'); assert.deepEqual(store.adds, [line('store.push')]);
  near(at('store', line('const store = text')).bytes, 50_016, 'the other store');
  assert.equal(at('same', line('const same')).copies, 49 * 520);
  near(at('cache', line('const cache')).bytes, 100 * 2_000 + 4_200, 'the values of a WeakMap'); near(at('Pool', line('class Pool')).bytes, 30_016, 'a static field');
});

test('heap: a reader that fails leaves no snapshot, and the recording is whole', async () => {
  const { code, said, files, rec } = await run('/usr/bin/false');
  assert.deepEqual([code, said, files], [3, 'done\n', ['heap-N.json', 'proc-N.json', 'program.mjs']]); assert.deepEqual(rec.kept, []); assert.match(rec.meta.gaps.join(), /its reading was stopped/); assert.equal(rec.roots.length, 1);
});
