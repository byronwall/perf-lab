/** The recorder must not change a program: the output and the end are the same with it and without it. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { analyze } from '../src/engine/index.ts';
import { load } from '../src/load.ts';

const end = (cmd: string[]) => new Promise<{ status: number | null; signal: string | null; stdout: string }>(ok => {
  const p = spawn(cmd[0], cmd.slice(1), { stdio: ['ignore', 'pipe', 'ignore'] }); let stdout = '';
  p.stdout.on('data', d => stdout += d); p.once('close', (status, signal) => ok({ status, signal, stdout }));
});
describe('the same with and without the recorder', { concurrency: 4 }, () => {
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
for (const [name, cmd] of Object.entries(programs)) test(name, async () => {
  const alone = await end(cmd);
  const out = mkdtempSync(join(tmpdir(), 'perfly-same-')), lab = await end(['node', 'src/cli.ts', 'why', '--out', out, '--', ...cmd]);
  assert.deepEqual([lab.status, lab.signal], [alone.status, alone.signal]);
  assert.ok(lab.stdout.startsWith(alone.stdout), `${alone.stdout} / ${lab.stdout.slice(0, 200)}`);
});

/** Ctrl-C goes to the whole group of the terminal, so both the program and perfly get it. */
const interrupted = (cmd: string[]) => new Promise<unknown[]>(ok => {
  const p = spawn(cmd[0], cmd.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  p.stdout.once('data', () => process.kill(-p.pid!, 'SIGINT')); p.stdout.resume(); p.once('exit', (code, signal) => ok([code, signal]));
});
for (const [name, cmd] of Object.entries({
  Python: ['python3', '-c', 'import time; print("ready", flush=True); time.sleep(10)'],
  Node: ['node', '-e', 'console.log("ready"); setTimeout(() => {}, 1e4)'],
  'Node that handles it': ['node', '-e', 'process.on("SIGINT", () => process.exit(5)); console.log("ready"); setTimeout(() => {}, 1e4)'],
})) test(`Ctrl-C in ${name}`, async () => {
  assert.deepEqual(await interrupted(['node', 'src/cli.ts', 'why', '--out', mkdtempSync(join(tmpdir(), 'perfly-same-')), '--', ...cmd]), await interrupted(cmd));
  assert.deepEqual(await interrupted(['node', 'src/cli.ts', 'why', '--seconds', '8', '--out', mkdtempSync(join(tmpdir(), 'perfly-same-')), '--', ...cmd]), await interrupted(cmd), 'with --seconds');
});

/** After the time is over, perfly stops the program: that is a success, but not if somebody else killed it. */
const timed = (cmd: string[], kill?: number) => new Promise<unknown[]>(ok => {
  const p = spawn('node', ['src/cli.ts', 'why', '--seconds', '1', '--out', mkdtempSync(join(tmpdir(), 'perfly-same-')), '--', ...cmd], { stdio: ['ignore', 'pipe', 'ignore'] });
  p.stdout.once('data', d => { if (kill) setTimeout(() => process.kill(+String(d), 'SIGKILL'), kill); }); p.once('exit', (code, signal) => ok([code, signal]));
});
const busy = ['node', '-e', 'console.log(process.pid); const end = Date.now() + 12000; while (Date.now() < end);'];
test('a program that perfly stops', async () => {
  const slow = ['python3', '-c', 'import signal, time; signal.signal(signal.SIGTERM, lambda *a: time.sleep(9)); time.sleep(12)'];
  const deaf = ['node', '-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 100)'];
  assert.deepEqual(await Promise.all([timed(['node', '-e', 'setInterval(() => {}, 100)']), timed(slow), timed(deaf), timed(busy, 6500)]), [[0, null], [0, null], [0, null], [null, 'SIGKILL']]);
});

test('a file call that was cancelled before it began takes no time', async () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-same-'));
  await end(['node', 'src/cli.ts', 'why', '--out', out, '--', 'node', '-e', `const fs = require('fs/promises'), wait = ms => new Promise(r => setTimeout(r, ms));
    (async () => { await fs.readFile('package.json', { signal: AbortSignal.abort() }).catch(() => {}); await wait(200); await fs.readFile('package.json'); })()`]);
  const calls = load(out).spans.filter(s => /package.json/.test(JSON.stringify(s)));
  assert.equal(calls.length, 2);
  for (const c of calls) assert.ok(c.t1 - c.t0 > 0 && c.t1 - c.t0 < 100_000, `${c.t1 - c.t0} us`);
});

for (const [what, body] of Object.entries({ fails: "throw new Error('no')", 'gives the list of calls': 'return calls', 'gives text': "return 'Error\\n' + calls.map(c => '    at ' + c).join('\\n').replaceAll('work', 'mapped')" })) test(`a program whose own function for the text of a stack ${what} keeps its recording, with source lines`, async () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-same-')), name = what === 'gives text' ? 'mapped' : 'work';
  await end(['node', 'src/cli.ts', 'why', '--out', out, '--', 'node', '-e', `Error.prepareStackTrace = (e, calls) => { ${body} };
    async function work() { await require('fs/promises').readFile('package.json'); await new Promise(r => setTimeout(r, 5)); } work()`]);
  const rec = load(out);
  assert.ok(rec.nodes.some(n => n.stack >= 0 && rec.stacks[n.stack].some(f => rec.frames[f].name === name)));
  assert.deepEqual(rec.meta.gaps, []);
});
});

test('statements of node:sqlite have their line, a loop of one is one span, and a write between two reads ends a repeat', async () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-same-'));
  await end(['node', 'src/cli.ts', 'why', '--no-heap', '--out', out, '--', 'node', '-e', `const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(':memory:'); db.exec('create table t (v int)');
    const add = db.prepare('insert into t values (?)'), sum = db.prepare('select sum(v) from t'), n = db.prepare('select count(*) from t');
    function fill() { for (let i = 0; i < 500; i++) add.run(i); } function total() { return sum.get(); }
    fill(); for (let i = 0; i < 9; i++) { n.get(); add.run(i); } for (let i = 0; i < 9; i++) total();`]);
  const rec = load(out), fills = rec.spans.filter(s => s.attrs.times === 500);
  assert.deepEqual(fills.map(s => rec.frames[rec.stacks[s.stack!].at(-1)!].name), ['fill']);
  const { findings } = analyze(rec).again();
  assert.deepEqual(findings.map(f => [f.whats, f.most]), [[['select sum(v) from t'], 9]]);
  assert.match(findings[0].evidence[0].text, /The call is in total /);
});
