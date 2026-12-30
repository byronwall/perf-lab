// What a Python program's module variables hold, against sizes that the program itself says with sys.getsizeof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counted } from '../src/counted.ts';
import { load } from '../src/load.ts';
import { heapsRead, record, recorderEnv } from '../src/run.ts';

const want = process.env.PERFLY_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;

// The hooks of the class would print, so a walk that runs code of the program changes the output.
const PROGRAM = `import functools, sys, time, threading
size = sys.getsizeof
KEY = 'made-up-' + 'secret-key'
ONE = 'x' * 300_000
shared = 's' * 200_000
BIG = [shared, 'a' * 250_000]
small = {'seen': shared}
cycle = ['c' * 70_000]
cycle.append(cycle)
class Box:
    def __init__(self):
        self.payload = 'p' * 90_000
    def __len__(self):
        print('__len__ ran'); return 0
    def __getattr__(self, name):
        print('__getattr__ ran'); raise AttributeError(name)
    def __sizeof__(self):
        print('__sizeof__ ran'); return 0
    def __eq__(self, other):
        print('__eq__ ran'); return False
    def __hash__(self):
        print('__hash__ ran'); return 1
box = Box()
class Tells:
    def __get__(self, obj, cls):
        print('__get__ ran'); return 'x'
class Registry:
    items = {}
    tells = Tells()
    class Inner:
        __cache = ['i' * 35_000]
    @functools.lru_cache(maxsize=None)
    def page(self, i):
        return str(i) * 30_000
Registry.items['k'] = 'r' * 80_000
Registry.late = ['l' * 45_000]
setattr(Registry, 'attr_' + 'hunter2', 'h' * 50_000)
Registry().page(1)
@functools.lru_cache(maxsize=None)
def load(i):
    return str(i) * 55_000
load(1)
made = type('Class' + 'hunter2', (), {'held': 'n' * 10_000})()
made.data = 'm' * 65_000
SECRETS = {KEY: 'v' * 40_000}
globals()['dyn_' + 'hunter2'] = 'd' * 60_000
deep = []
for _ in range(100_000):
    deep = [deep]
queue = []
def put(i):
    queue.append(str(i) * 500)
for i in range(40):
    put(i)
    time.sleep(.02)
busy = {}
def churn():
    i = 0
    while True:
        busy[i % 1000] = i
        i += 1
threading.Thread(target=churn, daemon=True).start()
print(size(ONE), size(shared) + size(BIG) + size(BIG[1]), size(cycle) + size(cycle[0]), size(SECRETS) + size(KEY) + size(SECRETS[KEY]))
if sys.argv[1:] == ['raise']:
    raise ValueError('at the end')
sys.exit(3)
`;

function run(args: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'program.py'), out = join(dir, 'out');
  writeFileSync(file, PROGRAM);
  const go = (e: NodeJS.ProcessEnv) => { const r = spawnSync(python, [file, ...args], { env: e, encoding: 'utf8' }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; };
  const bare = go(process.env), recorded = go({ ...recorderEnv(out, false, true), ...env });
  const written = readdirSync(out).map(f => readFileSync(join(out, f), 'utf8')).join(), rec = load(out);
  rmSync(dir, { recursive: true });
  return { bare, recorded, written, rec };
}

