// Runs the stock Python patient under the recorder and compares what was recorded with patients/truth-python.json.
// PERFLY_PYTHON picks the interpreter: a path, or a version that `uv` knows. The default is python3.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessFile, Root, Run, Id } from '../src/recording.ts';
import { load } from '../src/load.ts';
import { analyze } from '../src/engine/index.ts';

const repo = join(import.meta.dirname, '..');
const truth = JSON.parse(readFileSync(join(repo, 'patients/truth-python.json'), 'utf8'));
const want = process.env.PERFLY_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;
const files: ProcessFile[] = [];
let p: ProcessFile, exit: { code: number | null; signal: string | null }, stderr = '', stdout = '';

type Part = { why: 'run' | 'queued' | 'wait' | 'held' | 'unknown'; what: string; root: Id; t0: number; t1: number };

/** Walks back from the end of a root and gives each microsecond one reason. The engine does this too; this copy is short on purpose. */
function ledger(root: Id): Part[] {
  const parts: Part[] = [], byNode = new Map<Id, Run[]>();
  for (const r of p.runs) (byNode.get(r.node) ?? byNode.set(r.node, []).get(r.node)!).push(r);
  const add = (why: Part['why'], what: string, id: Id, t0: number, t1: number) => { if (t1 > t0) parts.push({ why, what, root: id, t0, t1 }); };
  const explain = (n: Id, t: number, stop: number) => {
    for (let steps = 0; t > stop && steps < 10_000; steps++) {
      const node = p.nodes[n], run = byNode.get(n)?.filter(r => r.t0 <= t).at(-1);
      if (!node || !run) { add('unknown', '', -1, stop, t); return; }
      add('run', site(node.stack), node.root, Math.max(run.t0, stop), t);
      t = Math.min(t, run.t0);
      const from = Math.max(node.init, stop), hold = node.hold === undefined ? undefined : p.holds[node.hold], trigger = p.nodes[node.trigger];
      if (t <= stop) return;
      if (hold && hold.grant >= 0) {
        add('queued', '', node.root, Math.max(hold.grant, stop), t);
        add('held', p.resources[hold.resource].name, node.root, Math.max(hold.request, stop), Math.min(t, hold.grant));
        t = Math.min(t, Math.max(hold.request, stop));
      } else if (trigger && trigger.settled > node.init) {
        add('queued', '', node.root, Math.max(trigger.settled, stop), t);
        explain(trigger.settler, Math.min(t, trigger.settled), from);
        t = from;
      } else {
        const ready = Math.min(t, node.kind === 'timer' ? node.init + node.delay : node.kind === 'io' ? node.io?.done ?? node.init : node.init);
        add('queued', '', node.root, Math.max(ready, stop), t);
        add('wait', node.kind === 'timer' ? 'timer' : `${node.io?.kind}: ${node.io?.detail}`, node.root, from, ready);
        t = from;
      }
      n = node.creator;
    }
  };
  explain(p.roots[root].last, p.roots[root].t1, p.roots[root].t0);
  return parts;
}
const site = (stack: Id) => p.stacks[stack]?.map(f => p.frames[f]).filter(f => f.kind === 'own').at(-1)?.name ?? '';
const roots = (name: string) => p.roots.map((r, id) => ({ ...r, id })).filter(r => r.name === `GET /${name}`).sort((a, b) => a.t1 - b.t1);
const wall = (r: Root) => (r.t1 - r.t0) / 1000;
const sum = (parts: Part[], why: Part['why'], what?: string | RegExp) =>
  parts.filter(x => x.why === why && (what === undefined || (typeof what === 'string' ? x.what === what : what.test(x.what)))).reduce((a, x) => a + x.t1 - x.t0, 0) / 1000;
/** The Mac is often busy, so a time may be late, but never early. */
const near = (ms: number, expected: number, what: string, late = 40) => assert.ok(ms > expected - 2.5 && ms < expected + late, `${what}: ${ms.toFixed(1)} ms, expected about ${expected}`);

