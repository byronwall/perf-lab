import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { nativeDone } from '../src/native.ts';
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

test('an .app folder runs its program, and a script or a hardened program says what to do', { skip: !mac }, () => {
  const bin = build('clean'), app = join(dir, 'My App.app'), sh = join(dir, 'start'), hard = join(dir, 'hard'); mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  execFileSync('cp', [bin, join(app, 'Contents/MacOS/inner')]); execFileSync('plutil', ['-create', 'xml1', join(app, 'Contents/Info.plist')]); execFileSync('plutil', ['-insert', 'CFBundleExecutable', '-string', 'inner', join(app, 'Contents/Info.plist')]);
  const r = why('app', [app, dir]); assert.equal(r.p.status, 3); assert.doesNotMatch(r.p.stdout, /Native detail is missing/);
  writeFileSync(sh, `#!/bin/sh\n'${bin}' '${dir}'\n`); chmodSync(sh, 0o755);
  assert.match(why('script', [sh]).p.stdout, /Next +Record the program itself, not the script/);
  execFileSync('cp', [bin, hard]); execFileSync('codesign', ['-f', '-s', '-', '-o', 'runtime', hard], { stdio: 'ignore' });
  assert.match(why('hard', [hard, dir]).p.stdout, /hardened runtime[^]*Next .*codesign -f -s -/);
});

test('each tick of a timer after dispatch_main is an event, and a tick that starts a request did not wait for the network', { skip: !mac }, () => {
  const bin = join(dir, 'ticks'); execFileSync('cc', ['-g', '-O1', '-fno-omit-frame-pointer', '-fobjc-arc', '-framework', 'Foundation', '-o', bin, join(import.meta.dirname, 'native/ticks.m')]);
  const ticks = why('ticks', [bin]); assert.equal(load(ticks.out).roots.filter(r => r.kind === 'job').length, 4); assert.match(ticks.p.stdout, /^F1 .* in redraw\./m);
  for (const k of ['a', 'b', 'c']) assert.doesNotMatch(why(`net-${k}`, [bin, 'net']).p.stdout, /^ticks .*network [1-9]/m);
});

test('the first touch of new memory is named, and small system calls are not taken for it', { skip: !mac }, () => {
  const bin = build('memory');
  assert.match(why('new', [bin, 'new']).p.stdout, /^F1 .* in fill\.[^]*page faults[^]*Next +Use the same memory again in fill/m);
  const calls = why('calls', [bin, 'calls']).p; assert.equal(calls.status, 0); assert.doesNotMatch(calls.stdout, /page faults/);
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
  // The function is partly known and partly a guess. The text and both numbers are one value, also when the replay gives a range.
  const timer = analyze(load(why('timer', [orders, 'timer']).out)).findings().find(f => f.title.includes('may spend'))!;
  assert.ok(Math.abs(+timer.saving.text.match(/^Up to ([\d.]+) ms/)![1] * 1000 - timer.saving.worst) < 60, timer.saving.text); assert.equal(timer.saving.us, timer.saving.worst);
  // What the worker did before main began to wait is on the path too.
  assert.match(analyze(load(why('early2', [orders, 'early']).out)).findings().filter(f => f.kind === 'own-code').map(f => f.title).join(), /in needed_part\./);
  // Two workers, one after the other: each has its own part of the path. A finding names the function that all of that time is in, here the first one of the thread.
  const jobs = analyze(load(why('jobs2', [orders, 'jobs']).out)).findings().filter(f => f.kind === 'own-code').map(f => f.title).join();
  assert.match(jobs, /in one\./); assert.match(jobs, /in two\./);
});