test('each module variable counts what only it, or it first, reaches, and nothing of the program runs', () => {
  const { bare, recorded, written, rec } = run([], { PERFLY_WALK_MS: '60000' }), [k] = rec.kept, v = (name: string) => k.variables.find(x => x.name === name)!;
  assert.deepEqual(recorded, bare);
  assert.equal(recorded.code, 3);
  assert.doesNotMatch(written.replaceAll(JSON.stringify(PROGRAM).slice(1, -1), ''), /made-up-secret|hunter2/);
  const [one, big, cycle, secrets] = bare.stdout.split(' ').map(Number);
  assert.deepEqual([v('ONE').bytes, v('BIG').bytes, v('cycle').bytes, v('SECRETS').bytes], [one, big, cycle, secrets]);
  // The shared text counts for the variable that reaches more.
  assert.equal(v('small'), undefined, 'what is left of small is too little to list');
  assert.deepEqual(v('BIG').also.map(a => a.name).sort(), ['shared', 'small']);
  assert.ok(v('box').bytes > 90_000 && v('box').bytes < 91_000, `box: ${v('box').bytes}`);
  assert.equal(v('box').largest.what, 'Box');
  assert.ok(v('deep').bytes > 100_000 * 56, 'a deep list');
  assert.ok(v('globals()[…]').bytes > 60_000 && v('globals()[…]').line === 0, 'a name that is data');
  assert.equal(v('made').largest.what, 'object', 'the name of a class that is made at run time is data');
  const lineOf = (s: string) => PROGRAM.split('\n').findIndex(l => l.includes(s)) + 1;
  assert.equal(v('ONE').line, lineOf('ONE ='));
  for (const [name, bytes, line] of [['Registry.items', 80_000, lineOf('items = {}')], ['Registry.Inner.__cache', 35_000, lineOf('__cache =')], ['Registry.page', 30_000, lineOf('def page')], ['Registry.late', 45_000, lineOf('Registry.late =')], ['vars(Registry)[…]', 50_000, 0], ['load', 55_000, lineOf('def load')]] as const) {
    assert.ok(v(name)?.bytes > bytes && v(name).bytes < bytes + 2000, `${name}: ${v(name)?.bytes}`);
    assert.equal(v(name).line, line, name);
  }
  assert.deepEqual([v('queue').largest.entries, v('queue').adds], [40, [PROGRAM.split('\n').findIndex(l => l.includes('queue.append')) + 1]]);
  const lengths = v('queue').lengths!;
  assert.ok(lengths.length >= 2 && lengths[0][1] < 40 && lengths.at(-1)![1] === 40, JSON.stringify(lengths));
  assert.ok(lengths.every((p, i) => p[0] >= 0 && p[0] <= rec.meta.end && (!i || p[0] >= lengths[i - 1][0])), 'times of the recording');
  assert.equal(k.total, k.variables.reduce((s, x) => s + x.bytes, 0) + k.smaller.bytes);
  assert.equal(k.walk!.cut, false);
});

test('a script that runs to its end, too quickly for a look, still has the names of its variables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'quick.py'), out = join(dir, 'out');
  writeFileSync(file, "CACHE = {i: str(i) * 100 for i in range(1000)}\n");
  execFileSync(python, [file], { env: recorderEnv(out, false, true) });
  const [v] = load(out).kept[0].variables;
  rmSync(dir, { recursive: true });
  assert.deepEqual([v.name, v.line, v.largest.entries], ['CACHE', 1, 1000]);
});

test('an exception at the end stays as it was, and a walk that takes too long says so', () => {
  const { bare, recorded, rec } = run(['raise'], { PERFLY_WALK_MS: '0' });
  assert.deepEqual(recorded, bare);
  assert.equal(recorded.code, 1);
  assert.equal(rec.kept[0].walk!.cut, true);
});

test('a file that is loaded two times shows the length of the one that is filled', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'perfly-vars-'))), file = join(dir, 'app.py'), out = join(dir, 'out');
  writeFileSync(file, "import time\nCACHE = {}\nif __name__ == '__main__':\n    import app\n    for i in range(30):\n        app.CACHE[i] = 'x' * 1000\n        time.sleep(.01)\n");
  execFileSync(python, [file], { env: recorderEnv(out, false, true) });
  const [v] = load(out).kept[0].variables, n = v.lengths!.map(p => p[1]);
  rmSync(dir, { recursive: true });
  assert.deepEqual([v.name, v.times, v.largest.entries, n.at(-1)], ['CACHE', 2, 30, 30]);
  assert.ok(n.length > 3 && n.every((x, i) => !i || x >= n[i - 1]), `it grows step by step: ${n}`);
});

