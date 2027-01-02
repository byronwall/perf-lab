import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze } from '../src/engine/index.ts';
import { compare, compareSides, compareText, side } from '../src/compare.ts';
import { slow } from '../src/text.ts';
import { load } from '../src/load.ts';
import { recorderEnv } from '../src/run.ts';
import { builder, buildPage, ms, oracle } from './build.ts';
import { checkIt } from '../page/src/again.ts';

type Event = { name?: string; t: number; code: number; /** Time in one query after the code. */ db?: number; calls?: number; failed?: boolean; open?: boolean; status?: number; url?: string; parent?: number; /** A whole command that ended with this exit code. */ exit?: number };
/** Events that come at `t` and want the one thread. `unit`: how long the fixed work took. `minute`: when it was recorded. */
function program(events: Event[], unit = 1000, by = 'Node', minute = 0) {
  const b = builder(); let free = 0;
  for (const { name = 'job', t, code, db = 0, calls = 0, failed = false, open, status, url, parent = -1, exit } of events) {
    const at = Math.max(t, free), end = at + code + db, r = b.root(name, t, open ? -1 : end), k = b.entry(r, t); free = at + code; b.run(k, at, free);
    let last = k; for (let i = 0; i < calls; i++) { last = b.io(r, 'fs', free, end, k); b.run(last, end, end); }
    Object.assign(b.rec.roots[r], { first: k, last: open ? -1 : last, failed: failed || !!exit, parent, attrs: { ...(status && { status }), ...(url && { url }), ...(exit && { exit }) }, ...(exit !== undefined && { kind: 'command' }) });
  }
  b.rec.meta.pace = Array.from({ length: 10 }, (_, i) => [i, i < 5 ? 1000 : unit, 300]); b.rec.meta.noted = [{ of: 'app.js', by }]; b.rec.meta.date = new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
  return analyze(b.done());
}
const every = (gap: number, e: Omit<Event, 't'>, n = 20) => Array.from({ length: n }, (_, i): Event => ({ ...e, t: i * gap }));
const list = (c: ReturnType<typeof compare>) => c.differs.map(d => `${d.what}: ${d.text}`);

test('compare: a recording that does not tell the time of perfly itself is compared with the whole own code of the other', () => {
  const plain = program(every(100, { code: 30 })), { rec } = program(every(100, { code: 30 })); rec.meta.apart = true; rec.recorder.push(...rec.runs.map(r => ({ thread: 0, t: r.t1, us: ms(10) })));
  for (const r of rec.runs) { rec.pauses.push({ thread: 0, kind: 'gc', t0: r.t0, t1: r.t0 + ms(5), detail: 'full', before: 2, after: 1, ours: true }); r.t0 += ms(5); } // and a collection that it ran
  const told = analyze({ ...rec });
  assert.deepEqual(told.ledger(0).totals, { run: ms(15), recorder: ms(15) });
  const c = compare(plain, told); assert.deepEqual(c.changes[0].causes, [{ cause: 'run', was: ms(30), now: ms(30) }]); assert.match(c.limits, /perfly itself/);
  assert.equal(compare(told, told).changes[0].causes.find(x => x.cause === 'recorder')?.now, ms(15));
});

test('compare: the calls come first, a time that waits for the disk is not told by one recording of each, and never a cause', () => {
  const c = compare(program(every(100, { code: 5, db: 40, calls: 4 })), program(every(100, { code: 5, db: 20, calls: 2 }), 1300)), [x] = c.changes;
  assert.deepEqual([c.title, c.more[0]], ['job: 4 file operations for each, then 2', 'job: the median went from 45 ms to 25 ms (needs more recordings)']);
  // The fixed work took 1 to 1.3 times as long, and a quarter more each way: 45 ms times 0.8 to 1.625.
  assert.deepEqual([x.told, x.calls, x.causes[0], x.machine], ['more', [{ what: 'file operations', was: '4', now: '2', other: true, apart: true }], { cause: 'fs', was: 40_000, now: 20_000 }, [36_000, 73_125]]);
  assert.match(c.ask!, /record each side 3 times or more, in turn/);
  assert.doesNotMatch(compareText(c), /faster|slower|because|caused|verdict|explain|% less|% more/i);
  // Code that waits for nothing is not told by one recording of each either: the recorder does not see each call that blocks.
  const code = (ms: number) => program(every(100, { code: ms }, 1));
  assert.equal(compare(code(5), code(9)).title, 'job: it took 5 ms, then 9 ms (needs more recordings)');
});

