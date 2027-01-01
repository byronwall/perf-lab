// Whether the CPU shares of Python are true. patients/shares.py times each of its parts with the CPU clock of the thread, and prints the shares.
// PERFLY_PYTHON picks the Python, as in python-recorder.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cpuTable } from '../src/engine/cpu.ts';
import { load, saveInfo } from '../src/load.ts';
import type { Recording } from '../src/recording.ts';
import { recorderEnv } from '../src/run.ts';
import { busyText } from '../src/text.ts';

const repo = join(import.meta.dirname, '..'), want = process.env.PERFLY_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;
/** Runs a program with the recorder. Gives what it printed, and the recording. */
function run(file: string, args: string[] = []) {
  const out = mkdtempSync(join(tmpdir(), 'perfly-shares-'));
  try {
    const env = recorderEnv(out);
    saveInfo(out, { title: 't', command: 't', date: '', machine: '' });
    const said = execFileSync(python, [file, ...args], { env, encoding: 'utf8' });
    return { said, rec: load(out) };
  } finally { rmSync(out, { recursive: true, force: true }); }
}
const together = (gaps: string[]) => gaps.filter(g => /More than one thread used the CPU/.test(g)).length;

test('Python: each part has the share of the CPU that it took, also one that lets the GIL go at each call', () => {
  const { said, rec } = run(join(repo, 'patients/shares.py'), ['4']), truth: Record<string, number> = JSON.parse(said), { rows, sampled } = cpuTable(rec);
  // Without a free core for the sampler, a call that lets the GIL go gets too much: up to 22 points were seen. The recording shows that by itself: the program, which only computes, then had no core for a part of its time.
  // Each limit finds the old error, where `lets_go` had 97% in place of 11%.
  const ran = sampled / (rec.roots[0].t1 - rec.roots[0].t0), limit = ran > 0.9 ? 0.08 : 0.35;
  for (const [name, share] of Object.entries(truth)) {
    const got = rows.find(r => r.name === name)?.share ?? 0;
    assert.ok(Math.abs(got - share) < limit, `${name} took ${share.toFixed(3)} and has ${got.toFixed(3)}. The program had a core for ${ran.toFixed(2)} of its time`); // about 800 samples: 0.08 is over 4 times their spread
  }
  assert.equal(together(rec.meta.gaps), 0);
});

test('a busy machine: the words for a Python program say that its shares are rough, and those for Node that they hold', () => {
  const rec = (runtime: 'node' | 'python') => ({ threads: [{ name: 'main', pid: 1, runtime, loop: false }] }) as unknown as Recording;
  assert.match(busyText(rec('python')), /CPU shares of Python functions are rough/); assert.match(busyText(rec('node')), /^Shares hold/);
});

const SWITCH = `
import sys, threading, time
if len(sys.argv) > 1: sys.setswitchinterval(float(sys.argv[1]))
def spin(s):
    end = time.perf_counter() + s
    while time.perf_counter() < end: pass
spin(.2); alone = sys.getswitchinterval()
l = [threading.Thread(target=spin, args=(.6,)) for _ in range(2)]
[t.start() for t in l]; time.sleep(.4); many = sys.getswitchinterval(); [t.join() for t in l]
print(alone, many)
`;
// With a longer interval of the program, the sampler gets the GIL later. Then there are few looks, as on a machine where it wakes late.
for (const interval of [0.005, 0.05]) test(`Python: threads that are busy together take turns as without perfly, each ${interval * 1000} ms, and the recording says what its shares are worth`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-switch-')), file = join(dir, 'switch.py');
  try {
    writeFileSync(file, SWITCH);
    const { said, rec } = run(file, interval === 0.005 ? [] : [`${interval}`]), [alone, many] = said.split(/\s+/).map(Number);
    assert.ok(alone < 0.0011, `${alone}`); // 1 µs, and up to 1 ms on a machine where a look costs more
    assert.ok(Math.abs(many - interval) < 1.5e-6, `${many}`);
    assert.equal(together(rec.meta.gaps), 1, `${rec.samples.length} samples`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Python: threads that were busy together and ended before the next look count, by the CPU time of the process', () => {
  const out = execFileSync(python, ['-c', `
import time, perfly_record as R
def spin(s):
    end = time.process_time() + s
    while time.process_time() < end: pass
t = R.Turns(); t.alone = R.ALONE
spin(.2); t.busy(1, 200000)
spin(.005); t.busy(2, 5000)
spin(.2); t.busy(0, 0) # the sampler got no turn, and no look has the 200 ms of the threads
print(t.shared, t.all)
`], { encoding: 'utf8', env: { ...process.env, PERFLY_OUT: '', PYTHONPATH: join(import.meta.dirname, '../record/python') } }), [shared, all] = out.split(' ').map(Number);
  assert.ok(shared > 190_000 && shared < 0.7 * all && all > 390_000, out);
});
