// How many cores a command kept busy. First the sums, from counts that are written here. Then real programs with a known use, in Python and in Node: see
// patients/cores.py. PERFLY_PYTHON picks the Python, as in python-recorder.test.ts. Other programs can be busy on the machine of the test, so a test of a real
// program says nothing of how long it took.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coreBins, coresUse, crewParts, fewText, type CoresUse } from '../src/cores.ts';
import { analyze, type Analysis } from '../src/engine/index.ts';
import { load } from '../src/load.ts';
import type { Cores, Recording } from '../src/recording.ts';
import { record } from '../src/run.ts';
import { overview } from '../src/text.ts';

const MAC = process.platform === 'darwin', repo = join(import.meta.dirname, '..'), want = process.env.PERFLY_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;
const near = (got: number, want: number, room: number, what: string) => assert.ok(Math.abs(got - want) <= room, `${what}: ${got} is not ${want}`);
const bins = (cores: Cores[], t1: number, n: number, machineCpu?: [number, number][]) => { const b = coreBins({ meta: { end: t1, machineCpu }, cores } as unknown as Recording, 0, t1, n); return { busy: [...b.busy], ready: [...b.ready], others: [...b.others] }; };

test('the cores of all processes add up in each part of the time', () => {
  const one: Cores = { pid: 1, t: [0, 100], cpu: [0, 100], ready: [0, 0] }, two: Cores = { pid: 2, born: 50, t: [60, 100], cpu: [10, 30], ready: [0, 20] };
  assert.deepEqual(bins([one, two], 100, 2), { busy: [1, 1.6], ready: [0, 0.4], others: [0, 0] });
});
test('what a process used before its first row counts from when the system started it', () => assert.deepEqual(bins([{ pid: 1, born: 20, t: [40, 80], cpu: [20, 20] }], 80, 4).busy, [0, 1, 0, 0]));
test('a part of the time that is shorter than the rows has its share of them', () => assert.deepEqual(bins([{ pid: 1, t: [0, 100], cpu: [0, 50] }], 10, 2).busy, [0.5, 0.5]));
test('the other programs have what the machine used and this one did not', () => assert.deepEqual(bins([{ pid: 1, t: [0, 100], cpu: [0, 100] }], 100, 1, [[0, 5000], [100, 5300]]).others, [2]));

async function run(command: string[], f: (u: CoresUse, a: Analysis, text: string) => void) {
  const out = mkdtempSync(join(tmpdir(), 'perfly-cores-'));
  try { assert.equal(await record(command, { out, heap: false }), 0); const a = analyze(load(out)), u = coresUse(a); assert.ok(u); f(u, a, overview(a)); } finally { rmSync(out, { recursive: true, force: true }); }
}

test('Python: a part that runs alone, and then jobs in 3 places that sleep for half of their time', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-truth-')), truth = join(dir, 'truth.json'), main = join(dir, 'cores.py');
  try {
    // The program says its CPU time itself, so that the numbers of the recorder have something to agree with.
    writeFileSync(main, execFileSync('cat', [join(repo, 'patients', 'cores.py')], { encoding: 'utf8' }).replace('print(json.dumps(', `open(${JSON.stringify(truth)}, 'w').write(json.dumps(`));
    await run([python, main], (u, a, text) => {
      const cpu = JSON.parse(execFileSync('cat', [truth], { encoding: 'utf8' })).cpu * 1e6; near(u.cpu, cpu, 0.1 * cpu, 'CPU');
      assert.ok(u.most > 0.9 && u.most < 4, `at the most ${u.most}`);
      const [c] = u.crews; assert.equal(u.crews.length, 1); assert.equal(c.roots.length, 6); assert.equal(c.most, 3); assert.equal(c.waits[0][0], 'timer');
      const parts = Object.fromEntries(crewParts(c).map(p => [p.kind, p.us])); near(Object.values(parts).reduce((s, x) => s + x, 0), c.most * c.span, 0.02 * c.most * c.span, 'the parts');
      // Each job sleeps for as long as its computing took, so it waits for the timer for about as long as it ran or had no core.
      assert.ok(parts.wait > 0.5 * parts.ran, `waited ${parts.wait}, ran ${parts.ran}`);
      assert.ok(u.few.us > 450_000, `one core or less for ${u.few.us}`); assert.match(fewText(a, u), /Then ran: compute[^,]* \(cores\.py:\d+\) \d/); assert.match(text, /^Cores: \d+\.\d busy on average/m); assert.match(text, /6 × python\S* .*3 at once at the most/i);
      if (MAC) assert.ok(u.ready !== undefined && u.ghz! > 0.5 && u.ghz! < 6 && u.instructions! > 1e9, `${u.ready} ${u.ghz} ${u.instructions}`); else assert.equal(u.ready, undefined);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('macOS: more jobs than cores wait for a core, and not for something unknown', { skip: !MAC, timeout: 60_000 }, () => run([python, join(repo, 'patients', 'cores.py'), 'crowd', '40'], u => {
  const [c] = u.crews, parts = Object.fromEntries(crewParts(c).map(p => [p.kind, p.us])); assert.ok(u.ready! > u.cpu, `ready ${u.ready}, ran ${u.cpu}`); assert.ok(parts.core > 2 * (parts.wait ?? 0), JSON.stringify(parts));
}));

const SPIN = 'const used = () => { const u = process.cpuUsage(); return u.user + u.system; }; let n = 0; while (used() < 600000) for (let i = 0; i < 1e5; i++) n += i % 7;';
test('Node: two children side by side, and another program beside them', { timeout: 60_000 }, async () => {
  const other = spawn(process.execPath, ['-e', 'for (;;);'], { stdio: 'ignore' });
  try {
    await run([process.execPath, '-e', `const { spawn } = require('node:child_process'); for (let i = 0; i < 2; i++) spawn(process.execPath, ['-e', ${JSON.stringify(SPIN)}]);`], u => {
      assert.ok(u.cpu > 1_200_000 && u.cpu < 1_700_000, `CPU ${u.cpu}`); assert.equal(u.crews[0]?.roots.length, 2); assert.equal(u.crews[0].most, 2); assert.ok(u.others! > 0.4, `others ${u.others}`);
    });
  } finally { other.kill(); }
});
