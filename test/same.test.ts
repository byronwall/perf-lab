/** The recorder must not change a program: the output and the end are the same with it and without it. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const programs: Record<string, string[]> = {
  'a failed exit': ['node', '-e', 'process.exitCode = 7'],
  'an exception': ['node', '-e', 'setTimeout(() => { throw new Error("no") }, 2)'],
  'a signal': ['node', '-e', 'process.kill(process.pid, "SIGTERM"); setTimeout(() => {}, 1500)'],
  'a flag that Node refuses': ['node', '--not-a-valid-flag'],
  'a child process that does not start': ['node', '-e', 'require("child_process").spawn("no-such-tool-42")'],
  'a file write that nobody awaits': ['node', '-e', 'process.on("unhandledRejection", e => { console.log(e.code); process.exitCode = 8 }); require("fs/promises").writeFile("/no/such/folder/x", "")'],
  'two rejections in order': ['node', '-e', 'const s = AbortSignal.abort(); const m = async () => s.throwIfAborted(); Promise.all([require("fs/promises").writeFile("x", "", { signal: s }), m()]).catch(e => console.log(e.code))'],
  'a Python exit': ['python3', '-c', 'print("out"); raise SystemExit(9)'],
};
for (const [name, cmd] of Object.entries(programs)) test(name, () => {
  const alone = spawnSync(cmd[0], cmd.slice(1), { encoding: 'utf8' });
  const out = mkdtempSync(join(tmpdir(), 'perf-lab-same-')), lab = spawnSync('node', ['src/cli.ts', 'why', '--out', out, '--', ...cmd], { encoding: 'utf8' });
  assert.deepEqual([lab.status, lab.signal], [alone.status, alone.signal]);
  assert.ok(lab.stdout.startsWith(alone.stdout), `${alone.stdout} / ${lab.stdout.slice(0, 200)}`);
});