test('a child that ends by itself does not read its variables, and one that perfly stops does, without that time in its parent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'parent.py'), out = join(dir, 'out');
  const child = (name: string, then: string) => writeFileSync(join(dir, name), `ROWS = [{'id': i} for i in range(200_000)]\n${then}\n`);
  child('quick.py', ''); child('worker.py', 'import time\ntime.sleep(60)');
  writeFileSync(file, `import signal, subprocess, sys
signal.signal(signal.SIGTERM, lambda *a: None)
TOP = ['t' * 1000]
subprocess.run([sys.executable, 'quick.py'])
subprocess.Popen([sys.executable, 'worker.py']).wait()
`);
  const code = await record(['/bin/sh', '-c', `cd '${dir}' && exec '${python}' parent.py`], { out, seconds: 2.5 }), rec = load(out);
  rmSync(dir, { recursive: true });
  assert.equal(code, 0);
  assert.deepEqual(rec.kept.map(k => k.variables[0].name).sort(), ['ROWS', 'TOP']);
  assert.equal(rec.meta.unread, 1);
  const worker = rec.kept.find(k => k.variables[0].name === 'ROWS')!;
  assert.ok(rec.meta.end - worker.end < worker.walk!.took, `the walk of ${worker.walk!.took} is not in the recording`);
});

test('a child of spawnSync in Node does not read its variables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'quick.py'), out = join(dir, 'out');
  writeFileSync(file, "ROWS = ['x' * 1000]\n");
  execFileSync(process.execPath, ['-e', `require('node:child_process').execFileSync(${JSON.stringify(python)}, [${JSON.stringify(file)}])`], { env: recorderEnv(out, true, true) });
  const { kept, threads } = load(out);
  rmSync(dir, { recursive: true });
  assert.ok(threads.some(t => t.runtime === 'python')); assert.deepEqual(kept.filter(k => k.variables.length), []);
});

test('a program that is at its end when perfly stops it keeps its exit code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'fail.py'), out = join(dir, 'out');
  writeFileSync(file, "import sys\nROWS = [{'id': i} for i in range(900_000)]\nsys.exit(7)\n");
  const p = spawn(python, [file], { env: recorderEnv(out, false, true) }), ended = new Promise(ok => p.on('exit', (code, signal) => ok(code ?? signal)));
  while (p.exitCode === null && !(existsSync(out) && readdirSync(out).includes(`busy-${p.pid}`))) await new Promise(ok => setTimeout(ok, 5));
  p.kill('SIGTERM'); const code = await ended, [k] = load(out).kept;
  rmSync(dir, { recursive: true });
  assert.equal(code, 7); assert.equal(k.variables[0].name, 'ROWS');
});

