/** The recorder must not change a program: the output and the end are the same with it and without it. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { load } from '../src/load.ts';

const programs: Record<string, string[]> = {
  'a failed exit': ['node', '-e', 'process.exitCode = 7'],
  'an exception': ['node', '-e', 'setTimeout(() => { throw new Error("no") }, 2)'],
  'a signal': ['node', '-e', 'process.kill(process.pid, "SIGTERM"); setTimeout(() => {}, 1500)'],
  'a flag that Node refuses': ['node', '--not-a-valid-flag'],
  'a child process that does not start': ['node', '-e', 'require("child_process").spawn("no-such-tool-42")'],
  'a file write that nobody awaits': ['node', '-e', 'process.on("unhandledRejection", e => { console.log(e.code); process.exitCode = 8 }); require("fs/promises").writeFile("/no/such/folder/x", "")'],
  'two rejections in order': ['node', '-e', 'const s = AbortSignal.abort(); const m = async () => s.throwIfAborted(); Promise.all([require("fs/promises").writeFile("x", "", { signal: s }), m()]).catch(e => console.log(e.code))'],
  'a Python program that the recorder cannot enter': ['python3', '-I', '-c', 'print(42)'],
  'a Python pipe that closed': ['python3', '-c', 'import os, signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL); os.kill(os.getpid(), signal.SIGPIPE)'],
  'a kill from outside': ['python3', '-c', 'import os; os.kill(os.getpid(), 9)'],
  'a Python exit': ['python3', '-c', 'print("out"); raise SystemExit(9)'],
};
for (const [name, cmd] of Object.entries(programs)) test(name, () => {
  const alone = spawnSync(cmd[0], cmd.slice(1), { encoding: 'utf8' });
  const out = mkdtempSync(join(tmpdir(), 'perf-lab-same-')), lab = spawnSync('node', ['src/cli.ts', 'why', '--out', out, '--', ...cmd], { encoding: 'utf8' });
  assert.deepEqual([lab.status, lab.signal], [alone.status, alone.signal]);
  assert.ok(lab.stdout.startsWith(alone.stdout), `${alone.stdout} / ${lab.stdout.slice(0, 200)}`);
});

/** Ctrl-C goes to the whole group of the terminal, so both the program and perf-lab get it. */
const interrupted = (cmd: string[]) => new Promise<unknown[]>(ok => {
  const p = spawn(cmd[0], cmd.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  p.stdout.once('data', () => process.kill(-p.pid!, 'SIGINT')); p.stdout.resume(); p.once('exit', (code, signal) => ok([code, signal]));
});
for (const [name, cmd] of Object.entries({
  Python: ['python3', '-c', 'import time; print("ready", flush=True); time.sleep(10)'],
  Node: ['node', '-e', 'console.log("ready"); setTimeout(() => {}, 1e4)'],
  'Node that handles it': ['node', '-e', 'process.on("SIGINT", () => process.exit(5)); console.log("ready"); setTimeout(() => {}, 1e4)'],
})) test(`Ctrl-C in ${name}`, async () => {
  assert.deepEqual(await interrupted(['node', 'src/cli.ts', 'why', '--out', mkdtempSync(join(tmpdir(), 'perf-lab-same-')), '--', ...cmd]), await interrupted(cmd));
});

test('a file call that was cancelled before it began takes no time', () => {
  const out = mkdtempSync(join(tmpdir(), 'perf-lab-same-'));
  spawnSync('node', ['src/cli.ts', 'why', '--out', out, '--', 'node', '-e', `const fs = require('fs/promises'), wait = ms => new Promise(r => setTimeout(r, ms));
    (async () => { await fs.readFile('package.json', { signal: AbortSignal.abort() }).catch(() => {}); await wait(200); await fs.readFile('package.json'); })()`]);
  const calls = load(out).spans.filter(s => /package.json/.test(JSON.stringify(s)));
  assert.equal(calls.length, 2);
  for (const c of calls) assert.ok(c.t1 - c.t0 > 0 && c.t1 - c.t0 < 100_000, `${c.t1 - c.t0} us`);
});
