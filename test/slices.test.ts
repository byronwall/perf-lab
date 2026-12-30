// The full collections that perfly runs itself, the slices of samples between them, and the lines that put something in a variable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { allocators, keeps, memory } from '../src/memory.ts';
import { names } from '../src/declared.ts';
import { heapsRead, record } from '../src/run.ts';
import type { Recording } from '../src/recording.ts';

/** An event that keeps what it makes, every 150 ms. */
const GROWS = `import { root } from ${JSON.stringify(join(import.meta.dirname, '../sdk/js/index.js'))};
const sleep = ms => new Promise(r => setTimeout(r, ms)), saved = new Map(), spin = ms => { const end = performance.now() + ms; let s = 0; while (performance.now() < end) s++; return s; };
for (let k = 0; k < 25; k++) { await root('save', async () => { await sleep(1); spin(4); saved.set(k, Array.from({ length: 4000 }, (_, i) => ({ at: i + 0.5, text: \`\${k} \${i}\` }))); }); await sleep(150); }
`;

test('the collections that perfly runs are its own, stay within the budget, and cut the samples in slices without a gap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-slices-')), file = join(dir, 'program.mjs'), out = join(dir, 'out'); writeFileSync(file, GROWS); let rec: Recording;
  try { assert.equal(await record([process.execPath, file], { out, heap: true }), 0); await heapsRead(out); rec = load(out); } finally { rmSync(dir, { recursive: true, force: true }); }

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

test('the lines that put something in a variable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-places-')), file = join(dir, 'a.ts');
  // After each line: whether it can put something in one of them.
  const lines: [string, 'yes' | 'no'][] = [
    ['m.set(k, v)', 'yes'], ['l.push(1)', 'yes'], ['l.unshift(v)', 'yes'], ['s.add(k)', 'yes'], ['l.splice(0, 1, v)', 'yes'], ['o[k] = v', 'yes'], ['o.list = [v]', 'yes'], ['l = [...l, v]', 'yes'], ['m.get(k)!.rows.push(v)', 'yes'], ['(o[k] ??= []).push(v)', 'yes'], ['text += k', 'yes'],
    ['l.push(...(v as number[]))', 'yes'], ['l = l.concat(v)', 'yes'], ['o.some = v', 'yes'],
    ['l = []', 'no'], ['l.length = 0', 'no'], ['l.splice(0, 1)', 'no'], ['m.clear()', 'no'], ['l = l.filter(Boolean)', 'no'], ['o[k] = n + 1', 'no'], ['m.set(k, Date.now())', 'no'], ['o.on = true', 'no'], ['o.at = new Date()', 'no'], ['o.state = "done"', 'no'], ['m.set(k, m.get(k)!)', 'no'],
  ];
  try {
    writeFileSync(file, ['const m = new Map<string, any>(), s = new Set(), o: any = {}; let l: any[] = [], text = "";', ...lines.map(([t], i) => `function f${i}(k: string, v: any, n: number) { ${t}; }`)].join('\n'));
    const of = names(file), all = ['m', 's', 'o', 'l', 'text'].flatMap(n => of(n, undefined, true)!.adds);
    assert.deepEqual(lines.map(([t], i) => [t, all.includes(i + 2) ? 'yes' : 'no']), lines);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
