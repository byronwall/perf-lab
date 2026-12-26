import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { analyze } from '../src/engine/index.ts';
import { load } from '../src/load.ts';
import { builder, ms } from './build.ts';

test('again: a call that is open can still change the answer, and calls at one time are workers', () => {
  const b = builder(); let t = 0;
  /** One request. Each call is [name, start, end] in ms. */
  const request = (name: string, calls: [string, number, number][]) => {
    const r = b.root(name, t, t + 10), n = b.entry(r, t); b.run(n, t, t + 0.4); Object.assign(b.rec.roots[r], { first: n, last: n });
    for (const [c, t0, t1] of calls) b.rec.spans.push({ name: c, root: r, parent: -1, node: n, t0: ms(t + t0), t1: ms(t + t1), attrs: /^(read|write)/.test(c) ? { io: 'fs' } : { io: 'child', exit: 0 } });
    t += 11;
  };
  // The first read comes while the write or the command is not done, so it can have the old text.
  request('write is open', [['writeFile /p/a', 1, 3], ['readFile /p/a', 2, 2.5], ['readFile /p/a', 4, 4.5], ['readFile /p/a', 5, 5.5]]);
  request('command is open', [['make b', 1, 3], ['readFile /p/b', 2, 2.5], ['readFile /p/b', 4, 4.5], ['readFile /p/b', 5, 5.5]]);
  request('side by side', [['git status', 1, 4], ['git status', 1.1, 4], ['git status', 1.2, 4]]);
  // A path with no folder is in the current one, and the folder can be listed by its full name.
  request('current folder', [['readdir /w/app', 1, 1.5], ['writeFile x', 2, 2.5], ['readdir /w/app', 3, 3.5], ['writeFile y', 4, 4.5], ['readdir /w/app', 5, 5.5]]);
  request('a repeat', [['readFile /p/c', 1, 1.5], ['readFile /p/c', 2, 2.5], ['readFile /p/c', 3, 3.5]]);
  assert.deepEqual(analyze(b.done()).again().findings.map(f => f.title), ['a repeat reads /p/c 3 times in one request.']);
});

test('again: a named job in `node -e` is recorded, a closed file hides nothing, and the folder and the environment tell commands apart', () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-open-'));
  spawnSync('node', ['src/cli.ts', 'why', '--no-heap', '--out', out, '--', 'node', '-e', `const { root } = require('./sdk/js/index.js'), fs = require('fs'), { execFileSync } = require('child_process'), p = '${out}/file';
    root('Job', async () => { const fd = fs.openSync(p, 'w'); fs.closeSync(fd); try { fs.openSync(p, 'wx'); } catch {}
      for (let i = 0; i < 4; i++) fs.readFileSync(p);
      for (let i = 0; i < 3; i++) execFileSync('ls', { cwd: 'src' });
      for (const v of ['a', 'b', 'c']) { process.env.GIT_INDEX_FILE = v; execFileSync('git', ['--version']); }
      for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 5)); fs.readFileSync('README.md'); } })`]);
  const { findings, hidden } = analyze(load(out)).again();
  assert.deepEqual([findings.map(f => [f.name, f.whats, f.most]), hidden], [[['Job', [`${out}/file`], 4], ['Job', [`ls in ${process.cwd()}/src`], 3]], 0]);
});
