// A program that keeps known amounts. The sizes come from the program: a text of n letters takes n + 16 bytes, and a number with a fraction takes 8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { load, packFiles } from '../src/load.ts';
import type { ByType } from '../src/recording.ts';
import { heapsRead, recorderEnv } from '../src/run.ts';
import { buildPage } from './build.ts';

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
{ const store = text(50_000, 'apart '); globalThis.see = () => [byName, half, same, makers, store]; }
const cache = new WeakMap(rows.map(r => [r, text(1_984, 'weak' + r.row)]));
class Pool { static free = text(30_000, 'pool '); static see() { return cache; } }
globalThis.pool = () => Pool;
console.log('done'); process.exitCode = 3;
`;

/** Runs it with the recorder. A reader that fails must change nothing for the program. */
async function run(reader = process.execPath, more: Record<string, string> = { 'program.mjs': PROGRAM }, main = 'program.mjs') {
  const out = mkdtempSync(join(tmpdir(), 'perfly kept-')), file = join(out, main); for (const name in more) writeFileSync(join(out, name), more[name]);
  try {
    let code = 0, said = ''; try { execFileSync(process.execPath, [file], { env: { ...recorderEnv(out), PERFLY_HEAP: reader }, encoding: 'utf8', stdio: 'pipe' }); } catch (e) { ({ status: code, stdout: said } = e as { status: number; stdout: string }); }
    await heapsRead(out); const files = readdirSync(out).sort().map(f => f.replace(/\d+/, 'N')), heap = readdirSync(out).find(f => f.startsWith('heap-'));
    return { code, said, files, rec: load(out), written: heap ? readFileSync(join(out, heap), 'utf8') : '' };
  } finally { rmSync(out, { recursive: true, force: true }); }
}

test('heap: each byte counts once, for the variable that keeps it', async () => {
  const { code, said, files, rec, written } = await run(), [k] = rec.kept, line = (part: string) => PROGRAM.split('\n').findIndex(l => l.includes(part)) + 1;
  assert.deepEqual([code, said, files], [3, 'done\n', ['heap-N.json', 'proc-N.json', 'program.mjs']]);
  assert.equal(k.variables.reduce((s, v) => s + v.bytes, 0) + k.smaller.bytes + k.rest.unnamed + k.rest.code + k.rest.node + k.rest.recorder, k.total);
  assert.doesNotMatch(written, /zq|same |apart |pool |weak\d/, 'no text of the program');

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

/** Each variable holds a text of a size of its own. The loader changes the code before it runs, as tsx does, so the places are not those of the file:
 *  the first line of code of `changed.mjs` is where the file has a function that sees another `cache`. */
const NAMES = {
  'program.mjs': `import { registerHooks } from 'node:module'; import { createRequire } from 'node:module'; import { spawnSync } from 'node:child_process';
const text = (n, c) => Buffer.alloc(n, c).toString();
registerHooks({ load: (url, context, next) => { const r = next(url, context); return url.endsWith('changed.mjs') ? { ...r, source: String(r.source).split('\\n').slice(2).join('\\n') } : r; } });
const { rows } = await import('./again.mjs'), changed = await import('./changed.mjs'), require = createRequire(import.meta.url), people = require('./people.json'), byKey = require('./keys.cjs');
const index = { map: new Map([['a', text(60_000, 'm')]]) };
function deep() { const cache = text(70_000, 'd'); const use = () => cache; use(); return (() => { const cache = text(80_000, 'e'); return () => cache; })(); }
const made = new Function('text', 'const visits = [text(90_000, "v")]; return () => visits;')(text), inner = deep();
globalThis.see = () => [rows, changed, people, byKey, index, made, inner];
spawnSync(process.execPath, ['-e', 'globalThis.big = [0.5]']);`,
  'own.mjs': `const list = [Buffer.alloc(50_000, 'r').toString()];\nexport { list as rows };`, 'again.mjs': `export * from './own.mjs';`,
  'changed.mjs': `const text = (n, c) => Buffer.alloc(n, c).toString();