test('compare: three recordings of each side made in turn tell a time, and recordings that overlap or were made one side after the other do not', () => {
  const rec = (db: number, minute: number) => program(every(100, { code: 5, db, calls: 4 }), 1000, 'Node', minute), told = (a: number[][], b: number[][]) => { const c = compare(a.map(x => rec(x[0], x[1])), b.map(x => rec(x[0], x[1]))); return [c.changes[0].told, c.changes[0].by, c.recordings]; };
  assert.deepEqual(told([[40, 0], [41, 2], [39, 4]], [[20, 1], [21, 3], [19, 5]]), ['yes', '44% less', [3, 3]]);
  // A cost that is gone: 40 ms of waits in each before, and none after.
  assert.deepEqual(compare([0, 2, 4].map(m => rec(40, m)), [1, 3, 5].map(m => rec(0, m))).lost.filter(x => /^Waits/.test(x.name)).map(x => [x.cost, x.told]), [[[40_000, 0], 'yes']]);
  assert.deepEqual(told([[40, 0], [41, 1], [39, 2]], [[20, 3], [21, 4], [19, 5]]), ['more', 'needs more recordings', [3, 3]]);
  assert.deepEqual(told([[40, 0], [41, 2], [20, 4]], [[20, 1], [21, 3], [40, 5]]), ['close', 'too close to tell', [3, 3]]);
  // The nearest two of the two sides are 45 ms and 35 ms, and one side alone has 65 ms and 45 ms.
  assert.deepEqual(told([[60, 0], [45, 2], [40, 4]], [[30, 1], [25, 3], [20, 5]]).slice(0, 2), ['close', 'too close to tell']);
  assert.deepEqual(told([[40, 0], [41, 2]], [[20, 1], [21, 3]]).slice(0, 2), ['more', 'needs more recordings']);
});

test('compare: some recordings of a side are one side: each gap counts once, and a kind that a recording does not have says nothing of the order', () => {
  // Gaps of 100 and 20 x 10: 300 ms in 21 gaps. The idle times are 95, and 20 times 5: the middle one is 5.
  const few = program(every(100, { code: 5 }, 2)), many = program(every(10, { code: 5 }, 21)), load = compare([few, many], [few, many]).changes[0].load!;
  assert.deepEqual(load.filter(p => /every|idle/.test(p.what)).map(p => [p.what, p.was, p.now]), [['one every', '14.3 ms', '14.3 ms'], ['idle before', '5 ms', '5 ms'], ['idle before, 90%', '5 ms', '5 ms']]);
  // `job` ran three times before and then three times after. One more recording without it lies between, and changes nothing.
  const rec = (name: string, db: number, minute: number) => program(every(100, { name, code: 5, db }), 1000, 'Node', minute), B = [0, 1, 2].map(m => rec('job', 40, m)), A = [4, 6, 7].map(m => rec('job', 10, m));
  for (const more of [[], [rec('other', 40, 5)]]) assert.equal(compare([...B, ...more], A).changes.find(x => x.name === 'job')!.told, 'more');
});

test('compare: a command that ends with the same exit code on both sides has its times', () => {
  const lint = (code: number, exit: number) => program([{ name: 'lint.js', t: 0, code, exit }]), c = compare(lint(10, 1), lint(30, 1)), [x] = c.changes;
  assert.deepEqual([c.title, x.ok, x.failed, x.p50], ['lint.js: it took 10 ms, then 30 ms (needs more recordings)', [1, 1], [0, 0], [10_000, 30_000]]);
  assert.match(compareText(c), /lint\.js ended with exit code 1 in both recordings, and counts as ended/);
  const other = compare(lint(10, 1), lint(30, 2));
  assert.deepEqual([other.title, other.changes[0].p50, list(other)], ['lint.js: 1 of 1 failed, before 1 of 1', [null, null], ['lint.js: exit code 1 1 → 0, exit code 2 0 → 1']]);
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
  assert.deepEqual(list(compare(program(every(50, { code: 5 })), program(every(50, { code: 5 }).map((e, i) => ({ ...e, failed: i < 3 }))))), ['job: failed 0 → 3']);
});

