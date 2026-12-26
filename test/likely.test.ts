// Which event fills a variable. The truth is in the source of each program: who calls what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filledBy, leftBehind, restsOn, rises, type Filled } from '../src/likely.ts';
import { load } from '../src/load.ts';
import { allocators, keeps, memory } from '../src/memory.ts';
import { names } from '../src/declared.ts';
import { record } from '../src/run.ts';

const SDK = JSON.stringify(join(import.meta.dirname, '../sdk/js/index.js')), START = `import { root } from ${SDK};
const sleep = ms => new Promise(r => setTimeout(r, ms)), spin = ms => { const end = performance.now() + ms; let s = 0; while (performance.now() < end) s++; return s; };
const row = k => Array.from({ length: 4000 }, (_, i) => ({ at: i + 0.5, text: \`\${k} \${i}\` }));
`;
/** `list` runs each time that `save` runs, for longer, and makes more. Only `save` keeps something. */
const TOGETHER = `${START}
const saved = new Map();
function keepIt(k) {
  const rows = row(k); spin(4);
  saved.set(k, rows);
}
function show(k) { spin(8); return saved.size + row(k).length + row(-k).length; }
for (let k = 0; k < 25; k++) { await Promise.all([root('save', async () => { await sleep(1); keepIt(k); }), root('list', async () => { await sleep(1); show(k); })]); await sleep(150); }
`;
/** `read` only reads. For \`pages\` and \`notes\` it uses the function that also adds, and is in it for much longer than \`warm\`, which adds. */
const READS = `${START}
const pages = new Map(), notes = new Map();
export const open = [];
function draw(k) { spin(12); return row(k); }
function page(k) {
  const had = pages.get(k);
  if (had) { spin(6); return had; }
  const made = draw(k);
  pages.set(k, made);
  return made;
}
function note(k) { let n = notes.get(k); spin(3); if (!n) notes.set(k, n = row(k)); return n; }
function log(k) { spin(3); open.push(row(k)); }
await root('warm', async () => { await sleep(1); for (let k = 0; k < 4; k++) { page(k); note(k); } });
for (let k = 0; k < 25; k++) { await root('read', async () => { await sleep(1); page(k % 4); note(k % 4); log(k); }); await sleep(20); }
`;
/** One cause for each variable. Only an event with a name that ends in `add` puts in data that is there at the end. */
const MIXED = `${START}
const queue = [], tried = [], sized = [], batch = [], started = new Map(), config = JSON.parse(JSON.stringify({ all: row('c') })); let waiting = [], timer;
function put(k) { spin(3); queue.push(row(k)); }
function take() { spin(6); queue.splice(0, 1); }
function each(l) { spin(4); for (const x of l) tried.push(x); }
function big(k) { spin(2); sized.push(row(k)); }
function small(k) { spin(6); sized.push(k); }
function ask(k) { return new Promise(ok => { waiting.push([k, ok]); timer ??= setTimeout(write, 3); }); }
function write() { timer = undefined; const l = waiting; waiting = []; for (const [k, ok] of l) { spin(4); batch.push(row(k)); ok(); } }
async function start(k) { started.set(k, row(k)); await root('started.wait', async () => { for (let i = 0; i < 12; i++) await sleep(0); }); }
function flag(k) { spin(4); config[k] = true; }
const go = (name, f) => root(name, async () => { await sleep(1); await f(); });
await go('started.add', () => start(1));
for (let k = 0; k < 15; k++) {
  await go('queue.add', () => { put(k); }); if (k % 2) await go('queue.take', () => { take(); });
  await go('tried.add', () => { each([row(k)]); }); await go('tried.none', () => { each([]); });
  await go('sized.add', () => { big(k); }); await go('sized.small.add', () => { small(k); });
  await Promise.all([go('batch.a.add', () => ask(k)), go('batch.b.add', () => ask(-k))]);
  await go('config.flag', () => { flag(k); });
}
`;
async function run(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-likely-')), file = join(dir, 'program.mjs'), out = join(dir, 'out'); writeFileSync(file, text);
  try {
    assert.equal(await record([process.execPath, file], { out }), 0); const rec = load(out), k = rec.kept[0];
    for (const v of k.variables) assert.deepEqual(v.adds, [...new Set(v.code!.places.map(p => p.line))], 'the lines on the page are the lines behind the event');
    const of = k.variables.map(v => filledBy(rec, k.pid, v));
    return { rec, k, of, by: (name: string): Filled => of[k.variables.findIndex(v => v.name === name)] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('likely: two events that always run together, and one that adds', async () => {
  const { rec, k, of, by } = await run(TOGETHER), f = by('saved');
  assert.equal(f.how, 'seen'); assert.ok(f.hits >= 25); assert.deepEqual(f.of.map(x => x.name), ['save']); assert.equal(f.one, true); assert.deepEqual(f.also, []); assert.equal(f.of[0].all, 25);
  // What rises cannot tell them apart: that is why it never picks.
  const r = rises(rec, k.pid), one = (n: string) => { const { name: _, ...x } = r.find(x => x.name === n)!; return x; }; assert.deepEqual(one('save'), one('list'));
  const left = leftBehind(k, of), kept = k.variables.reduce((s, v) => s + v.bytes, 0) + k.smaller.bytes; assert.equal(left.rows.reduce((s, x) => s + x.bytes, 0) + left.unknown, kept); assert.equal(left.total, kept);
  assert.deepEqual(left.rows.map(x => x.name), ['save']); assert.equal(left.rows[0].bytes, k.variables.find(v => v.name === 'saved')!.bytes);

  // The collections that perfly ran. They are no work of the program, no run is in one, and what they left says that it grows.
  const m = memory(rec), ours = rec.pauses.filter(p => p.ours), end = rec.meta.end; assert.ok(ours.length >= 2);
  assert.equal(m.collections(0, end).filter(p => p.ours).length, 0); assert.equal(ours.filter(p => rec.runs.some(r => r.t0 < p.t1 && r.t1 > p.t0)).length, 0);
  assert.ok(ours.every(p => p.after > 0 && p.before >= p.after)); assert.equal(keeps(rec, m)!.trend, 'grows');
  // The budget, at the end of each slice. One that took much longer than the others is the machine's: only the sum of the others is ours to hold.
  const us = ours.map(p => p.t1 - p.t0), usual = [...us].sort((a, b) => a - b)[us.length >> 1]; let sum = 0; ours.forEach((p, i) => { sum += Math.min(us[i], usual * 2); assert.ok(sum <= p.t1 * 0.02, `${sum} us of ${p.t1}`); });
  // The slices have no gap but the time that ends each, and together they are the whole list.
  const all = allocators(rec), cuts = [...new Set(rec.allocs.map(x => x.t0))].sort((a, b) => a - b), parts = cuts.map(t => allocators(rec, undefined, [t, t + 1]));
  assert.equal(parts.reduce((s, p) => s + p.sum, 0), all.sum); assert.ok(parts.every((p, i) => p.from === cuts[i] && (i + 1 === cuts.length || p.to <= cuts[i + 1])));
});

test('likely: an event that only reads is not named', async () => {
  const { k, of, by } = await run(READS), pages = by('pages'), notes = by('notes'), open = by('open');
  // Both were in `page`, which can end before the line that adds. Nothing shows which one came to it.
  assert.deepEqual([pages.how, pages.of], ['maybe', []]); assert.ok(pages.also.some(x => x.name === 'read')); assert.match(restsOn(pages, k.variables.find(v => v.name === 'pages')!), /^Not known\. Read .*Nothing shows/);
  // For `notes`, only a sample in `row` under the line that adds shows it. Then it was `warm`.
  assert.ok(notes.of.every(x => x.name === 'warm') && !notes.one); assert.ok(notes.also.some(x => x.name === 'read'));
  // Other files can add to what is exported.
  assert.deepEqual([open.how, open.of], ['unknown', []]); assert.deepEqual(leftBehind(k, of).rows, []);
});

test('likely: no event is named that adds nothing', async () => {
  const { k, of, by } = await run(MIXED), named = (n: string) => by(n).of.map(x => x.name).sort();
  assert.deepEqual([named('queue'), by('queue').one], [['queue.add'], true], 'to take out is not to add');
  assert.deepEqual([named('tried'), by('tried').how], [[], 'maybe'], 'a loop can end before it begins');
  assert.deepEqual([named('sized'), by('sized').one], [['sized.add', 'sized.small.add'], false], 'time says nothing about bytes');
  assert.deepEqual([named('batch'), by('batch').how], [[], 'unknown'], 'one event wrote what two had put there');
  assert.ok(named('started').every(n => n === 'started.add'), 'an event that starts in the function that adds is not the one that ran it');
  assert.deepEqual([named('config'), by('config').how], [[], 'unknown'], 'it had data from its start');
  assert.ok(leftBehind(k, of).rows.every(r => r.name === 'queue.add' || r.name === 'started.add'));
});

test('likely: the places that add', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-places-')), file = join(dir, 'a.ts');
  try {
    writeFileSync(file, ['const a = new Map<string, { l: number[] }>(), b: number[] = [], c = new Set();', 'const add = (k: string) => a.set(k, { l: [] });', 'function more(k: string) {', '  const s = a.get(k)!;', '  s.l.push(1);', '}', 'function given() { return b; }',
      'const p = () => c.add(1), q = () => c.has(1); [1].map(() => c.add(2)).map(() => 3);', 'function one(k: string) { if (a.has(k)) return; a.delete(k); } add("");',
      // Each of these can get data in a way that no line of its own shows, so no event is named.
      'type R = { id: string; l: number[] }; const d = new Map<string, R>(), e = new Map<string, R>(), g = { l: [] as R[] }, h: R[] = [], i = new Map<string, R>();', 'const made = (k: string) => { const r = { id: k, l: [] as number[] }; d.set(k, r); return r; }; made("").l.push(1);', 'function part(k: string) { e.set(k, { id: k, l: [] }); return [...e.values()].map(x => x.l); }', 'g.l.push({ id: "", l: [] }); other(g.l);',
      'function put(r: R) { h.push(r); i.set(r.id, r); }',
      // Here all uses are known: it moves an entry, empties a list, and gives only a text.
      'const m = new Map<string, R>(); function fresh(k: string) { m.set(k, { id: k, l: [] }); }', 'function see(k: string) { const r = m.get(k); if (r) { m.delete(k); m.set(k, r); r.l.length = 0; } return r?.id; }'].join('\n'));
    const of = names(file), at = (name: string) => of(name, undefined, true)!.code!;
    assert.deepEqual(at('a').places.map(p => [p.line, p.name, !!p.only]), [[2, 'add', false], [5, 'more', false]], 'also through what it holds'); assert.equal(at('a').why, undefined);
    assert.match(at('b').why!, /to other code/, 'it is returned');
    assert.deepEqual(at('c').places.map(p => [p.name, p.unclear]), [['p', false], ['', true]], 'two functions with no name on one line');
    for (const n of ['d', 'e', 'g', 'h', 'i']) assert.ok(at(n).places.length && at(n).why, n);
    assert.deepEqual([at('m').why, at('m').places.map(p => p.name)], [undefined, ['fresh']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
