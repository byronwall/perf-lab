import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { analyze } from '../src/engine/index.ts';
import { root } from '../src/text.ts';

const mac = process.platform === 'darwin' && process.arch === 'arm64', cli = join(import.meta.dirname, '../src/cli.ts'), dir = mkdtempSync(join(tmpdir(), 'perfly-native-'));
const build = (name: string) => { const out = join(dir, name); execFileSync('cc', ['-g', '-O1', '-fno-omit-frame-pointer', '-o', out, join(import.meta.dirname, `native/${name}.c`)]); return out; };
const why = (name: string, cmd: string[], env = {}) => { const out = join(dir, `rec-${name}`), p = spawnSync(process.execPath, [cli, 'why', '--native', '--out', out, '--', ...cmd], { encoding: 'utf8', env: { ...process.env, ...env } }); return { out, p, text: () => root(analyze(load(out)), 0) }; };

test('a native program: the lock that a thread holds in a sleep is on the path, with its line', { skip: !mac }, () => {
  const r = why('faulty', [build('faulty'), dir]), text = r.text();
  assert.equal(r.p.status, 0);
  assert.match(text, /waits for a lock that another thread holds/);
  assert.match(text, /hold_and_sleep \(faulty\.c:\d+\)/);
  assert.doesNotMatch(text, /unknown [1-9]\d%/);
});

test('a native program with no fault: no lock and no unknown time, and the exit code is its own', { skip: !mac }, () => {
  const r = why('clean', [build('clean'), dir]), text = r.text();
  assert.equal(r.p.status, 3);
  assert.doesNotMatch(text, /lock that another thread holds/);
  assert.doesNotMatch(text, /unknown [1-9]\d%/);
});

test('a program that refuses the recorder runs as normal, the recording says why, and the files of others in the folder stay', { skip: !mac }, () => {
  const theirs = ['native/1.txt', 'proc-notes.json', 'proc-1.json', 'busy-1'].map(f => join(dir, 'rec-ls', f)); mkdirSync(join(dir, 'rec-ls/native'), { recursive: true }); for (const f of theirs) writeFileSync(f, 'mine');
  const r = why('ls', ['/bin/ls', '/nonexistent-perfly']);
  assert.equal(r.p.status, 1);
  const rec = load(r.out); assert.match(rec.meta.gaps.join('\n'), /Native detail is missing/); assert.equal(rec.roots[0].failed, true);
  assert.deepEqual(theirs.filter(f => !existsSync(f)), []);
});

test('the recorder changes nothing in a program that closes every descriptor and takes SIGTERM with sigwait', { skip: !mac }, () => {
  const data = join(dir, 'daemon.dat'), r = why('daemon', [build('daemon'), data]);
  assert.equal(r.p.status, 0, r.p.stderr);
  assert.equal(readFileSync(data, 'utf8'), 'record 0\nrecord 1\nrecord 2\nrecord 3\nrecord 4\n');
  assert.match(r.p.stdout, /^clean shutdown\n/);
  assert.match(r.text(), /main \(daemon\.c:\d+\)/); // the samples are still there
});

test('a wait for a thread goes on through the thread that ended, not through an idle one, and a function named send_ is not the network', { skip: !mac }, () => {
  const path = why('idle', [build('idle')]).text().split('Not on the path')[0];
  assert.match(path, /\d{3} ms  file system +read of a file, a pipe or a socket \[inferred\]/);
  assert.doesNotMatch(path, /timer|network/);
});

test('the samples are not in the temporary folder of the program', { skip: !mac }, () => {
  const tmp = join(dir, 'tmp'); mkdirSync(tmp);
  assert.doesNotMatch(why('tmp', ['/bin/ls', '-A', tmp], { TMPDIR: tmp }).p.stdout, /^(perfly-sampler|samples)-/m);
});

test('a program that deletes the folder of the samples keeps its exit code, and the recording says what is missing', { skip: !mac }, () => {
  const r = why('gone', ['/bin/sh', '-c', 'rm -r "$STACKS_OUT"; exit 3']);
  assert.equal(r.p.status, 3, r.p.stderr);
  assert.match(load(r.out).meta.gaps.join('\n'), /Native detail is missing: the folder of the samples could not be read/);
});

test('a join that is cancelled did not end through the thread that it waited for', { skip: !mac }, () => {
  const path = why('cancel', [build('cancel')]).text().split('Not on the path')[0];
  assert.match(path, /\d\d(\.\d)? ms  other I\/O +waits for another thread to end/);
  assert.doesNotMatch(path, / work \(/);
});