// The matching rules at exact times, from text as the sampler writes it. Thread 1 is main and waits from 10 to 20 ms. Threads 2, 3 and 4 run all the time.
test('who ended a wait: the first wake-up of a lone waiter, one sender or enough signals for several, and nobody when that is not known', () => {
  const at = (ms: number) => Math.round(1e9 + ms * 1e6), CV = 0x10, WORK = '9004,1100', COND = '9000,1000', POOL = '9008,1200', LOOP = '900c,9010,1300';
  const s = (from: number, to: number, tid: number, cpu: number, x0: number, pcs: string, idle = +!cpu) => `S ${at(from)} ${String(at(to)).padStart(20, '0')} ${tid} ${cpu} ${idle} ${x0.toString(16)} 0 ${pcs}|`;
  const works = (tid: number, from = 1, to = 40) => Array.from({ length: to - from + 1 }, (_, i) => s(from + i, from + i, tid, 1000, 0, WORK));
  const waits = (tid: number, to = 20, pcs = COND, key = CV) => [...works(tid, 1, 9), s(10, to - 1, tid, 0, key, pcs), ...works(tid, to)];
  const wake = (ms: number, tid: number, kind = 'a', key = CV) => `K ${at(ms)} ${tid} ${key.toString(16)} ${kind}`;
  let last = ''; const read = (l: string[]) => {
    const out = mkdtempSync(join(dir, 'text-')), f = join(out, 'text'); writeFileSync(f, [`P ${at(0)} 77 1 prog`, `I 1000 /nowhere/prog`, 'I 9000 /usr/lib/system/x.dylib', `T 1 100000`, ...[2, 3, 4, 5].map(t => `B ${at(0)} ${t} ${(t * 0x100000).toString(16)}`),
      'N 9000 __psynch_cvwait', 'N 9004 burn', 'N 9008 __workq_kernreturn', 'N 900c mach_msg2_trap', 'N 9010 __CFRunLoopRun', 'N 9014 __semwait_signal', 'N 9018 usleep', ...l, `E ${at(41)} 5000000`, ''].join('\n'));
    const fd = openSync(f, 'r'); try { nativeDone(out, { pid: 77, cmd: ['prog'], start: 4_959_000, end: 5_000_000, bad: false, texts: [{ fd, at: 0 }] }); } finally { closeSync(fd); }
    last = out; return JSON.parse(readFileSync(join(out, 'proc-77.json'), 'utf8'));
  };
  /** The thread that ended the wait of a thread: its id, 'guess', or 'nobody'. */
  const ended = (name: string, l: string[], who = 1) => {
    const p = read(l), ids = [1, ...new Set(l.filter(x => x[0] === 'S').map(x => +x.split(' ')[3]).filter(t => t !== 1))];
    const r = p.runs.filter((r: any) => ids[r.thread] === who).map((r: any) => p.nodes[r.node]).findLast((n: any) => n.trigger >= 0 || n.io); assert.ok(r, name);
    return r.trigger >= 0 ? ids[p.runs.find((x: any) => x.node === p.nodes[r.trigger].settler).thread] : /is a guess/.test(r.io.detail) ? 'guess' : 'nobody';
  };
  const three = [...works(2), ...works(3), ...works(4)], alone = [...waits(1), ...three], two = [...waits(1), ...waits(5), ...three], pool = [...works(1), ...waits(5, 20, POOL, 0), ...three];
  const rows: [name: string, lines: string[], ended: number | string, who?: number][] = [
    ['one signal', [...alone, wake(19.5, 2)], 2],
    ['a lone waiter: the first of two', [...alone, wake(19.4, 2), wake(19.6, 3)], 2],
    ['a wake-up for another condition', [...alone, wake(19.5, 2, 'a', 0x20)], 'nobody'],
    ['a wake-up long before the end', [...alone, wake(12, 2)], 'nobody'],
    ['a wake-up after the end', [...alone, wake(20.5, 2)], 'nobody'],
    ['its own call is no wake-up', [...alone, wake(19.5, 1)], 'nobody'],
    ['a wake-up after its next call', [...alone, wake(19.3, 1, 'a', 0x20), wake(19.6, 2)], 'nobody'],
    ['a wake-up before its last call', [...works(1, 1, 9), s(10, 11, 1, 0, CV, COND), ...works(1, 12), ...three, wake(9.2, 2), wake(9.6, 1, 'a', 0x20)], 'nobody'],
    ['two waiters, two senders', [...two, wake(19.4, 2), wake(19.6, 3)], 'nobody'],
    ['two waiters that end together, one signal', [...two, wake(19.5, 2)], 'nobody'],
    ['two waiters, one sender, two signals', [...two, wake(19.4, 2), wake(19.5, 2)], 2],
    ['two waiters, one broadcast', [...two, wake(19.5, 2, 'b')], 2],
    ['two waiters, and the other goes on waiting', [...waits(1), ...waits(5, 40), ...three, wake(19.5, 2)], 2],
    ['a waiter of an earlier time does not count', [...waits(1), ...works(5, 1, 2), s(3, 5, 5, 0, CV, COND), ...works(5, 6), ...three, wake(19.4, 2), wake(19.6, 3)], 2],
    ['a waiter that comes after the end does not count', [...waits(1), ...works(5, 1, 24), s(25, 30, 5, 0, CV, COND), ...works(5, 31), ...three, wake(19.4, 2), wake(19.6, 3)], 2],
    ['three waiters that end together, two signals', [...waits(1), ...waits(4), ...waits(5), ...works(2), ...works(3), wake(19.4, 2), wake(19.5, 2)], 'nobody'],
    ['a pool thread, asked for by a thread and by the new one that it made', [...pool, `A ${at(19.1)} 600000 2`, `B ${at(19.2)} 6 600000`, ...works(6, 20), wake(19.4, 2, 'q', 0), wake(19.5, 6, 'q', 0)], 2, 5],
    ['a pool thread, one asker', [...pool, wake(19.5, 2, 'q', 0)], 2, 5],
    ['a pool thread that the kernel calls running while it is idle', [...works(1), ...three, ...works(5, 1, 3), s(4, 6, 5, 0, 0, POOL), wake(6.5, 3, 'q', 0), ...works(5, 7, 9), s(10, 19, 5, 0, 0, POOL, 0), wake(19.5, 2, 'q', 0), ...works(5, 20)], 2, 5],
    ['a pool thread, two askers', [...pool, wake(19.4, 2, 'q', 0), wake(19.6, 3, 'q', 0)], 'guess', 5],
    ['a pool thread that nobody asked for', pool, 'guess', 5],
    ['a serial queue: the first request after it was given back', [...pool, wake(18.5, 4, 'e', 0x30), wake(19, 3, 'r', 0x30), wake(19.3, 2, 'e', 0x30), wake(19.6, 4, 'e', 0x30), wake(25, 5, 'r', 0x30)], 2, 5],
    ['the main queue: the first message', [...waits(1, 20, LOOP, 0), ...three, wake(19.4, 2, 'm', 0), wake(19.6, 3, 'm', 0)], 2],
  ];
  assert.deepEqual(rows.map(([name, l, , who]) => [name, ended(name, l, who)]), rows.map(([name, , e]) => [name, e]));
  // Thread 2 works, and thread 3 asks for the pool thread that ends the wait of main. A thread of the pool can take a job that no record shows, so nobody can say that the work of thread 2 is useless.
  const idle = (pool: boolean) => { const mine = (tid: number, l: string[]) => l.map(x => x.replace('1100', `1${tid}00`)); read([...waits(1), ...mine(2, works(2, 1, 9)), ...mine(3, works(3, 1, 9)), ...(pool ? [...mine(5, works(5, 1, 1)), s(2, 8, 5, 0, 0, POOL), wake(8.5, 3, 'q', 0)] : [`A ${at(0)} 500000 3`, `B ${at(0)} 5 500000`]), ...mine(5, works(5, 9, 19)), wake(19.5, 5)]);
    return analyze(load(last)).findings().filter(f => f.kind === 'off-path-cpu').map(f => f.title).join(); };
  assert.equal(idle(true), ''); assert.match(idle(false), /Do not optimize 0x[12]ff/);
  // One sleep, or a loop that sleeps and looks. A sample can find the thread as it wakes up, still in the call and with some CPU.
  const SLEEP = '9014,9018,1400', nap = (from: number, to: number, cpu = 0) => s(from, to, 1, cpu, 0, SLEEP), again = (l: string[]) => read([...works(1, 1, 4), ...l, ...works(1, 31)]).nodes.some((n: any) => /again and again/.test(n.type));
  assert.equal(again([nap(5, 29), nap(30, 30, 3)]), false); assert.equal(again([nap(5, 15), nap(16, 29, 8), nap(30, 30, 3)]), true);
});

test('each event of a run loop is a request of its own, also when another queue does its work', { skip: !mac }, () => {
  const bin = join(dir, 'events'); execFileSync('cc', ['-g', '-O1', '-fno-omit-frame-pointer', '-framework', 'CoreFoundation', '-o', bin, join(import.meta.dirname, 'native/events.c')]);
  const rec = load(why('events', [bin]).out), roots = rec.roots.filter(r => r.kind === 'interaction');
  assert.equal(roots.length, 6); for (const r of roots) assert.ok(r.t1 - r.t0 >= 28000, `${r.t1 - r.t0} us`);
  assert.match(analyze(rec).findings()[0].title, /in slow_part/);
});
