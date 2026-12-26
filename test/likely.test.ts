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
  assert.equal(f.how, 'seen'); assert.ok(f.hits >= 25); assert.deepEqual(f.of.map(x => [x.name, x.share]), [['save', 1]]); assert.deepEqual(f.also, []); assert.equal(f.of[0].all, 25);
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
  // `draw` is called only on the way to the line that adds, so it shows who added. `read` was in the same function for longer.
  assert.deepEqual(pages.of.map(x => x.name), ['warm']); assert.deepEqual(pages.also.map(x => x.name), ['read']); assert.equal(pages.of[0].share, undefined);
  // It says what it rests on, and does not count `read` for what stays.
  assert.deepEqual(leftBehind(k, of).rows, []); assert.match(restsOn(pages, k.variables.find(v => v.name === 'pages')!), /^The code that adds to it was seen .* no share|too few for a share/);
  // Nothing in `notes` shows that a call added, unless a sample hit `row` under it. Then it was `warm`.
  assert.ok(notes.of.every(x => x.name === 'warm' && x.share === undefined)); assert.ok(notes.also.some(x => x.name === 'read'));
  // Other files can add to what is exported, so there is a name and no share.
  assert.deepEqual([open.outside, open.of.map(x => [x.name, x.share])], [true, [['read', undefined]]]);
});

test('likely: the places that add', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-places-')), file = join(dir, 'a.ts');
  try {
    writeFileSync(file, ['const a = new Map<string, { l: number[] }>(), b: number[] = [], c = new Set();', 'const add = (k: string) => a.set(k, { l: [] });', 'function more(k: string) {', '  const s = a.get(k)!;', '  s.l.push(1);', '}', 'function given() { return b; }',
      'const p = () => c.add(1), q = () => c.has(1); [1].map(() => c.add(2)).map(() => 3);', 'function one(k: string) { if (a.has(k)) return; a.delete(k); }'].join('\n'));
    const of = names(file), at = (name: string) => of(name, undefined, true)!.code!;
    assert.deepEqual(at('a').places.map(p => [p.line, p.name, !!p.only]), [[2, 'add', false], [5, 'more', false]], 'also through what it holds'); assert.equal(at('a').outside, false);
    assert.equal(at('b').outside, true, 'it is returned');
    assert.deepEqual(at('c').places.map(p => [p.name, p.unclear]), [['p', false], ['', true]], 'two functions with no name on one line');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