before(async () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-py-'));
  const server = spawn(python, [join(repo, 'patients/server.py')], { env: { ...process.env, PORT: '0', PERFLY_OUT: out, PYTHONPATH: join(repo, 'record/python') } });
  server.stderr.on('data', d => stderr += d);
  const port = await new Promise<number>((ok, no) => {
    server.stdout.on('data', d => { stdout += d; const m = /listening (\d+)/.exec(stdout); if (m) ok(+m[1]); });
    server.on('exit', () => no(new Error('the patient ended early: ' + stderr)));
  });
  const ask = (path: string, headers = {}) => new Promise<void>((ok, no) => get({ port, host: '127.0.0.1', path, agent: false, headers }, r => { r.resume(); r.on('end', ok); }).on('error', no));
  execFileSync(process.execPath, [join(repo, 'patients/drive.mjs'), String(port)]);
  await ask('/syncsleep', { 'x-perfly-root': '4242:7' });
  for (const [path, n] of [['threadlock', 3], ['procpool', 2], ['semaphore', 4]] as const) await Promise.all(Array.from({ length: n }, () => ask('/' + path)));
  const ended = new Promise<typeof exit>(ok => server.on('exit', (code, signal) => ok({ code, signal })));
  server.kill('SIGTERM');
  exit = await ended;
  for (const f of readdirSync(out)) files.push(JSON.parse(readFileSync(join(out, f), 'utf8')));
  p = files.find(f => f.pid === server.pid)!;
  rmSync(out, { recursive: true });
});

test('the app lives and dies as it does without the recorder', () => {
  assert.deepEqual(exit, { code: 0, signal: null });
  assert.equal(stderr, '');
  assert.match(stdout, /^listening \d+\n$/);
  assert.deepEqual(p.gaps.filter(g => /hook removed|Error/.test(g)), []);
});

test('every file keeps the rules of the format', () => {
  // Linux, from Python 3.14 on: the pool starts its worker from a server process of `multiprocessing`, which has a recording of its own.
  const method = execFileSync(python, ['-c', 'import multiprocessing; print(multiprocessing.get_start_method())'], { encoding: 'utf8' }).trim();
  assert.deepEqual(files.filter(f => f !== p).map(f => f.roots[0].name).sort(), ['crunch', ...method === 'forkserver' ? ['server of multiprocessing'] : []], `the program and its pool worker, started by ${method}`);
  for (const f of files) {
    const id = (i: number, list: unknown[], what: string) => assert.ok(Number.isInteger(i) && i >= -1 && i < list.length, `${what} ${i}`);
    for (const n of f.nodes) { id(n.creator, f.nodes, 'creator'); id(n.trigger, f.nodes, 'trigger'); id(n.settler, f.nodes, 'settler'); id(n.stack, f.stacks, 'stack'); id(n.root, f.roots, 'root'); }
    f.runs.forEach((r, i) => {
      const next = f.runs[i + 1];
      assert.ok(r.t1 >= r.t0);
      if (next?.thread === r.thread) assert.ok(next.t0 >= r.t1, `runs ${i} and ${i + 1} overlap by ${r.t1 - next.t0} us`);
    });
    for (const h of f.holds) assert.ok(h.grant < 0 || (h.request <= h.grant && (h.release < 0 || h.grant <= h.release)), JSON.stringify(h));
    for (const s of f.samples) id(s.stack, f.stacks, 'sample stack');
  }
});

test('the reasons fill every request, and almost none is unknown', () => {
  for (const [id, r] of p.roots.entries()) {
    if (r.kind !== 'http') continue;
    const parts = ledger(id).sort((a, b) => a.t0 - b.t0);
    parts.forEach((x, i) => assert.equal(x.t0, i ? parts[i - 1].t1 : r.t0, r.name));
    assert.equal(parts.at(-1)!.t1, r.t1);
    assert.equal(sum(parts, 'unknown'), 0, `${r.name} has unknown time`);
  }
});