test('compare: what the rows show to differ is in the summary, and a time that was not measured is null', () => {
  const calls = (more: number) => program(every(50, { code: 2 }, 1000).map((e, i) => ({ ...e, calls: i < more ? 2 : 1 })));
  assert.deepEqual(list(compare(calls(1), calls(2))), ['job: file operations 1.001 → 1.002 for each']);
  // One statement sent many times in a row is one span.
  const sql = (times: number) => { const a = program(every(50, { code: 2 })); a.rec.roots.forEach((r, root) => a.rec.spans.push({ name: 'select 1', root, parent: -1, node: r.first, t0: r.t0, t1: r.t0 + 9, attrs: { io: 'db', times } })); return a; };
  assert.deepEqual(list(compare(sql(100), sql(200))), ['job: database calls 100 → 200 for each']);
  const some = (bad: number) => program([{ t: 0, code: 90 }, ...every(20, { code: 5, name: 'kid', parent: 0 }, 4).map((e, i) => ({ ...e, failed: i < bad }))]), c = compare(some(0), some(4)), kid = c.changes.find(x => x.name === 'kid')!;
  assert.deepEqual([kid.ran, kid.ok, kid.failed, kid.p50[1], kid.p95[1], kid.mean[1], kid.causes.every(k => k.now === null)], [[4, 4], [4, 0], [0, 4], null, null, null, true]);
  assert.match(list(c).join('\n'), /kid: failed 0 → 4/); assert.match(compareText(c), /ran 4 → 4, ended well 4 → 0, failed 0 → 4/);
  assert.deepEqual(list(compare(program(every(50, { code: 2 }), 1000, 'Node v24 light'), program(every(50, { code: 2 }), 1000, 'Node v24'))), ['Settings: Node v24 (recorded with --light)  →  Node v24']);
});

