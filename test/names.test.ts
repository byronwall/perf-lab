// The places of a Node command that a build put in one file. A real build, a real recording.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cpuTable } from '../src/engine/cpu.ts';
import { load } from '../src/load.ts';

const here = createRequire(import.meta.url), { buildSync } = createRequire(here.resolve('vite'))('esbuild');

test('names: a bundled command has the places of its source, and two functions of one name are two', t => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly names ')), out = join(dir, 'rec'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const part = (name: string, ms: number, above: string) => writeFileSync(join(dir, `${name}.ts`), `${above}export function ${name}(): number {\n  function step(ms: number) { const end = performance.now() + ms; let n = 0; while (performance.now() < end) n++; return n; }\n  return step(${ms});\n}\n`);
  part('small', 60, ''); part('large', 240, '// one\n// two\n');
  writeFileSync(join(dir, 'main.ts'), `import { small } from './small.ts';\nimport { large } from './large.ts';\nconsole.log(small() + large() > 0);\n`);
  const app = join(dir, 'app.mjs'), build = (more: object) => buildSync({ entryPoints: [join(dir, 'main.ts')], bundle: true, platform: 'node', format: 'esm', outfile: app, logLevel: 'error', ...more });
  const steps = () => {
    const rows = cpuTable(load(out)).rows.filter(r => r.name === 'step');
    assert.ok(rows.length === 2 && rows[0].us > 2 * rows[1].us, 'one has 240 ms and one has 60');
    return rows.map(r => [r.file.split('/').at(-1), r.line]);
  };
  const record = () => execFileSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), 'why', '--no-heap', '--out', out, '--', process.execPath, app], { cwd: dir });
  build({ sourcemap: true }); record();
  const said = [['large.ts', 4], ['small.ts', 2]];
  assert.deepEqual(steps(), said);
  build({ sourcemap: true, minify: true });
  assert.deepEqual(steps(), said, 'the next build does not change a recording');
  record();
  assert.deepEqual(steps(), said, 'a build that made the names short');
  build({}); record();
  assert.deepEqual(steps().map(r => r[0]), ['app.mjs', 'app.mjs'], 'no map: still two functions');
});