test('timers: clean, serial, fanout, race and shared', () => {
  for (const name of ['clean', 'serial', 'fanout', 'race', 'shared']) for (const r of roots(name)) {
    near(wall(r), truth[name].wall, name);
    near(sum(ledger(r.id), 'wait', 'timer'), truth[name].wall, `${name} timer`, 6);
  }
  const steps = p.nodes.filter(n => n.root === roots('serial')[0].id && n.kind === 'timer').map(n => site(n.stack));
  assert.deepEqual(steps, truth.serial.functions);
  const critical = p.nodes.find(n => n.root === roots('fanout')[0].id && n.kind === 'timer' && Math.abs(n.delay - 100_000) < 1000)!;
  assert.equal(site(critical.stack), truth.fanout.critical);
  const shared = roots('shared'), owner = [...shared].sort((a, b) => a.t0 - b.t0)[0].id;
  for (const r of shared) assert.equal(ledger(r.id).find(x => x.what === 'timer')!.root, owner, truth.shared.owner);
});

test('the victim waits for the loop while the hog runs', () => {
  const [hog] = roots('hog'), [victim] = roots('victim'), parts = ledger(victim.id);
  near(sum(ledger(hog.id), 'run'), truth.hog.wall, 'hog');
  near(sum(parts, 'wait', 'timer'), truth.victim.ready_after, 'victim timer', 3);
  const queued = parts.filter(x => x.why === 'queued').sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0))[0];
  const guilty = p.runs.filter(r => r.t0 < queued.t1 && r.t1 > queued.t0).sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0))[0];
  assert.equal(p.nodes[guilty.node].root, hog.id);
  const seen = p.samples.filter(s => s.thread === guilty.thread && s.t > guilty.t0 && s.t <= guilty.t1);
  const inside = seen.filter(s => p.stacks[s.stack].some(f => p.frames[f].name === truth.victim.function)).reduce((a, s) => a + s.us, 0);
  assert.ok(inside > 0.8 * (guilty.t1 - guilty.t0), `samples put ${inside} us in ${truth.victim.function}`);
});

test('locks and pools: who waits, for how long, and behind whom', () => {
  for (const name of ['lock', 'pool', 'semaphore', 'threadlock']) {
    const t = truth[name], mine = roots(name);
    assert.equal(mine.length, t.walls.length);
    mine.forEach((r, i) => {
      near(wall(r), t.walls[i], `${name} ${i}`);
      near(sum(ledger(r.id), 'held', new RegExp(`^${t.resource} `)), t.walls[i] - t.walls[0], `${name} ${i} held`);
    });
    const resource = p.resources.findIndex(r => r.name.startsWith(t.resource + ' '));
    assert.equal(p.resources[resource].capacity, t.size);
    const holds = p.holds.filter(h => h.resource === resource);
    for (const h of holds.filter(h => h.grant - h.request > 5000)) {
      const holders = holds.filter(o => o !== h && o.grant < h.grant && o.release > h.request + 1000);
      assert.ok(holders.length >= t.size, `${name}: the holders are known`);
      for (const o of holders) assert.equal(p.roots[o.root].name, `GET /${t.holder}`);
    }
  }
});

test('thread pool: the queue apart from the work', () => {
  const t = truth.threads, resource = p.resources.findIndex(r => r.name === t.resource), holds = p.holds.filter(h => h.resource === resource);
  assert.equal(p.resources[resource].capacity, t.size);
  assert.equal(holds.length, 8);
  const shortest = Math.min(...holds.map(h => h.release - h.grant));
  assert.equal(holds.filter(h => h.grant - h.request > shortest / 2).length, t.queued);
  assert.equal(p.nodes.filter(n => n.io?.kind === 'threadpool' && n.io.detail === t.function).length, 8);
});

test('child process and process pool', () => {
  const [child] = roots('child');
  near(sum(ledger(child.id), 'wait', `child: ${truth.child.command}`), truth.child.wall, 'child');
  const t = truth.procpool, mine = roots('procpool'), worker = files.find(f => f.roots.some(r => r.kind === 'job'))!;
  mine.forEach((r, i) => { near(wall(r), t.walls[i], `procpool ${i}`, 80); near(sum(ledger(r.id), 'held', /^workers /), t.walls[i] - t.job, `procpool ${i} held`); });
  const jobs = worker.roots.map((r, i) => ({ ...r, i })).filter(r => r.kind === 'job' && wall(r) > 50);
  assert.deepEqual(jobs.map(j => worker.parents[j.i]).sort(), mine.map(r => `${p.pid}:${r.id}`).sort());
  for (const j of jobs) assert.match(j.name, /crunch$/);
});

