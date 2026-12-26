// Which events were seen adding to a variable. The truth is in the source of each program: who calls what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { limitOf, seenAdding } from '../src/likely.ts';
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
/** What each event does is its name: `x.add` runs a line that adds to `x`, and all others run a line of the same variable that does not. */
const LINES = `${START}
const queue = [], tried = [], pages = new Map(), seen = new Map(), started = new Map();
const last = { at: 0, rows: null };
function put(k) { spin(3); queue.push(row(k)); }
function take() { spin(6); queue.splice(0, 1); queue.length = Math.min(queue.length, 9); }
function some(l) { spin(4); tried.push(...l); }
function page(k) { const had = pages.get(k); if (had) { spin(6); return had; } spin(4); pages.set(k, draw(k)); }
function draw(k) { spin(4); return row(k); }
function first(k) { spin(3); seen.set(k, row(k)); }
function again(k) { spin(6); const s = seen.get(k); seen.delete(k); seen.set(k, s); s.at = Date.now(); }
function fill(k) { spin(3); last.rows = [row(k)]; }
function touch() { spin(6); last.at = performance.now(); }
async function start(k) { spin(3); started.set(k, row(k)); await root('started.wait', async () => { for (let i = 0; i < 9; i++) { await sleep(0); spin(1); } }); }
const go = (name, f) => root(name, async () => { await sleep(1); await f(); });
for (let k = 0; k < 12; k++) {
  await go('queue.add', () => { put(k); }); if (k % 2) await go('queue.take', () => { take(); });
  await go('tried.none', () => { some([]); }); await go('tried.some', () => { some([row(k)]); });
  await go('pages.add', () => { page(k); }); await go('pages.read', () => { page(k); });
  await go('seen.add', () => { first(k); }); await go('seen.again', () => { again(k); });
  await go('last.add', () => { fill(k); }); await go('last.touch', () => { touch(); });
  await go('started.add', () => start(k));
}
`;
async function run(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-likely-')), file = join(dir, 'program.mjs'), out = join(dir, 'out'); writeFileSync(file, text);
  try {
    assert.equal(await record([process.execPath, file], { out }), 0); const rec = load(out), k = rec.kept[0], of = (name: string) => k.variables.find(v => v.name === name)!;
    return { rec, k, of, seen: (name: string) => seenAdding(rec, k.pid, of(name)) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('likely: two events that always run together, and one that adds', async () => {
  const { rec, seen } = await run(TOGETHER), l = seen('saved'); assert.deepEqual(l.map(x => x.name), ['save']); assert.ok(l[0].hits >= 25);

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

test('likely: only an event that ran a line that adds is seen adding', async () => {
  const { of, seen } = await run(LINES), names = (n: string) => seen(n).map(x => x.name);
  for (const n of ['queue', 'pages', 'seen', 'last']) assert.deepEqual(names(n), [`${n}.add`]);
  assert.deepEqual(names('started'), ['started.add'], 'an event that starts in the function that adds did not run it');
  // A list that is pushed can be empty, and nothing shows whether it was.
  assert.deepEqual(names('tried'), []); assert.match(limitOf([], of('tried')), /can also add nothing/);
});

test('likely: the forms that add', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-places-')), file = join(dir, 'a.ts');
  // After each line: whether it adds each time that it runs, only maybe, or not at all.
  const lines: [string, 'yes' | 'maybe' | 'no'][] = [
    ['m.set(k, v)', 'yes'], ['l.push(1)', 'yes'], ['l.unshift(v)', 'yes'], ['s.add(k)', 'yes'], ['l.splice(0, 1, v)', 'yes'], ['o[k] = v', 'yes'], ['o.list = [v]', 'yes'], ['l = [...l, v]', 'yes'], ['m.get(k)!.rows.push(v)', 'yes'], ['(o[k] ??= []).push(v)', 'yes'], ['text += k', 'yes'],
    ['l.push(...(v as number[]))', 'maybe'], ['l = l.concat(v)', 'maybe'], ['o.some = v', 'maybe'],
    ['l = []', 'no'], ['l.length = 0', 'no'], ['l.splice(0, 1)', 'no'], ['m.clear()', 'no'], ['l = l.filter(Boolean)', 'no'], ['o[k] = n + 1', 'no'], ['m.set(k, Date.now())', 'no'], ['o.on = true', 'no'], ['o.at = new Date()', 'no'], ['o.state = "done"', 'no'], ['m.set(k, m.get(k)!)', 'no'],
  ];
  try {
    writeFileSync(file, ['const m = new Map<string, any>(), s = new Set(), o: any = {}; let l: any[] = [], text = "";', ...lines.map(([t], i) => `function f${i}(k: string, v: any, n: number) { ${t}; }`)].join('\n'));
    const of = names(file), all = ['m', 's', 'o', 'l', 'text'].map(n => of(n, undefined, true)!), at = (i: number) => all.some(v => v.code!.some(p => p.line === i + 2)) ? 'yes' : all.some(v => v.adds.includes(i + 2)) ? 'maybe' : 'no';
    assert.deepEqual(lines.map(([t], i) => [t, at(i)]), lines);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
