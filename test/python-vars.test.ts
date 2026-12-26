// What a Python program's module variables hold, against sizes that the program itself says with sys.getsizeof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { recorderEnv } from '../src/run.ts';

const want = process.env.PERFLY_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;

// The hooks of the class would print, so a walk that runs code of the program changes the output.
const PROGRAM = `import sys, time, threading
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
  assert.equal(v('ONE').line, PROGRAM.split('\n').findIndex(l => l.startsWith('ONE =')) + 1);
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
