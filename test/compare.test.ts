import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze } from '../src/engine/index.ts';
import { compare, compareSides, compareText, side } from '../src/compare.ts';
import { load } from '../src/load.ts';
import { recorderEnv } from '../src/run.ts';
import { builder, oracle } from './build.ts';

type Event = { name?: string; t: number; code: number; /** Time in one query after the code. */ db?: number; calls?: number; failed?: boolean; open?: boolean; status?: number; url?: string; parent?: number };
/** Events that come at `t` and want the one thread. `unit`: how long the fixed work took. */
function program(events: Event[], unit = 1000, set = 'Node') {
  const b = builder(); let free = 0;
  for (const { name = 'job', t, code, db = 0, calls = 0, failed = false, open, status, url, parent = -1 } of events) {
    const at = Math.max(t, free), end = at + code + db, r = b.root(name, t, open ? -1 : end), k = b.entry(r, t); free = at + code; b.run(k, at, free);
    let last = k; for (let i = 0; i < calls; i++) { last = b.io(r, 'fs', free, end, k); b.run(last, end, end); }
    Object.assign(b.rec.roots[r], { first: k, last: open ? -1 : last, failed, parent, attrs: { ...(status && { status }), ...(url && { url }) } });
  }
  b.rec.meta.pace = Array.from({ length: 10 }, (_, i) => [i, i < 5 ? 1000 : unit, 300]); b.rec.meta.settings = [{ of: 'app.js', set }];
  return analyze(b.done());
}
const every = (gap: number, e: Omit<Event, 't'>, n = 20) => Array.from({ length: n }, (_, i): Event => ({ ...e, t: i * gap }));
const list = (c: ReturnType<typeof compare>) => c.differs.map(d => `${d.what}: ${d.text}`);

test('compare: the median, the calls and what the machine alone can move, and never a cause', () => {
  const c = compare(program(every(100, { code: 5, db: 40, calls: 4 })), program(every(100, { code: 5, db: 20, calls: 2 }), 1300)), [x] = c.changes;
  assert.equal(c.title, 'job: the median went from 45 ms to 25 ms, 44% less');
  assert.deepEqual([x.calls, x.causes[0], x.machine], [[{ what: 'file operations', was: '4', now: '2' }], { cause: 'fs', was: 40_000, now: 20_000 }, [45_000, 58_500]]);
  assert.doesNotMatch(compareText(c), /faster|slower|because|caused|verdict|explain/i);
  assert.match(compare(program(every(100, { code: 5 }, 1)), program(every(100, { code: 9 }, 1))).title, /it took 5 ms, then 9 ms, 80% more/);
});

test('compare: another load is named for the kind that has it', () => {
  // The client moves its groups of three from one kind to the other. Over both kinds the load is the same.
  const groups = (of: string) => Array.from({ length: 10 }, (_, i) => ['render', 'resize'].flatMap((name, k) => [0, 1, 2].map((n): Event => ({ name, t: i * 200 + k * 100 + (name === of ? 0 : n * 20), code: 10 })))).flat();
  assert.deepEqual(list(compare(program(groups('render')), program(groups('resize')))).map(s => /^(.*?):.*(at once [\d.]+ → [\d.]+)/.exec(s)?.slice(1)), [['render', 'at once 2 → 1'], ['resize', 'at once 1 → 2']]);
  // One at a time on both sides, with shorter pauses.
  assert.deepEqual(list(compare(program(every(60, { code: 2 })), program(every(45, { code: 2 })))), ['job: one every 60 ms → 45 ms, idle before 58 ms → 43 ms, idle before, 90% 58 ms → 43 ms']);
  assert.match(list(compare(program(every(50, { code: 2, url: '/x?n=1' })), program(every(50, { code: 2, url: '/x?n=9' }))))[0], /other addresses for 100%, such as \/x\?n=[19]/);
  assert.deepEqual(list(compare(program(every(50, { code: 2 })), program(every(50, { code: 3 })))), []);
});

test('compare: what failed has no time, and what others waited for behind it has', () => {
  const both = (failed: boolean) => program(every(50, { code: 10 }).flatMap((e): Event[] => [{ ...e, name: 'resize', failed }, { ...e, name: 'render', code: 1 }])), c = compare(both(false), both(true));
  assert.equal(c.title, 'resize: 20 of 20 failed, before 0 of 20');
  assert.deepEqual(c.lost.map(x => [x.name, x.cost]), [['Queue behind resize', [5_000, 5_000]], ['Own code of resize', [10_000, null]]]);
  const all = compare(both(true), both(true)); assert.equal(all.lost.find(x => x.key === 'own|resize')?.cost.join(), ',');
  assert.match(compare(program(every(50, { code: 5 })), program([...every(50, { code: 5 }, 10), ...every(50, { code: 5, open: true }, 10)])).title, /10 of 20 did not end, before 0 of 20/);
});

test('compare: answers are named only where events have a status', () => {
  const mixed = (status: number[]) => program(every(50, { code: 5 }).map((e, i) => ({ ...e, status: status[i % status.length] })));
  assert.deepEqual(list(compare(mixed([200]), mixed([200, 404]))), ['job: status 200 20 → 10, status 404 0 → 10']);
  assert.deepEqual(list(compare(program(every(50, { code: 5 })), program(every(50, { code: 5 }).map((e, i) => ({ ...e, failed: i < 3 }))))), []);
});

test('compare: the recorder notes the flags of NODE_OPTIONS, and a difference is named', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-settings-')), file = join(dir, 'app.mjs'); writeFileSync(file, 'let n = 0; for (let i = 0; i < 1e5; i++) n += i;');
  const run = (name: string, flags: string) => { const out = join(dir, name), env = recorderEnv(out, true); execFileSync('mkdir', [out]); execFileSync(process.execPath, [file], { env: { ...env, NODE_ENV: '', UV_THREADPOOL_SIZE: '', NODE_OPTIONS: `${env.NODE_OPTIONS} ${flags}` } }); return analyze(load(out)); };
  try {
    const text = list(compare(run('a', ''), run('b', '--max-semi-space-size=1'))).find(s => s.startsWith('Settings')) ?? ''; assert.match(text, /NODE_OPTIONS=.*--max-semi-space-size=1/); assert.doesNotMatch(text, /record\/node\.mjs/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('compare: a finding and the ledgers call the same thing by one key, so what a finding is about has a cost', () => {
  const s = side(analyze(oracle().rec)), b = builder(), r = b.root('GET /x', 0, 60), k = b.entry(r, 0), q = b.io(r, 'db', 20, 60, k);
  b.run(k, 0, 20); b.run(q, 60, 60); Object.assign(b.rec.roots[r], { first: k, last: q });
  for (const x of [s, side(analyze(b.done()))]) {
    assert.ok(x.found.length > 1);
    for (const f of x.found) assert.ok((x.shared[f.key] ?? 0) > 0 || [...x.kinds.values()].some(k => k.ended.some(r => r.own[f.key] > 0)), `${f.key}: ${f.title}`);
  }
  // From the oracle's trace: A waits for the pool P that C holds, and behind B's code.
  const names = compareSides(s, s).lost.map(x => x.name);
  assert.ok(names.includes('Wait for the pool P') && names.includes('Queue behind B'), String(names));
});
