import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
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

test('a program that lists the cache and its temporary folder sees no samples', { skip: !mac }, () => {
  const tmp = join(dir, 'tmp'), ls = ['/bin/ls', '-A', tmp, join(homedir(), '.cache/perfly')]; mkdirSync(tmp);
  assert.ok(why('tmp', ls, { TMPDIR: tmp }).p.stdout.startsWith(execFileSync(ls[0], ls.slice(1), { encoding: 'utf8' })));
});

test('a cache that can only be read is enough when the sampler is in it', { skip: !mac }, () => {
  const HOME = join(dir, 'home'), cache = join(HOME, '.cache/perfly'); mkdirSync(HOME); why('warm', ['/bin/echo'], { HOME }); chmodSync(cache, 0o555);
  const r = why('cold', [build('cancel')], { HOME }); chmodSync(cache, 0o755);
  assert.doesNotMatch(load(r.out).meta.gaps.join('\n'), /Native detail is missing/);
});

test('a join that is cancelled did not end through the thread that it waited for', { skip: !mac }, () => {
  const path = why('cancel', [build('cancel')]).text().split('Not on the path')[0];
  assert.match(path, /\d\d(\.\d)? ms  other I\/O +waits for another thread to end/);
  assert.doesNotMatch(path, / work \(/);
});

test('work that main waits for is never called useless, and work that nobody waits for is', { skip: !mac }, () => {
  const bin = build('helpers'), denied = (name: string, cmd: string[]) => analyze(load(why(name, cmd).out)).findings().filter(f => f.kind === 'off-path-cpu').map(f => f.title).join();
  assert.equal(denied('needed', [bin]), '');
  assert.match(denied('spare', [bin, 'alone']), /Do not optimize spare_part/);
  const orders = build('orders'); for (const c of ['queue', 'early', 'jobs', 'first', 'poll']) assert.doesNotMatch(denied(c, [orders, c]), /needed_part|second_part/, c);
  // Two threads give jobs to the pool, so the path to one of them is a guess: code that is known goes first, and the text and the number of the saving are the same.
  const own = analyze(load(why('guess', [orders, 'queue']).out)).findings().filter(f => f.kind === 'own-code'), g = own.find(f => f.title.endsWith('is a guess.'));
  if (g) { assert.notEqual(own[0], g); assert.ok(Math.abs(+g.saving.text.match(/^Up to ([\d.]+) ms/)![1] * 1000 - g.saving.worst) < 60, g.saving.text); }
  // Two workers, one after the other: each has its own part of the path. A finding names the function that all of that time is in, here the first one of the thread.
  const jobs = analyze(load(why('jobs2', [orders, 'jobs']).out)).findings().filter(f => f.kind === 'own-code').map(f => f.title).join();
  assert.match(jobs, /in one\./); assert.match(jobs, /in two\./);
});