test('running code: chain has 20 turns, and a sync sleep on the loop is not work', () => {
  const [chain] = roots('chain'), [sync] = roots('syncsleep');
  near(sum(ledger(chain.id), 'run'), truth.chain.wall, 'chain');
  assert.equal(new Set(p.runs.filter(r => p.nodes[r.node].root === chain.id && r.t1 - r.t0 > 3500).map(r => r.turn)).size, truth.chain.turns);
  const span = p.spans.find(s => s.root === sync.id)!;
  assert.equal(span.name, truth.syncsleep.call);
  near((span.t1 - span.t0) / 1000, truth.syncsleep.wall, 'time.sleep');
  assert.equal(span.attrs.blocks_loop, 1);
  const during = p.samples.filter(s => s.t > span.t0 + 1000 && s.t <= span.t1 && p.stacks[s.stack].some(f => p.frames[f].name === truth.syncsleep.function));
  const cpu = during.filter(s => p.frames[p.stacks[s.stack].at(-1)!].name !== '(off CPU)').reduce((a, s) => a + s.us, 0);
  assert.ok(during.length > 3 && cpu < 5000, `${during.length} samples, ${cpu} us of CPU`);
  assert.equal(p.parents[sync.id], '4242:7');
});

test('a signal still kills a program that does not handle it, and its forked child is linked', async () => {
  const code = `import os, time, sys
pid = os.fork()
if pid == 0: time.sleep(.01); os._exit(0)
os.waitpid(pid, 0); print('ready', pid, flush=True); time.sleep(30)`;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    const out = mkdtempSync(join(tmpdir(), 'perfly-py-'));
    const child = spawn(python, ['-c', code], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PERFLY_OUT: out, PYTHONPATH: join(repo, 'record/python') } });
    const forked = await new Promise<string>(ok => child.stdout.once('data', d => ok(String(d).split(' ')[1].trim())));
    const died = new Promise(ok => child.on('exit', (_, s) => ok(s)));
    child.kill(signal);
    assert.equal(await died, signal);
    const read = (pid: unknown): ProcessFile => JSON.parse(readFileSync(join(out, `proc-${pid}.json`), 'utf8'));
    assert.equal(read(child.pid).roots[0].kind, 'command');
    assert.equal(read(forked).parents[0], `${child.pid}:0`);
    rmSync(out, { recursive: true });
  }
});

test('a wait for a message ends at the process that sent it, unless two sent the same bytes', () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-py-')), code = join(out, 'pool.py');
  writeFileSync(code, `import multiprocessing as mp, time
def work(pipe, say):
    time.sleep(pipe.recv()); pipe.send(say)
if __name__ == '__main__':
    ctx = mp.get_context('spawn')
    def ask(says):
        jobs = [(ctx.Pipe(), say) for say in says]
        ps = [ctx.Process(target=work, args=(b, say)) for (a, b), say in jobs]
        for q in ps: q.start()
        time.sleep(.3)
        for n, ((a, b), say) in enumerate(jobs): a.send(.2 - .1 * n if len(says) > 1 else .1)
        for (a, b), say in jobs: a.recv()
        for q in ps: q.join()
    ask(['only one']); ask(['same', 'same'])
`);
  execFileSync(python, [code], { env: { ...process.env, PERFLY_OUT: out, PYTHONPATH: join(repo, 'record/python') } });
  const rec = load(out), main = rec.roots.findIndex(r => r.parent < 0);
  const waits = rec.nodes.filter(n => n.root === main && n.type === 'multiprocessing.Connection.recv');
  const linked = waits.filter(n => n.kind === 'reaction').map(n => rec.nodes[n.trigger]);
  assert.equal(linked.length, 1);
  assert.equal(rec.roots[rec.nodes[linked[0].settler].root].name, 'process work');
  assert.ok(Math.abs(linked[0].settled - linked[0].init - 100_000) < 40_000, `${linked[0].settled - linked[0].init}`);
  assert.ok(waits.some(n => n.kind === 'io'), 'the two equal messages stay a wait with no sender');
  rmSync(out, { recursive: true });
});