// Each count is known from the source: 60 rounds, and in each one all events run at the same time.
const EVENTS = `import asyncio, collections, multiprocessing, signal, threading
import perfly
NOTES, ROOMS, CACHE, SWAP, STARTED = {}, {}, {}, {}, {}
ITEMS, WORK, DIRECT, PLAIN, LATE, SIGNALS, EMPTY = [], [], [], [], [], [], collections.deque()
OUTER, BACK, BESIDE = [], [], []
class Odd: __eq__ = __ne__ = lambda *a: 1 / 0
class Strange(list): pass
Strange.__module__ = Odd()
STRANGE = Strange()
signal.signal(signal.SIGUSR1, lambda *a: SIGNALS.append(1))
OLD = [0] * 7
class Registry:
    names = []
todo = collections.deque()
def event(fn):
    async def run(i):
        with perfly.root(fn.__name__):
            await fn(i)
    return run
@event
async def alarm(i):
    signal.raise_signal(signal.SIGUSR1)
@event
async def note(i):
    await asyncio.sleep(0); NOTES[i] = {'text': 'n' * 100}; await asyncio.sleep(0); OLD.append(i)
@event
async def read(i):
    for _ in range(3):
        await asyncio.sleep(0); len(NOTES); sum(map(len, ROOMS.values()))
@event
async def join(i):
    if i < 5: ROOMS[i] = []
    Registry.names.append(i)
@event
async def post(i):
    await asyncio.sleep(0); ROOMS[i % 5].append('m' * 100)
@event
async def fill(i):
    CACHE[i] = i
    if i < 20: SWAP[i] = str(i)
@event
async def evict(i):
    await asyncio.sleep(0)
    if len(CACHE) > 10: del CACHE[next(iter(CACHE))]
    if i >= 30: SWAP[i] = str(i); del SWAP[next(iter(SWAP))]
@event
async def replace(i):
    global ITEMS
    if i == 30: ITEMS = [str(k) * 300 for k in range(3)]
async def works(q):
    while True: WORK.append(await q.get())
async def drains(ready):
    while True:
        await ready.wait(); ready.clear()
        while todo: DIRECT.append(todo.popleft())
def ask(name):
    async def run(i):
        with perfly.root(name):
            if not STARTED:
                STARTED.update(q=asyncio.Queue(), r=asyncio.Event()); STARTED['t'] = [asyncio.create_task(works(STARTED['q'])), asyncio.create_task(drains(STARTED['r']))]
            STARTED['q'].put_nowait(name); todo.append(name); STARTED['r'].set(); asyncio.get_running_loop().call_soon(LATE.append, i); await asyncio.sleep(0); await asyncio.sleep(0)
    return run
async def main():
    await asyncio.sleep(.12)
    for i in range(60):
        await asyncio.gather(*(f(i) for f in (note, alarm, read, join, post, fill, evict, replace, ask('ask.a'), ask('ask.b'))))
asyncio.run(main())
def back(i):
    with perfly.root('back'): BACK.append(i)
def busy(end):
    with perfly.root('busy'):
        while not end.is_set(): sum(range(500))
async def more():
    for i in range(50):
        with perfly.root('outer'):
            OUTER.append(i)
            with perfly.root('inner'): await asyncio.sleep(0)
        asyncio.get_running_loop().call_soon(back, i); await asyncio.sleep(0)
    end = threading.Event(); t = threading.Thread(target=busy, args=(end,)); t.start()
    for i in range(50):
        await asyncio.sleep(.001); BESIDE.append(i)
        with perfly.root('message'): await asyncio.sleep(0)
    end.set(); t.join()
asyncio.run(more())
gate = threading.Barrier(2)
def spin():
    with perfly.root('spin'):
        gate.wait()
        for _ in range(2000):
            for _ in range(2000): pass
            PLAIN.append(1)
threads = [threading.Thread(target=spin) for _ in range(2)]
for t in threads: t.start()
for t in threads: t.join()
`;

