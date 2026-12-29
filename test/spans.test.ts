import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spanGroups } from '../src/spans.ts';

test('spans distinguish zero, text and missing attributes and exclude unfinished durations', () => {
  const span = { name: 'lookup', node: 0, parent: -1, root: 0, t0: 10, t1: 20 };
  const rows = spanGroups([{ ...span, attrs: { hit: 0 } }, { ...span, attrs: { hit: 0 }, t1: -1 },
    { ...span, attrs: { hit: '0' }, t1: 13 }, { ...span, attrs: {}, t1: 12 }], ['hit']);
  assert.deepEqual(rows.map(g => [g.attrs.hit, g.count, g.incomplete, g.us]), [[0, 1, 1, 10], ['0', 1, 0, 3], [null, 1, 0, 2]]);
});

test('the CLI keeps SDK keys and versions as supplied', () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-spans-'));
  const cli = (...args: string[]) => execFileSync(process.execPath, ['bin.js', ...args], { encoding: 'utf8' });
  try {
    cli('why', '--out', out, '--', process.execPath, '--input-type=module', '-e',
      'import {span} from "./sdk/js/index.js"; span("probe",{key:"A",v:1},()=>{}); span("probe",{key:"A"},()=>{}); span("pending",()=>new Promise(()=>{}));');
    const groups = JSON.parse(cli('spans', out, 'key', '--json')).filter((g: { name: string }) => g.name === 'probe');
    // Earlier recorders wrote spans before they collected memory or allocations.
    const file = join(out, readdirSync(out).find(f => /^proc-.*\.json\.gz$/.test(f))!);
    const old = JSON.parse(gunzipSync(readFileSync(file)).toString());
    delete old.memory;
    delete old.allocs;
    writeFileSync(file, gzipSync(JSON.stringify(old)));
    assert.deepEqual(JSON.parse(cli('spans', out, 'key', '--json')).filter((g: { name: string }) => g.name === 'probe'), groups);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 2);
    assert.deepEqual(groups[0].attrs, { key: 'A' });
    const pending = JSON.parse(cli('spans', out, '--json')).find((g: { name: string }) => g.name === 'pending');
    assert.deepEqual([pending.count, pending.incomplete, pending.us], [0, 1, 0]);
    assert.match(cli('spans', out, 'v'), /"probe"  v=1/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