test('compare: the recorders note what changes the runtime, and no value that can be a path or a secret', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-settings-')), js = join(dir, 'app.mjs'), py = join(dir, 'app.py'), M = 'MARKqz317'; writeFileSync(js, 'let n = 0; for (let i = 0; i < 1e5; i++) n += i;'); writeFileSync(py, 'print(1)');
  const run = (name: string, cmd: string[], more: Record<string, string>, node = '') => { const out = join(dir, name); execFileSync('mkdir', [out]); const env = recorderEnv(out, true); execFileSync(cmd[0], cmd.slice(1), { env: { ...env, ...more, NODE_OPTIONS: `${env.NODE_OPTIONS} ${node}`, PYTHONPATH: `${env.PYTHONPATH}${more.PYTHONPATH ? `:${more.PYTHONPATH}` : ''}` } }); assert.doesNotMatch(readdirSync(out).map(f => readFileSync(join(out, f), 'utf8')).join(), /MARKqz317/); return analyze(load(out)); };
  const said = (a: ReturnType<typeof analyze>, b: typeof a) => list(compare(a, b)).find(s => s.startsWith('Settings')) ?? '';
  try {
    const node = said(run('a', ['node', js], {}), run('b', ['node', js], { NODE_ENV: M, NODE_AUTH_TOKEN: M }, `--max-semi-space-size=1 --title=${M}`));
    assert.match(node, /NODE_OPTIONS=--max-semi-space-size=1 --title=\(not stored\) NODE_ENV=\(not stored\)/); assert.doesNotMatch(node, /record\/node\.mjs|--import/);
    const [none, one, two] = [run('c', ['python3', py], {}), run('d', ['python3', py], { PYTHONPATH: `/tmp/${M}`, PYTHON_SERVICE_TOKEN: M, PYTHONMALLOC: 'debug' }), run('e', ['python3', py], { PYTHONPATH: `/tmp/${M}/2`, PYTHONMALLOC: 'debug' })];
    assert.doesNotMatch(said(none, none), /./); assert.match(said(none, one), /PYTHONMALLOC=debug PYTHONPATH=\(not stored\)$/); assert.equal(said(one, two), 'Settings: PYTHONPATH has another value');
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

test('slow: each function has its own time, and code that ran is not named by the file that it read', () => {
  const b = builder(), wait = ['loadUser', 'loadCart', 'loadTax', 'loadAds'].map(b.frame);
  for (let i = 0; i < 60; i++) {
    // Three events wait 25 ms more in each of four functions, and run 40 ms more after a short read.
    const late = i % 20 === 19, run = late ? 41 : 1, each = late ? 27 : 2, t = i * 200, r = b.root('GET /split', t, t + run + 4 * each), n = b.entry(r, t); let at = t + run, last = n;
    b.rec.nodes[n].stack = b.frame('render'); b.run(n, t, at); b.rec.spans.push({ name: 'readFileSync conf.txt', root: r, parent: -1, node: n, t0: ms(t + 0.1), t1: ms(t + 0.2), attrs: { io: 'fs' } });
    for (const stack of wait) { const x = b.timer(r, at, each, last); b.rec.nodes[x].stack = stack; at += each; b.run(x, at, at); last = x; }
    Object.assign(b.rec.roots[r], { first: n, last });
  }
  const text = slow(analyze(b.done()), 'GET /split');
  assert.match(text, /\+100 ms  timer: loadUser \(app.js:1\) 25 ms, loadCart \(app.js:1\) 25 ms, loadTax \(app.js:1\) 25 ms, loadAds \(app.js:1\) 25 ms\n/);
  assert.match(text, /\+40 ms  own code: render \(app.js:1\) 40 ms\n/);
});

test('compare: the commands of the text for an agent record the same program again and compare the two', async () => {
  const home = mkdtempSync(join(tmpdir(), "perfly it's $HOME ")), out = join(home, 'first');
  const cli = join(import.meta.dirname, '../src/cli.ts'), sh = (line: string) => execFileSync('/bin/sh', ['-c', line.replace('npx perfly', `"${process.execPath}" "${cli}"`)], { encoding: 'utf8', stdio: 'pipe' });
  try {
    buildPage();
    execFileSync(process.execPath, [cli, 'why', '--out', out, '--title', 'two words', '--', process.execPath, '-e', 'if (process.argv[1] !== "a b; $x") throw 1', 'a b; $x'], { cwd: home, stdio: 'pipe' });
    const rec = load(out), meta = rec.meta, lines = checkIt(rec, out).filter(l => l.startsWith('  '));
    assert.equal(lines.length, 6);
    for (const l of lines.slice(0, 5)) sh(l.trim());
    assert.equal(load(`${out}-after-1`).meta.command, meta.command);
    // The commands that an agent copies end in an answer, and not in a wish for more recordings.
    const said = sh(lines[5].trim()); assert.match(said, /two words/); assert.doesNotMatch(said, /needs more recordings/);

    // The value of --drive can hold a secret: no file of the recording or its page gets it, and the command does not run without it.
    const port = await new Promise<number>(ok => { const s = createServer().listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });
    const server = [process.execPath, '-e', `require('node:http').createServer().listen(${port})`];
    for (const [i, drive] of [['--drive', 'true MARKER-7f3a'], ['--drive=true MARKER-7f3a']].entries()) {
      const dir = join(home, `driven${i}`);
      execFileSync(process.execPath, [cli, 'why', '--page', '--out', dir, '--port', `${port}`, ...drive, '--', ...server], { cwd: home, stdio: 'pipe' });
      const files = readdirSync(dir);
      assert.ok(files.some(f => /^proc-.*\.gz$/.test(f)) && files.includes('page.html') && files.includes('run.json'));
      for (const f of files) {
        const bytes = readFileSync(join(dir, f)), text = (f.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString(), packed = [...text.matchAll(/type="text\/plain">([A-Za-z0-9+/=]{200,})</g)].map(m => gunzipSync(Buffer.from(m[1], 'base64')).toString());
        if (f === 'page.html') assert.equal(packed.length, 1);
        assert.ok(![text, ...packed].some(t => t.includes('MARKER-7f3a')), f);
      }
      const record = checkIt(load(dir), dir).find(l => l.startsWith('  cd '))!;
      assert.match(record, /--drive "\$\{PUT_THE_DRIVE_COMMAND_HERE:\?\}"/);
      assert.doesNotMatch(record, /--page/);
      assert.throws(() => sh(record.trim()), /PUT_THE_DRIVE_COMMAND_HERE/);
      assert.ok(!existsSync(`${dir}-after-1`));
      sh(record.trim().replace('"${PUT_THE_DRIVE_COMMAND_HERE:?}"', 'true'));
      assert.ok(existsSync(join(`${dir}-after-1`, 'run.json')) && !existsSync(join(`${dir}-after-1`, 'page.html')));
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('compare: a command has its time first, also with other arguments, and what the whole program used beside it', () => {
  const MB = 1e6, run = (name: string, code: number, held?: [bytes: number, from?: string][]) => {
    const a = program([{ name, t: 0, code, exit: 0 }, { name: 'job', t: 1, code: 0, db: 3, parent: 0 }]);
    if (held) a.rec.disk = { ops: [...held.map(([bytes, from], i) => ({ op: 'put' as const, t: ms(i), path: `/work/${i}`, ino: i + 1, bytes, from, stack: -1, node: -1, root: 0, pid: 1 })), { op: 'drop', t: ms(9), path: '/work/0', ino: 1, bytes: held[0][0], stack: -1, node: -1, root: 0, pid: 1 }], gone: [], free: [], took: 0 };
    return a;
  };
  const c = compare(run('shop check full', 60, [[40 * MB, '/shelf/0'], [2 * MB]]), run('shop check clone', 50, [[0, '/shelf/0'], [2 * MB]])), used = (x: typeof c) => x.used.map(u => [u.key, u.was, u.now]);
  assert.deepEqual([c.title, c.first, c.more[0]], ['The command: it took 60 ms, then 50 ms (needs more recordings)', 'The command', 'At its peak the program had 42 MB on the disk, then 2.0 MB. Of that, 40 MB was copies of other files, then 0 B']);
  assert.deepEqual(used(c), [['time', '60 ms', '50 ms'], ['disk', '42 MB', '2.0 MB'], ['copies', '40 MB', '0 B'], ['left', '2.0 MB', '2.0 MB'], ['files', '2', '2']]);
  assert.match(compareText(c), /disk at its peak\s+42 MB → 2.0 MB\n/);
  // A recording from before perfly looked at files: not measured, and not 0.
  const old = compare(run('shop', 60), run('shop', 50, [[2 * MB]])); assert.deepEqual([old.changes[0].name, used(old)[1], old.more[0].slice(0, 8)], ['shop', ['disk', null, '2.0 MB'], 'Not told']);
  // Events that come from outside: no time of the whole.
  assert.deepEqual(used(compare(program(every(10, { code: 5 })), program(every(10, { code: 5 })))), []);
});

test('compare: a recording in which no CPU sample fell has 0 ms, one without a profile has no number, and a few samples are no change', () => {
  const run = (t: number, cpu: number, gap = '') => { const b = builder(), r = b.root('shop', t, t + 50), n = b.entry(r, t), stack = b.frame('count'); b.run(n, t, t + 50); Object.assign(b.rec.roots[r], { kind: 'command', first: n, last: n });
    b.rec.meta.date = new Date(1.8e12 + t).toISOString(); if (gap) b.rec.meta.gaps.push(gap); if (cpu) b.rec.samples.push({ thread: 0, t: ms(t + cpu), us: ms(cpu), stack }); return analyze(b.done()); };
  const cpu = (before: [number, string?][], after: [number, string?][]) => compare(before.map(([c, g], i) => run(i * 200, c, g)), after.map(([c, g], i) => run(i * 200 + 100, c, g))).used.find(u => u.key === 'cpu');
  const some = cpu([[1.6], [1.1], [1.1]], [[3.2], [0], [0]])!; assert.deepEqual([some.was, some.now, some.by, some.each], ['1.1 ms', '0 ms', 'too close to tell', [['1.6 ms', '1.1 ms', '1.1 ms'], ['3.2 ms', '0 ms', '0 ms']]]);
  assert.equal(cpu([[0], [0], [0]], [[1.1], [1.2], [1.3]])!.by, 'too close to tell'); assert.equal(cpu([[40], [41], [42]], [[20], [21], [22]])!.by, '49% less');
  const lost = cpu([[30], [31], [32]], [[30], [0, 'CPU samples is not recorded: no session'], [32]])!; assert.deepEqual([lost.each![1], lost.by], [['30 ms', '32 ms'], 'needs more recordings']);
});