test('which event filled a variable: each count is the one that the source gives, or not known', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'events.py'), out = join(dir, 'out');
  writeFileSync(file, EVENTS);
  const env = recorderEnv(out, false, true);
  execFileSync(python, [file], { env: { ...env, PYTHONPATH: `${env.PYTHONPATH}:${join(import.meta.dirname, '../sdk/python')}`, PERFLY_COUNT_MS: '60000' } });
  const rec = load(out), [k] = rec.kept, of = (name: string) => counted(rec, k.variables.find(v => v.name === name)!)!;
  const by = (name: string) => Object.fromEntries(of(name).of.map(x => [x.name, [x.added, x.removed]])), other = (name: string) => [of(name).other.added, of(name).other.removed];
  const lost = (name: string) => of(name).lost.map(x => [x.why, x.added]), before = 'were in it when the count began';
  rmSync(dir, { recursive: true });
  assert.deepEqual([by('NOTES'), other('NOTES'), lost('NOTES')], [{ note: [60, 0] }, [0, 0], []]);
  assert.deepEqual(by('Registry.names'), { join: [60, 0] });
  assert.deepEqual([by('OLD'), lost('OLD')], [{ note: [60, 0] }, [[before, 7]]]);
  assert.deepEqual(by('ROOMS'), { join: [5, 0] });
  assert.deepEqual(by('CACHE'), { fill: [60, 0], evict: [0, 50] });
  assert.deepEqual(by('SWAP'), { fill: [20, 0] }, 'evict put others in their place, which no length shows');
  assert.deepEqual([by('ITEMS'), lost('ITEMS')], [{}, [[before, 3]]], 'the entries of a new list are not the work of the event that is seen first');
  for (const name of ['WORK', 'DIRECT', 'LATE', 'SIGNALS']) assert.deepEqual([by(name), other(name)], [{}, [name === 'SIGNALS' ? 60 : 120, 0]], `${name}: a worker, a timer or a signal handler adds`);
  assert.deepEqual([by('OUTER'), by('BACK')], [{ outer: [50, 0] }, { back: [50, 0] }], 'before an event inside it, and in a callback of the loop');
  assert.deepEqual(by('BESIDE'), {}, 'a thread that works at that time did not add them');
  assert.ok(k.variables.some(v => v.name === 'EMPTY'), 'a list that stays empty is no reason to lose the others');
  // Two threads that never wait: what one of them added is not told from the other. No count can be more than the truth.
  const plain = of('PLAIN'); assert.equal(plain.other.added, 0); assert.equal(plain.of.reduce((s, x) => s + x.added, 0) + plain.lost.reduce((s, x) => s + x.added, 0), 4000); assert.ok(lost('PLAIN').some(x => x[0] === 'came or went while more than one thread could run'));
});

test('a worker that is told to stop again and again keeps its recording, and perfly does not wait for one that is dead', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'parent.py'), out = join(dir, 'out');
  writeFileSync(join(dir, 'worker.py'), "import time\nROWS = ['x' * 50_000]\ntime.sleep(60)\n");
  writeFileSync(file, `import signal, subprocess, sys, time
told = []
signal.signal(signal.SIGTERM, lambda *a: told.append(1))
worker = subprocess.Popen([sys.executable, 'worker.py'])
while not told:
    time.sleep(.0005)
while worker.poll() is None:
    worker.terminate()
    time.sleep(.0005)
`);
  await record(['/bin/sh', '-c', `cd '${dir}' && exec '${python}' parent.py`], { out, seconds: 1 });
  const rec = load(out);
  assert.ok(rec.roots.some(r => r.name.includes('worker.py')));
  assert.ok(rec.kept.some(k => k.variables[0].name === 'ROWS'));
  // It died before its pid was in the file.
  const dead = spawnSync('true').pid, t = Date.now();
  writeFileSync(join(out, `busy-${dead}`), '');
  await heapsRead(out);
  assert.ok(Date.now() - t < 1000);
  assert.match(readFileSync(join(out, `heap-${dead}.json`), 'utf8'), /was stopped/);
  rmSync(dir, { recursive: true });
});

test('a program that waits for a worker that reads its variables is not ended before that', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'parent.py'), out = join(dir, 'out');
  writeFileSync(join(dir, 'worker.py'), "import time\nROWS = [{'id': i} for i in range(900_000)]\ntime.sleep(60)\n");
  writeFileSync(file, "import signal, subprocess, sys\nsignal.signal(signal.SIGTERM, lambda *a: None)\nsubprocess.Popen([sys.executable, 'worker.py']).wait()\n");
  await record(['/bin/sh', '-c', `cd '${dir}' && exec '${python}' parent.py`], { out, seconds: 1.5, patience: 500 });
  const rec = load(out), took = rec.kept.find(k => k.variables[0]?.name === 'ROWS')!.walk!.took;
  rmSync(dir, { recursive: true });
  assert.ok(took > 500_000, `it reads for longer than the program can take to stop: ${took}`);
  assert.ok(rec.roots.some(r => r.name.includes('parent.py')));
});