test('a read from the pipe of a child waits for the child: one wait for one child, and a step for each of several', () => {
  const run = (body: string) => {
    const out = mkdtempSync(join(tmpdir(), 'perfly-py-')), code = join(out, 'pipe.py');
    writeFileSync(code, `import subprocess, sys, threading\nP = subprocess.PIPE\n${body}`);
    const env = { ...process.env, PYTHONPATH: join(repo, 'record/python') }, plain = execFileSync(python, [code], { encoding: 'utf8' });
    assert.equal(execFileSync(python, [code], { encoding: 'utf8', env: { ...env, PERFLY_OUT: out } }), plain);
    const a = analyze(load(out)), i = a.rec.roots.findIndex(r => r.parent < 0), L = a.ledger(i); rmSync(out, { recursive: true });
    return { child: (L.totals.child ?? 0) / (L.t1 - L.t0), first: a.findings().find(f => f.exemplar === i)! };
  };
  const one = run(`p = subprocess.Popen([sys.executable, '-c', 'import sys, time\\nfor l in sys.stdin: time.sleep(.15); print(l, end="", flush=True)'], stdin=P, stdout=P, text=True)
got = threading.Event()
def reader():
    for line in p.stdout: print(line, end=''); got.set()
threading.Thread(target=reader, daemon=True).start()
for i in range(4): got.clear(); p.stdin.write(f'{i}\\n'); p.stdin.flush(); got.wait()
p.stdin.close(); p.wait()
`);
  assert.ok(one.child > 0.8, `${one.child}`);
  assert.equal(one.first.kind, 'slow-wait', one.first.title); // not "start its four answers together"
  const four = run(`for i in range(4): print(subprocess.Popen([sys.executable, '-S', '-c', 'import time; time.sleep(.1); print(1)'], stdout=P).stdout.read())
`);
  // Its first output, then its end: still one child.
  const end = run(`p = subprocess.Popen([sys.executable, '-S', '-c', 'import time; time.sleep(.12); print(1, flush=True); time.sleep(.22)'], stdout=P); print(p.stdout.readline(), p.wait())\n`);
  assert.equal(end.first.kind, 'slow-wait', end.first.title);
  assert.equal(four.first.kind, 'serial-awaits', four.first.title);
  assert.ok(four.child > 0.8 && four.first.saving.us > 200_000, `${four.child} ${four.first.saving.us}`);
});

test('the SDK names jobs, locks and facts, and does nothing without a recorder', () => {
  const out = mkdtempSync(join(tmpdir(), 'perfly-py-')), app = join(repo, 'patients/sdk.py'), path = join(repo, 'sdk/python');
  assert.equal(execFileSync(python, [app], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: path } }), 'ok False\n');
  assert.equal(execFileSync(python, [app], { encoding: 'utf8', env: { ...process.env, PERFLY_OUT: out, PYTHONPATH: `${join(repo, 'record/python')}:${path}` } }), 'ok True\n');
  const a = analyze(load(out)), of = (name: string) => a.rec.roots.flatMap((r, i) => r.name === name ? [a.ledger(i)] : []);
  const waits = (name: string, on: string) => of(name).map(L => L.segs.filter(s => a.culprit(s) === on).reduce((x, s) => x + s.t1 - s.t0, 0) / 1000).sort((x, y) => x - y);
  assert.ok(waits('nightly', 'price cache')[0] > 30, 'the lock is held for 50 ms, 10 ms of which had passed');
  const [first, second, third] = waits('page', 'sessions'); // one session of 30 ms for three pages
  assert.ok(first < 5 && second > 20 && third > 50, `${first} ${second} ${third}`);
  assert.ok(of('page').every(L => L.t1 - L.t0 < 200_000), '`usable` ends the request before its last 200 ms');
  assert.deepEqual(a.rec.roots.filter(r => r.name === 'page').map(r => r.attrs.cache), ['miss', 'miss', 'miss']);
  rmSync(out, { recursive: true });
});