export function none() {}
const text = (n, c) => Buffer.alloc(n, c).toString();
export const one = (() => { const cache = text(20_000, 'o'); return () => cache; })();
export const none2 = 1;
export const two = (() => { const cache = text(30_000, 't'); return () => cache; })();`,
  'people.json': JSON.stringify({ 'ann@secret.example': 'p'.repeat(100_000), bob_secret: ['b'.repeat(10_000)] }),
  'keys.cjs': `for (const k of ['ann', 'bob']) module.exports[k + '_' + 'secret'] = Buffer.alloc(20_000, k).toString();`,
};

test('heap: a variable has its own name and place, or none, and no key of data is written', async () => {
  const { rec, written } = await run(process.execPath, NAMES), at = (bytes: number) => rec.kept[0].variables.filter(v => Math.abs(v.bytes - bytes) < 1_000).map(v => `${v.name} ${v.file.split('/').at(-1)}:${v.line} ×${v.times}`);
  assert.doesNotMatch(written, /secret/); assert.equal(rec.kept.length, 1, 'a short child has no snapshot');
  assert.deepEqual(at(50_050), ['list own.mjs:1 ×1'], 'exported again'); assert.deepEqual(at(60_250), ['index program.mjs:5 ×1'], 'a field with the name map');
  assert.deepEqual(at(70_016), ['cache program.mjs:6 ×1'], 'hidden by another of its name'); assert.deepEqual(at(80_016), ['cache program.mjs:6 ×1']);
  assert.deepEqual(at(90_050), ['visits :0 ×1'], 'code with no file');
  // Code that changed on the way: a line that is not known, and never the line of the other one.
  assert.deepEqual([at(20_016), at(30_016)], [['cache changed.mjs:0 ×1'], ['cache changed.mjs:0 ×1']]);
});

const TYPES = `export interface Line { at: number; text: string; author: string }
export type Card = { title: string; body: string };
export type Note = { title: string; body: string; pinned?: string };
export interface Visit { who: string; page: string; count: number }
export interface Agent { who: string; page: string; agent: string }
export type Outline = { headings: string[] };
export type Folder = { path: string };
export type File = { path: string; size: number };`;
/** What only the first program has in its types. */
const MADE = `const text = (n, c) => Buffer.alloc(n, c).toString(), many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const lines = many(1000, i => ({ at: i + 0.5, text: 'line ' + i, author: 'a' + i }));
const cards = many(100, i => ({ title: 'card ' + i, body: text(5_000, 'b' + i + ' ') }));
const visits = many(50, i => ({ who: 'w' + i, page: 'p' + i, count: 3 }));
const longer = many(40, i => ({ who: 'w' + i, page: 'p' + i, agent: 'g' + i, alpha: 'x' + i }));
const outlines = many(30, i => ({ headings: ['h' + i] })), paths = many(25, i => ({ path: 'p' + i }));
const odd = many(20, i => ({ alpha: 'x' + i, beta: 'y' + i }));
const byKey = Object.fromEntries(many(30, i => ['secret' + i, text(1_000, 'k' + i)]));
globalThis.see = () => [lines, cards, visits, longer, outlines, paths, odd, byKey];`;
const TYPED = { 'package.json': '{ "type": "module" }', 'tsconfig.json': '{ "compilerOptions": { "paths": { "~/*": ["./*"] } } }', 'types.ts': TYPES, 'program.ts': `import type * as types from '~/types';\n${MADE.replace('const text', 'const none: types.Line[] = [], text')}` };
const rowsOf = (t: ByType) => t.rows.map(r => `${r.what} ${r.name || r.fields?.join(' ') || ''} ×${r.n}${r.like ? ' or like it' : ''}`);

test('heap: the same bytes by type, a type only where the fields fit, and no key of data', async () => {
  // The program runs as TypeScript, and finds its types by a `paths` entry, so they are read although Node does not load them.
  const hooks = `import { registerHooks } from 'node:module'; registerHooks({ resolve: (s, c, next) => next(s.startsWith('~/') ? new URL(s.slice(2) + '.ts', import.meta.url).href : s, c) }); await import('./program.ts');`;
  const { rec, written } = await run(process.execPath, { ...TYPED, 'program.mjs': hooks }), [k] = rec.kept, t = k.types!;
  assert.doesNotMatch(written, /secret/);
  assert.equal(t.rows.reduce((s, r) => s + r.bytes, 0) + t.smaller.bytes + t.loose.bytes, k.variables.reduce((s, v) => s + v.bytes, 0) + k.smaller.bytes);
  const rows = rowsOf(t);
  // One type fits; two fit, as `pinned` is optional; `count` is a small whole number, which a snapshot leaves out; an object with one field more
  // than a type has no type; one visible field names a type only when no other fits; the keys are data.
  for (const want of ['type Line ×1000', 'type Card ×100 or like it', 'type Visit ×50', 'fields who page agent alpha ×40', 'type Outline ×30 or like it', 'fields path ×25', 'fields alpha beta ×20', 'other  ×1']) assert.ok(rows.includes(want), `${want} in ${rows}`);
  assert.ok(t.rows.find(r => r.name === 'Card')!.bytes >= 100 * 5_000, 'the text counts with the object that holds it');
});

test('heap: a script that loads no TypeScript gets no type name from a file next to it', async () => {
  const { rec } = await run(process.execPath, { 'package.json': TYPED['package.json'], 'types.ts': TYPES, 'program.mjs': MADE }), t = rec.kept[0].types!;
  assert.equal(t.typed, false); assert.deepEqual(rowsOf(t).filter(r => r.startsWith('type ')), []);
});

test('heap: a reader that fails leaves no snapshot, and the recording is whole', async () => {
  const { code, said, files, rec } = await run('/usr/bin/false');
  assert.deepEqual([code, said, files], [3, 'done\n', ['heap-N.json', 'proc-N.json', 'program.mjs']]); assert.deepEqual(rec.kept, []); assert.match(rec.meta.gaps.join(), /its reading was stopped/); assert.equal(rec.roots.length, 1);
});

test('named jobs in `node -e`, which has no known context, do not lose the recording, and the first does not start the second', () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-job-'));
  spawnSync(process.execPath, ['src/cli.ts', 'why', '--no-heap', '--out', out, '--', process.execPath, '-e', `const { root } = require('./sdk/js/index.js'); root('Job', async () => { for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 20)); }); root('Next', () => {});`]);
  const rec = load(out), job = rec.roots.find(r => r.name === 'Job'), next = rec.roots.find(r => r.name === 'Next');
  assert.ok(job && job.t1 - job.t0 >= 58_000 && !job.failed);
  assert.equal(rec.nodes[rec.nodes[next!.first].creator].root, -1);
});

/** What `why` does with a program: how it ended, what it said, and the files it left. `stop`: ends it once it says "up". */
async function why(options: string[], code: string, stop?: (p: ChildProcess) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'perfly why-')), out = join(dir, 'rec'), file = join(dir, 'p.mjs'); writeFileSync(file, code); let said = '';
  try {
    const p = spawn(process.execPath, ['src/cli.ts', 'why', ...options, '--out', out, '--', process.execPath, file], { stdio: ['ignore', 'pipe', 'inherit'], detached: true }); // a group of its own, as in a terminal
    p.stdout!.on('data', d => { if (!said.includes('up\n') && `${said}${d}`.includes('up\n')) stop?.(p); said += d; });
    const [status, signal] = await once(p, 'close') as [number | null, string | null]; return { end: status ?? signal, said, files: readdirSync(out).map(f => f.replace(/\d+/, 'N')).sort() };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('why: a command has a heap snapshot only when asked, a server that is stopped has one, and no page is written or named as written', async () => {
  buildPage();
  const plain = await why([], 'process.exitCode = 3'); assert.equal(plain.end, 3); assert.ok(!plain.files.some(f => /heap|busy|page/.test(f)), plain.files.join());
  assert.match(plain.said, /Record again with --heap/); assert.match(plain.said, /Page: +not written. To make and open it: node \S*src\/cli.ts page '.*perfly why-.*' --open/);
  const asked = await why(['--heap', '--page'], 'globalThis.big = [1.5]'); assert.ok(['heap-N.json', 'page.html'].every(f => asked.files.includes(f)), asked.files.join());
  const lines = asked.said.split('\n'), at = (r: RegExp) => lines.findIndex(l => r.test(l)); assert.ok(at(/see the last lines/) > 0 && at(/^At the end: it keeps/) > at(/^Asked again/), asked.said);
  // The server has a child that it ends itself: no snapshot of that one.
  const server = await why([], `import { spawn } from 'node:child_process'; const c = spawn(process.execPath, ['-e', 'console.log("on"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'inherit'] });
    c.stdout.once('data', () => setTimeout(() => c.kill(), 1200)); c.once('exit', () => { setInterval(() => {}, 1000); console.log('up'); });`, p => process.kill(-p.pid!, 'SIGINT'));
  assert.equal(server.end, 'SIGINT'); assert.equal(server.files.filter(f => f.startsWith('heap-')).length, 1, server.files.join());
});
test('why: a child that is stopped has a snapshot, also when it ended slowly after another signal, or after perfly', async () => {
  const child = (slow: string, then: string) => `import { spawn } from 'node:child_process'; const c = spawn(process.execPath, ['-e', 'console.log("on"); ${slow} setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'inherit'] }); c.stdout.once('data', () => { ${then} });`;
  const slow = (s: string, ms: number) => `process.on("${s}", () => setTimeout(() => process.exit(0), ${ms}));`, ctrlC = (p: ChildProcess) => process.kill(-p.pid!, 'SIGINT'), heaps = (r: { files: string[] }) => r.files.filter(f => f.startsWith('heap-')).length;
  const [first, last] = await Promise.all([
    why([], child(slow('SIGTERM', 1000), `setTimeout(() => { c.kill(); setTimeout(() => console.log('up'), 200); }, 1200); process.on('SIGINT', () => {}); c.once('exit', () => process.exit(0));`), ctrlC),
    why([], child(slow('SIGINT', 500), `setTimeout(() => console.log('up'), 1200); process.on('SIGINT', () => setTimeout(() => c.kill(), 100)); c.once('exit', () => process.exit(0));`), ctrlC)]);
  assert.deepEqual([heaps(first), heaps(last)], [2, 2], 'SIGTERM then Ctrl-C, and Ctrl-C then SIGTERM');
  // The wrapper leaves at once and the server drains for longer than perfly runs.
  const dir = mkdtempSync(join(tmpdir(), 'perfly drain-')), file = join(dir, 'p.mjs'), out = join(dir, 'rec'), snapshots = () => readdirSync(out).filter(f => f.startsWith('heap-')).length;
  try {
    writeFileSync(file, child(slow('SIGTERM', 1500), '')); spawnSync(process.execPath, ['src/cli.ts', 'why', '--seconds', '1.6', '--out', out, '--', process.execPath, file]);
    for (let i = 0; i < 100 && snapshots() < 2; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(snapshots(), 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('why: the older page stays until there is a new answer, and a page that is not from perfly always stays', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly page-')), page = join(dir, 'page.html'), run = (code: string, ...o: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'why', ...o, '--out', dir, '--', process.execPath, '-e', code], { encoding: 'utf8' }).stdout;
  try {
    buildPage(); run('1', '--page'); assert.ok(existsSync(page)); run('process.kill(process.pid, "SIGKILL")'); assert.ok(existsSync(page)); run('1'); assert.ok(!existsSync(page));
    writeFileSync(page, 'mine'); assert.match(run('1', '--page'), /No page: .* is not from perfly/); assert.equal(readFileSync(page, 'utf8'), 'mine');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a packed recording reads the same, and packing leaves alone what is still written, what is not ours, and the plain file until the packed one is whole', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly pack-')), at = (f: string) => join(dir, f), files = () => readdirSync(dir).sort();
  try {
    execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 20)'], { env: recorderEnv(dir) });
    const [name] = files(), whole = readFileSync(at(name)), was = load(dir);
    writeFileSync(at('proc-1.json'), whole.subarray(0, whole.length >> 1)); writeFileSync(at('proc-2.json'), '{"mine":1}'); writeFileSync(at(`${name}.gz`), 'mine');
    assert.deepEqual([packFiles(dir).left, files()], [2, ['proc-1.json', 'proc-2.json', name, `${name}.gz`].sort()], 'cut off, and a file of the user in the way');
    for (const f of ['proc-1.json', 'proc-2.json', `${name}.gz`]) rmSync(at(f));
    copyFileSync(at(name), at('keep')); assert.equal(packFiles(dir).files, 1); assert.deepEqual(files(), ['keep', `${name}.gz`]);
    assert.deepEqual(gunzipSync(readFileSync(at(`${name}.gz`))), whole); assert.deepEqual(load(dir), was);
    // Killed between the two steps: both forms are there, and the process counts once.
    copyFileSync(at('keep'), at(name)); assert.deepEqual(load(dir), was); writeFileSync(at(`${name}.gz.part`), gzipSync(whole).subarray(0, 900)); assert.deepEqual(load(dir), was);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