test('a request that the parent serves while its stopped worker reads its variables keeps its time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), E = 1e6, none = { gaps: [], parents: {}, nodes: [], resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], memory: [], allocs: [] };
  const file = (pid: number, ppid: number, end: number, more: object) => writeFileSync(join(dir, `proc-${pid}.json`), JSON.stringify({ pid, ppid, ...none, argv: [], start: E, end: E + end, threads: [{ name: 'main', pid }], runs: [], roots: [], ...more }));
  file(1, 0, 400, { roots: [{ kind: 'http', name: 'GET /', thread: 0, t0: E + 90, t1: E + 200, first: -1, last: -1 }], runs: [{ node: 0, thread: 0, t0: E + 90, t1: E + 120 }, { node: 0, thread: 0, t0: E + 350, t1: E + 400 }] });
  file(2, 1, 100, {});
  writeFileSync(join(dir, 'heap-2.json'), JSON.stringify({ kept: { pid: 2, variables: [], walk: { took: 230 } } })); // from 100 to 330
  const rec = load(dir);
  rmSync(dir, { recursive: true });
  assert.deepEqual([rec.roots[0].t0, rec.roots[0].t1], [90, 200]);
  assert.deepEqual(rec.runs.map(r => [r.t0, r.t1]), [[90, 120], [220, 270]], 'only the 130 after the request go out');
});

