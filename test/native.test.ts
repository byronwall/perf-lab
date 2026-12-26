import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { analyze } from '../src/engine/index.ts';
import { root } from '../src/text.ts';

const mac = process.platform === 'darwin' && process.arch === 'arm64', cli = join(import.meta.dirname, '../src/cli.ts'), dir = mkdtempSync(join(tmpdir(), 'perfly-native-'));
const build = (name: string) => { const out = join(dir, name); execFileSync('cc', ['-g', '-O1', '-fno-omit-frame-pointer', '-o', out, join(import.meta.dirname, `native/${name}.c`)]); return out; };
const why = (name: string, cmd: string[]) => { const out = join(dir, `rec-${name}`), p = spawnSync(process.execPath, [cli, 'why', '--native', '--out', out, '--', ...cmd], { encoding: 'utf8' }); return { out, p, text: () => root(analyze(load(out)), 0) }; };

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

test('a program that refuses the recorder runs as normal, and the recording says why', { skip: !mac }, () => {
  const r = why('ls', ['/bin/ls', '/nonexistent-perfly']);
  assert.equal(r.p.status, 1);
  assert.match(load(r.out).meta.gaps.join('\n'), /Native detail is missing/);
});
