import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';

const mac = process.platform === 'darwin' && process.arch === 'arm64', cli = join(import.meta.dirname, '../src/cli.ts'), dir = mkdtempSync(join(tmpdir(), 'perfly-native-own-'));

test('Node under --native keeps the recording of the Node recorder', { skip: !mac }, () => {
  const out = join(dir, 'node'), p = spawnSync(process.execPath, [cli, 'why', '--native', '--no-heap', '--out', out, '--', process.execPath, '-e', 'setTimeout(() => {}, 50)'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.deepEqual([...new Set(load(out).threads.map(t => t.runtime))], ['node']);
});

test('no compiler: the program runs, and the recording says that the sampler did not build', { skip: !mac }, () => {
  const home = join(dir, 'home'), bin = join(dir, 'bin'), out = join(dir, 'nocc'); mkdirSync(home); mkdirSync(bin); symlinkSync(process.execPath, join(bin, 'node'));
  const p = spawnSync(process.execPath, [cli, 'why', '--native', '--out', out, '--', '/bin/echo', 'hi'], { encoding: 'utf8', env: { ...process.env, HOME: home, PATH: bin } });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /^hi\n/);
  assert.match(load(out).meta.gaps.join('\n'), /the sampler did not build.*xcode-select --install/);
});

test('too few descriptors for the keeper of the samples: the program runs, and the recording says why there is no native detail', { skip: !mac }, () => {
  const out = join(dir, 'few'), p = spawnSync('/bin/sh', ['-c', 'ulimit -SHn 16; exec "$@"', 'sh', process.execPath, cli, 'why', '--native', '--out', out, '--', '/bin/sh', '-c', 'echo hi; exit 3'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(p.status, 3, p.stderr);
  assert.match(p.stdout, /^hi\n/);
  assert.match(load(out).meta.gaps.join('\n'), /Native detail is missing/);
});