test('the time in which a stopped worker reads its variables goes out of a parent with a worker thread, and a timer that began before keeps its time', () => {
  const E = 1e6, none = { gaps: [], parents: {}, nodes: [], resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], memory: [], allocs: [], roots: [], runs: [] };
  const ends = (parent: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = (name: string, pid: number, ppid: number, end: number, more: object) => writeFileSync(join(dir, `proc-${name}.json`), JSON.stringify({ pid, ppid, ...none, argv: [], start: E, end: E + end, threads: [{ name: 'main', pid }], ...more }));
    file('1', 1, 0, 400, parent); file('1-1', 1, 0, 50, {}); file('2', 2, 1, 100, {});
    writeFileSync(join(dir, 'heap-2.json'), JSON.stringify({ kept: { pid: 2, variables: [], walk: { took: 230 } } }));
    const rec = load(dir); rmSync(dir, { recursive: true }); return rec.meta.end;
  };
  const timer = { kind: 'timer', name: 'setTimeout', init: E + 50, trigger: -1, root: -1, stack: -1, resource: -1, settled: -1, settler: -1 };
  assert.equal(ends({}), 170); assert.equal(ends({ nodes: [timer], runs: [{ node: 0, thread: 0, t0: E + 350, t1: E + 360 }] }), 400);
  assert.equal(ends({ nodes: [timer], runs: [150, 250].map(t => ({ node: 0, thread: 0, t0: E + t, t1: E + t + 10 })) }), 190, 'with no `timers`, one that repeats keeps only its runs');
  // The child reads from 100 to 330, and its end is the step 1 at 340. The program ends at 400.
  const step = (x: object) => ({ ...timer, kind: 'reaction', init: E + 340, creator: 1, ...x }), every = { ...timer, creator: -1 }, exit = step({ kind: 'io', init: E + 10, creator: -1 });
  const stopped = (turns: number[], by: number, at: number, more: object[] = [], also: [number, number][] = [], timers = {}) => ends({ ppid: undefined, nodes: [every, exit, ...more], runs: [...turns.map(t => [0, t]), [1, 340], ...also].map(([node, t]) => ({ node, thread: 0, t0: E + t, t1: E + t })), timers: { last: 1, ended: [[0, E + at, by]], open: [], child: [[1, 2]], asked: [], ...timers } });
  assert.equal(stopped([150, 250, 350, 390], 0, 390), 400, 'it ended itself, later than the child');
  assert.equal(stopped([150, 250], 0, 250), 320, 'it ended itself while the child read: only the 80 after that go out');
  assert.equal(stopped([150, 250], 1, 340), 170, 'the end of the child ended it');
  assert.equal(stopped([150, 250], 3, 341, [step({ kind: 'io', init: E + 5, creator: -1, settled: E + 60 }), step({ trigger: 2 })]), 170, 'the same after an await of what was done before');
  assert.equal(stopped([150, 250], 1, 340, [{ ...every, init: E + 150, creator: 0 }], [[2, 185]]), 170, 'and a timer that its turn set');
  assert.equal(stopped([150, 250], 0, 0, [], [], { ended: [], open: [0] }), 170, 'it still repeated when the end of the child ended the program');
  assert.equal(stopped([150, 250, 341], 0, 0, [], [], { last: 0, ended: [], open: [0], idle: E + 345 }), 170, 'the same with `unref()`, when its own turn was the last step');
  assert.equal(stopped([150, 250, 390], 0, 0, [], [], { last: 0, ended: [], open: [0] }), 400, 'its own turn ended the program');
  const port = { ...exit, type: 'MESSAGEPORT' }, thread = { child: [] };
  assert.equal(stopped([150, 250], 2, 345, [port], [[2, 345]], thread), 170, 'in a thread that did not start the child, a message can say that the child ended');
  assert.equal(stopped([150, 250, 350, 390], 0, 390, [port], [], thread), 400, 'and there too, one that ended itself keeps its time');
  const timeout = { ...every, kind: 'io', type: 'Event', stack: 0, io: { kind: 'other', detail: 'a wait that ended with a timeout' } }, woken = (by: number, at: number) => ends({ frames: [{ name: 'f', file: 'a.py', line: 1, kind: 'own' }], stacks: [[0]], runs: [[0, 250], [1, 340], [3, at]].map(([node, t]) => ({ node, thread: 0, t0: E + t, t1: E + t })),
    nodes: [timeout, exit, step({ init: E + 250, creator: 0, settled: E + at, settler: by }), { ...timeout, kind: 'reaction', io: undefined, init: E + 250, creator: 0, trigger: 2 }], timers: { last: 1, ended: [], open: [], child: [[1, 2]], asked: [] } });
  assert.equal(woken(0, 300), 320, 'a loop of timeouts that something else of the program woke keeps its timeouts'); assert.equal(woken(1, 340), 170, 'one that the end of the child woke does not');
  assert.equal(stopped([150, 250, 350], 0, 354), 220, 'its first turn after the child can have looked for the end of it: it would have seen that at 150');
});

