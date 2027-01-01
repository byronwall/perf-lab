// What perfly advises for a Python command: a child that only waits is nothing to make faster, and the words are of Python.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze } from '../src/engine/index.ts';
import { load } from '../src/load.ts';
import { record } from '../src/run.ts';
import { overview } from '../src/text.ts';

const want = process.env.PERFLY_PYTHON ?? 'python3', python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;
const WATCH = 'import sys\ndef watch():\n    for line in sys.stdin:\n        if line == "done\\n": return\nwatch()\n';
const SHOP = `import subprocess, sys, time
watcher = subprocess.Popen([sys.executable, 'watch.py'], stdin=subprocess.PIPE, text=True)
def count():
    end = time.process_time() + 0.4
    while time.process_time() < end: pass
count()
for step in ('0.11', '0.12', '0.13'): subprocess.run(['sleep', step])
watcher.communicate('done\\n')
`;

test('Python: a child that only waits for its parent is not the first thing to fix', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-advice-')), cwd = process.cwd();
  try {
    writeFileSync(join(dir, 'watch.py'), WATCH); writeFileSync(join(dir, 'shop.py'), SHOP); process.chdir(dir);
    assert.equal(await record([python, 'shop.py'], { out: 'out', heap: false }), 0); const a = analyze(load('out')), all = a.findings(), text = overview(a);
    const watch = all.find(f => /watch\.py/.test(f.title)); if (watch) { assert.match(watch.title, /only waits/); assert.equal(watch.saving.us, 0); assert.match(watch.next, /Look at what watch/); }
    assert.ok(all[0] && !/watch\.py/.test(all[0].title), all[0]?.title); assert.doesNotMatch(text, /Promise\.all/); assert.ok(all.some(f => /asyncio\.gather/.test(f.next)), all.map(f => `${f.title} ${f.next}`).join('\n'));
  } finally { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); }
});

test('Python: a wait in a child process names that process, and a wait of the command itself does not', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-errands-')), file = join(import.meta.dirname, '..', 'patients', 'errands.py');
  try {
    assert.equal(await record([python, file], { out: dir, heap: false }), 0); const a = analyze(load(dir)), of = (calls: number) => a.whole().commands.find(c => c.what === 'sleep' && c.calls === calls);
    assert.deepEqual([of(20)?.inside?.n, of(20)?.inside?.own], [5, false]); assert.match(of(20)!.inside!.name, /errands\.py check …$/); assert.ok(of(1)); assert.equal(of(1)!.inside, undefined);
    assert.match(overview(a), /20 × a wait for sleep: ask \(errands\.py:\d+\), from check \(errands\.py:\d+\), in 5 child processes \(python\S* errands\.py check …\)/i);
    // What is too small for the list is not "none".
    assert.match(overview(a), /Not listed, since each place has under 5% of the time: 2 × a wait for sleep in the command itself\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Python: one command is one wait, also when the machine is so busy that a look at a child that has ended takes a while', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-once-'));
  try {
    writeFileSync(join(dir, 'once.py'), `import subprocess, time
wait = subprocess.Popen._wait
def slow(self, timeout):
    if self.returncode is not None: time.sleep(0.005)
    return wait(self, timeout)
subprocess.Popen._wait = slow
subprocess.run(['sleep', '0.1'], check=True)
`);
    assert.equal(await record([python, join(dir, 'once.py')], { out: join(dir, 'out'), heap: false }), 0);
    assert.deepEqual(analyze(load(join(dir, 'out'))).whole().commands.map(c => [c.what, c.calls]), [['sleep', 1]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