test('beside a child that reads its variables, a timer that repeats keeps its time, and one that goes on only until the child ends does not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), out = join(dir, 'out');
  writeFileSync(join(dir, 'worker.py'), "import time\nROWS = [{'id': i} for i in range(400_000)]\ntime.sleep(60)\n");
  writeFileSync(join(dir, 'parent.cjs'), `process.on('SIGTERM', () => {});
const child = require('node:child_process').spawn('${python}', ['worker.py'], { stdio: 'inherit' }); let n = 0;
if (process.argv[2] === 'own') { const t = setInterval(() => { if (++n === 60) clearInterval(t); }, 50); }
if (process.argv[2] === 'loop') (async () => { for (; n < 60; n++) await new Promise(r => setTimeout(r, 50)); })();
if (process.argv[2] === 'line') (async () => { let t; const nap = ms => new Promise(r => { t = setTimeout(r, ms); }); await nap(1400); nap(60_000); if (child.exitCode === null) await require('node:events').once(child, 'exit'); clearTimeout(t); })();
if (process.argv[2] === 'child') { const t = setInterval(() => n++, 50); child.on('exit', () => clearInterval(t)); }
`);
  writeFileSync(join(dir, 'parent.py'), `import signal, subprocess, sys, time
signal.signal(signal.SIGTERM, lambda *a: None)
child = subprocess.Popen([sys.executable, 'worker.py'])
if sys.argv[1] == 'own':
    for _ in range(60): time.sleep(.05)
while child.poll() is None: time.sleep(.05)
`);
  writeFileSync(join(dir, 'line.py'), `import asyncio, signal, sys
async def main():
    child = await asyncio.create_subprocess_exec(sys.executable, 'worker.py'); asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, lambda: None)
    await asyncio.sleep(1.4); await asyncio.wait_for(child.wait(), 60)
asyncio.run(main())
`);
  try {
    // `own`: how long the program's own timers take, in ms. In the two of 1,400 the wait for the child has a timer of its own, on the same line. In Node one helper sets both.
    for (const [program, own] of [['node parent.cjs own', 3000], ['node parent.cjs loop', 3000], ['node parent.cjs line', 1400], ['node parent.cjs child', 0], [`${python} parent.py own`, 3000], [`${python} line.py`, 1400], [`${python} parent.py child`, 0]] as const) {
      rmSync(out, { recursive: true, force: true }); await record(['/bin/sh', '-c', `cd '${dir}' && exec ${program}`], { out, seconds: 1 });
      const rec = load(out), child = rec.kept.find(k => k.variables[0]?.name === 'ROWS')!, took = child.walk!.took;
      assert.ok(took > 150_000, `${program}: the child reads for long enough to tell: ${took}`);
      if (own) assert.ok(rec.meta.end >= own * 1000 - 5000, `${program}: timers of ${own} ms are in ${rec.meta.end} us, and the child read for ${took}`);
      else assert.ok(rec.meta.end - child.end < 0.75 * took, `${program}: it ended ${rec.meta.end - child.end} us after the child, which read for ${took}`);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test('what the initializer of a Pool sets with global is there, and so are the class attributes of the main file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), file = join(dir, 'pool.py'), out = join(dir, 'out');
  writeFileSync(file, `import multiprocessing as mp, time
TABLE = None
class Store:
    rows = {}
def init(n):
    global TABLE
    TABLE = ['x' * 1000 for i in range(n)]
    Store.rows['a'] = 'r' * 3000
if __name__ == '__main__':
    with mp.get_context('spawn').Pool(1, init, (100,)) as p:
        time.sleep(60)
`);
  await record([python, file], { out, seconds: 2 });
  const worker = load(out).kept.find(k => k.variables.some(v => v.name === 'TABLE'))!;
  rmSync(dir, { recursive: true });
  assert.deepEqual(worker.variables.map(v => [v.name, v.line, v.times, v.largest.entries]), [['Store.rows', 4, 1, 1], ['TABLE', 2, 1, 100]]);
});

test('a worker that takes the place of a stopped one, as in a Pool, does not stay, and a command that saves something at the end does its work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-vars-')), pid = join(dir, 'pid'), saved = join(dir, 'saved');
  await record(['/bin/sh', '-c', `trap 'sleep 60 & echo $! > "${pid}"; (sleep 1 && echo yes > "${saved}") & exit' TERM; sleep 60 & wait`], { out: join(dir, 'out'), seconds: 0.3 });
  const late = +readFileSync(pid, 'utf8'), lives = () => { try { process.kill(late, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && lives(); i++) await new Promise(ok => setTimeout(ok, 20)); // a process that was killed takes a moment to go
  const stays = lives(); if (stays) process.kill(late, 'SIGKILL'); // else the test itself would wait for it
  for (let i = 0; i < 100 && !existsSync(saved); i++) await new Promise(ok => setTimeout(ok, 20));
  const done = existsSync(saved); rmSync(dir, { recursive: true });
  assert.ok(late > 0); assert.deepEqual([stays, done], [false, true]);
});
