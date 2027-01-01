// The disk that a command took. First the sums, from changes of files that are written here. Then real programs that take known amounts, in Python and in Node: see
// patients/disk.py and patients/disk.mjs. PERFLY_PYTHON picks the Python, as in python-recorder.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { briefly, disk, diskAt, named, replay } from '../src/disk.ts';
import { analyze } from '../src/engine/index.ts';
import { load } from '../src/load.ts';
import type { DiskOp, Recording } from '../src/recording.ts';
import { record } from '../src/run.ts';
import { overview } from '../src/text.ts';

const MAC = process.platform === 'darwin', repo = join(import.meta.dirname, '..'), want = process.env.PERFLY_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;
const op = (o: Partial<DiskOp> & Pick<DiskOp, 'op' | 't' | 'path'>): DiskOp => ({ stack: -1, node: -1, root: -1, ...o });
const put = (t: number, path: string, ino: number, bytes: number, more: Partial<DiskOp> = {}) => op({ op: 'put', t, path, ino, bytes, ...more }), drop = (t: number, path: string, ino: number, bytes: number, more: Partial<DiskOp> = {}) => op({ op: 'drop', t, path, ino, bytes, ...more });
/** The total after each change. */
const line = (ops: DiskOp[]) => { const out: number[] = []; let n = 0; replay(ops, (_, d) => { out.push(n += d.change); }); return out; };

test('a file counts from its write to its delete, also with another name', () => {
  assert.deepEqual(line([put(1, '/a', 1, 10), put(2, '/a', 1, 30), op({ op: 'move', t: 3, path: '/b', from: '/a' }), drop(4, '/b', 1, 30)]), [10, 30, 0]);
  assert.deepEqual([...replay([put(1, '/x/a', 1, 10), op({ op: 'move', t: 2, path: '/y', from: '/x' })]).alive.values()].map(f => f.path), ['/y/a']);
});
test('a file that was there before counts only for what it grew', () => {
  assert.deepEqual(line([put(1, '/old', 1, 50, { was: 40, old: 1 }), put(2, '/old', 1, 30), drop(3, '/old', 1, 30, { old: 1 })]), [10, 0, 0]);
  assert.deepEqual(line([drop(1, '/old', 1, 40, { old: 1 })]), []);
});
test('a full copy that is cloned goes only with its last clone', () => assert.deepEqual(line([put(1, '/a', 1, 10), put(2, '/b', 2, 0, { of: 10 }), drop(3, '/a', 1, 0), drop(4, '/b', 2, 10)]), [10, 10, 10, 0]));
test('a file of an unknown program counts from its last change', () => {
  const seen: [number, number][] = []; let n = 0; replay([put(5, '/a', 1, 1), drop(9, '/x', 7, 20, { made: 3 })], (o, d) => seen.push([o.t, n += d.change]));
  assert.deepEqual(seen, [[3, 20], [5, 21], [9, 1]]);
});
test('a file that a recorded program wrote is not counted again when its parent finds it', () => assert.deepEqual(line([put(1, '/a', 1, 10), op({ op: 'found', t: 2, path: '/a', ino: 1, bytes: 10, by: 'sh' })]), [10]));
test('a number of a deleted file that Linux gives to the next one is another file', () => assert.deepEqual(line([put(1, '/a', 1, 10), drop(2, '/a', 1, 10), op({ op: 'found', t: 3, path: '/b', ino: 1, bytes: 4, by: 'cp' })]), [10, 0, 4]));
test('the same number again, also with the same path, or for files that nobody saw before their delete', () => {
  assert.deepEqual(line([put(1, '/a', 1, 10), drop(2, '/a', 1, 10), op({ op: 'found', t: 3, path: '/a', ino: 1, bytes: 4, by: 'cp' })]), [10, 0, 4]);
  assert.deepEqual(line([put(1, '/w/a', 1, 10), op({ op: 'gone', t: 2, path: '/w', by: 'rm' }), op({ op: 'found', t: 3, path: '/w/a', ino: 1, bytes: 4, by: 'cp' })]), [10, 0, 4]);
  assert.deepEqual(line([drop(9, '/x', 7, 20, { made: 3 }), drop(15, '/y', 7, 30, { made: 8 })]), [20, 0, 30, 0]);
  assert.deepEqual(line([drop(9, '/x', 7, 20, { made: 3 }), put(12, '/y', 7, 5)]), [20, 0, 5]);
});
test('a folder that a program without a recorder deleted takes all files in it along', () => assert.deepEqual(line([put(1, '/w/a', 1, 10), put(2, '/w2/b', 2, 5), op({ op: 'gone', t: 3, path: '/w', by: 'rm' })]), [10, 15, 5]));

test('the short line for the page keeps the peak and the end', () => {
  const ops = Array.from({ length: 9000 }, (_, i) => put(i + 1, `/w/${i}`, i, 1)).concat(Array.from({ length: 8000 }, (_, i) => drop(9001 + i, `/w/${i}`, i, 1))).map(o => ({ ...o, pid: 1 }));
  const rec = { meta: { end: 17_000 }, roots: [], stacks: [], frames: [], disk: { ops, took: 0, free: [], gone: [] } } as unknown as Recording, d = briefly(rec)!;
  assert.ok(d.line.t.length <= 3002, `${d.line.t.length}`); assert.equal(d.line.t.length, d.copies.length); assert.equal(Math.max(...d.line.v), 9000); assert.equal(d.line.v.at(-1), 1000); assert.equal(diskAt(d, 20_000), d.left);
});
test('a path that all folders share is said once', () => {
  const at = (path: string) => ({ path, bytes: 1, files: 1 });
  assert.deepEqual([named([at('/a/b/c'), at('/a/bd')]).top, named([at('/a/b/c'), at('/a/bd')]).rows.map(r => r.name)], ['/a', ['b/c', 'bd']]); assert.deepEqual(named([at('/a/b')]).rows[0].name, '/a/b'); assert.equal(named([at('/a'), at('/b')]).top, '');
});

const KB = 1024, MB = KB * KB, SHELF = 40 * 256 * KB;
const near = (got: number, want: number, what: string, room = 40 * KB) => assert.ok(Math.abs(got - want) <= room, `${what}: ${got} is not ${want}`);
/** Records a command in a folder of its own, which has a shelf of 10 MB. */
async function run(of: (dir: string) => string[], f: (d: NonNullable<ReturnType<typeof disk>>, text: string, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-disk-')), out = join(dir, 'out');
  try {
    mkdirSync(join(dir, 'shelf')); mkdirSync(join(dir, 'work')); for (let i = 0; i < 40; i++) writeFileSync(join(dir, 'shelf', `book-${i}`), randomBytes(256 * KB));
    assert.equal(await record(of(dir), { out, heap: false }), 0); const a = analyze(load(out)), d = disk(a.rec); assert.ok(d); assert.deepEqual(a.rec.meta.gaps.filter(g => /disk|file was/i.test(g)), []); f(d, overview(a), dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** On a fast machine, a file can be written and deleted by a child before the sampler looks at it. This makes each machine such a one: the sampler never looks. */
const NO_LOOK = "import sys; sys.modules['perfly_disk'].FIRST = 10 ** 12";
const script = (dir: string, name: string, text: string) => { const f = join(dir, name); writeFileSync(f, text); return f; };

for (const [name, cmd] of [['Python', [python, join(repo, 'patients/disk.py')]], ['Node', [process.execPath, join(repo, 'patients/disk.mjs')]]] as const) test(`${name}: what it took, what is left, who wrote it`, { skip: !MAC && 'the clone needs APFS' }, () => run(dir => [...cmd, join(dir, 'shelf'), join(dir, 'work')], (d, text, dir) => {
  near(d.peak.v, 3 * SHELF + MB, 'the peak'); near(d.left, 2 * SHELF + MB, 'what is left'); near(d.written, 3 * SHELF + 13 * MB, 'written'); near(d.deleted, SHELF + 12 * MB, 'deleted'); near(d.copiedAtPeak, 3 * SHELF, 'copies');
  assert.equal(d.known, 'measured'); assert.equal(d.files, 4 * 40 + 3); assert.equal(diskAt(d, d.peak.t), d.peak.v);
  const table = text.slice(text.search(/^Disk: /m)), by = (x: string) => table.split('\n').find(l => l.includes(x)) ?? ''; // other parts of the text can name the same lines
  assert.match(by(name === 'Python' ? 'copy_shelf (disk.py:15)' : 'copyShelf (disk.mjs:13)'), /10\.5 MB +10\.5 MB .* 40 .*\[copies\]/); assert.match(by(name === 'Python' ? 'write_draft (disk.py:19)' : 'writeDraft (disk.mjs:16)'), /0 B +6\.3 MB +6\.3 MB +1 /);
  assert.match(by('shares'), /cp, started by main .*shares 10\.5 MB/); assert.match(text, /At the peak it was in \S+\/work: child-\d 10\.5 MB, /); assert.match(text, /Disk: up to 32\.5 MB .* 22 MB left at the end \[measured\]/);
  assert.deepEqual(d.folders.map(f => f.path.split('/').at(-1)).sort(), ['child-0', 'child-1', 'whole']);
  // The truth of another program: the full size of what is there is a clone more than what it takes.
  const du = +execFileSync('du', ['-sk', join(dir, 'work')], { encoding: 'utf8' }).split('\t')[0] * KB; near(du, d.left + SHELF, 'du');
}));

test('a clone that is changed takes only what changed', { skip: !MAC && 'the clone needs APFS' }, () => run(dir => [python, script(dir, 'edit.py', `
import subprocess
subprocess.run(['cp', '-c', 'shelf/book-1', 'work/a'], cwd=${JSON.stringify(dir)}, check=True)
with open(${JSON.stringify(join(dir, 'work/a'))}, 'r+b') as f:
    f.write(bytes(64 * 1024))
`)], d => near(d.left, 64 * KB, 'left', 16 * KB)));

test('what no recorder saw is known from its delete, and what a command deletes goes', () => run(dir => [python, script(dir, 'killed.py', `
import os, shutil, signal, subprocess, sys
${NO_LOOK}
work = ${JSON.stringify(join(dir, 'work'))}
os.mkdir(work + '/a'); os.mkdir(work + '/b')
# It writes 3 MB and is killed, so it leaves no recording, and nothing on its command line says where.
subprocess.run([sys.executable, '-c', "import os, signal; open(os.environ['TO'], 'wb').write(os.urandom(3 << 20)); os.kill(os.getpid(), signal.SIGKILL)"], env={**os.environ, 'TO': work + '/a/lost'})
with open(work + '/b/mine', 'wb') as f:
    f.write(os.urandom(2 << 20))
shutil.rmtree(work + '/a')
subprocess.run(['rm', '-r', work + '/b'], check=True)
`)], d => { near(d.unseen, 3 * MB, 'unseen'); near(d.peak.v, 5 * MB, 'the peak'); near(d.left, 0, 'left'); near(d.deleted, 5 * MB, 'deleted'); }));

for (const [how, first] of [['', ''], [', and was there before its child began', NO_LOOK]]) test(`a file that disappears with nobody looking is not left at the end${how}`, () => run(dir => [python, script(dir, 'late.py', `
import os
${first}
p = ${JSON.stringify(join(dir, 'work/x'))}
with open(p, 'wb') as f:
    f.write(os.urandom(2 << 20))
os.system('rm ' + p)
`)], d => { near(d.peak.v, 2 * MB, 'the peak'); near(d.left, 0, 'left'); }));

test('a file that was open and empty for a while, and is then written and deleted by a child', () => run(dir => [python, script(dir, 'slow.py', `
import os, sys, time
p = ${JSON.stringify(join(dir, 'work/x'))}
with open(p, 'wb') as f:
    time.sleep(0.1)
    sys.modules['perfly_disk'].poll = lambda t: None  # no look by the sampler from here on, as on a fast machine
    f.write(bytes(2 << 20))
os.system('rm ' + p)
`)], d => { near(d.peak.v, 2 * MB, 'the peak'); near(d.left, 0, 'left'); }));

for (const [name, cmd] of [['Python', (dir: string) => [python, script(dir, 'old.py', `import os; os.chmod('${dir}/shelf/book-1', 0o600); os.remove('${dir}/shelf/book-1'); os.rename('${dir}/shelf/book-2', '${dir}/shelf/x'); os.remove('${dir}/shelf/x')`)]],
  ['Node', (dir: string) => [process.execPath, script(dir, 'old.mjs', `import fs from 'node:fs'; fs.chmodSync('${dir}/shelf/book-1', 0o600); fs.unlinkSync('${dir}/shelf/book-1'); fs.renameSync('${dir}/shelf/book-2', '${dir}/shelf/x'); fs.unlinkSync('${dir}/shelf/x');`)]]] as const)
  test(`${name}: a file that was there before is no new one after a change of its mode or its name`, () => run(cmd, d => { assert.deepEqual([d.peak.v, d.left, d.unseen], [0, 0, 0]); assert.equal(d.old, 2); }));

test('Node: a flag as a number that adds to a file does not count as one that empties it', () => run(dir => [process.execPath, script(dir, 'add.mjs', `
import fs from 'node:fs'; const c = fs.constants, f = fs.openSync('${dir}/shelf/book-1', c.O_WRONLY | c.O_APPEND); fs.writeSync(f, Buffer.alloc(65536, 1)); fs.closeSync(f);
`)], d => { near(d.written, 64 * KB, 'written', 8 * KB); near(d.left, 64 * KB, 'left', 8 * KB); }));

test('Python: a fork, a file that is replaced, a folder that moves, a database', () => run(dir => [python, script(dir, 'more.py', `
import os, sqlite3, sys
from pathlib import Path
w = Path(${JSON.stringify(join(dir, 'work'))})
def write(p, n):
    p.write_bytes(os.urandom(n << 20))
write(w / 'a', 1); write(w / 'b', 2); os.replace(w / 'b', w / 'a')
(w / 'd').mkdir(); write(w / 'd/c', 1); (w / 'd').rename(w / 'e')
pid = os.fork()
if not pid:
    write(w / 'forked', 1); (w / 'e/c').unlink(); os._exit(0)
os.waitpid(pid, 0)
db = sqlite3.connect(w / 'db'); db.execute('create table t(x)'); db.execute('insert into t values (zeroblob(3000000))'); db.commit(); db.close()
`)], d => { near(d.left, 3 * MB + 3_000_000, 'left', 100 * KB); near(d.written, 8 * MB, 'written', 200 * KB); assert.ok(d.writers.some(x => x.by === undefined && x.wrote >= 2.9e6)); }));

test('Node: streams, handles, a folder that moves, a copy of a folder', () => run(dir => [process.execPath, script(dir, 'more.mjs', `
import fs from 'node:fs'; import { once } from 'node:events'; import { execSync } from 'node:child_process'; import { randomBytes } from 'node:crypto'; import { promisify } from 'node:util';
process.chdir(${JSON.stringify(dir)}); const mb = n => randomBytes(n << 20);
const s = fs.createWriteStream('work/stream'); s.write(mb(1)); s.end(mb(1)); await once(s, 'close');
fs.writeFileSync('work/a', mb(1)); fs.appendFileSync('work/a', mb(1)); fs.writeFileSync('work/b', mb(1)); fs.renameSync('work/b', 'work/a');
fs.mkdirSync('work/d'); await promisify(fs.writeFile)('work/d/c', mb(1)); await fs.promises.rename('work/d', 'work/e'); fs.unlinkSync('work/e/c');
await fs.promises.cp('shelf', 'work/shelf', { recursive: true }); await fs.promises.rm('work/shelf', { recursive: true }); execSync('cp -R shelf work/again && rm -r work/again/book-1');
`)], d => { near(d.left, 3 * MB + SHELF - 256 * KB, 'left'); near(d.peak.v, 3 * MB + SHELF, 'the peak', 300 * KB); near(d.copiedAtPeak, SHELF, 'copies', 300 * KB); }));

test('the program sees the same errors, and a program that writes nothing says so', async () => {
  const code = `import os, shutil
for f in (lambda: open('/no/such/file', 'w'), lambda: os.remove('/no/such'), lambda: os.rename('/no/a', '/no/b'), lambda: shutil.copyfile('/no/a', '/no/b'), lambda: open(b'\\0', 'w')):
    try: f()
    except Exception as e: print(type(e).__name__, e)
`;
  await run(dir => [python, script(dir, 'err.py', `import sys\nsys.stdout = open(${JSON.stringify(join(dir, 'said'))}, 'w')\n${code}`)], (_, __, dir) => assert.equal(execFileSync('cat', [join(dir, 'said')], { encoding: 'utf8' }), spawnSync(python, ['-c', code], { encoding: 'utf8' }).stdout));
  for (const cmd of [[python, '-c', '0'], [process.execPath, '-e', '0']]) await run(() => cmd, (d, text) => { assert.equal(d.files, 0); assert.match(text, /Disk: it wrote no file that perfly saw/); });
});


test('Python: what perfly does for a file is its own work, wherever the looks fall, and its hook is in no table of the program', { timeout: 60_000 }, async () => {
  // Each look at a file takes 0.3 ms of CPU here, and keeps the GIL. The program asks for a long switch interval, so the sampler gets the GIL mostly where a call lets it go, and that is not
  // in this work. On Linux many looks fall so by themselves.
  const MAIN = `import argparse, dataclasses, json, random, sys, time
disk = sys.modules['perfly_disk']; write, spun = disk.write, [0]
def slow(*a):
    sys.setswitchinterval(0.05)
    began = time.thread_time_ns()
    while time.thread_time_ns() < began + 300_000: pass
    spun[0] += time.thread_time_ns() - began
    write(*a)
disk.write = slow
def write_drafts():
    for i in range(1000):
        with open(f'work/{i % 50}', 'w') as f: f.write('x' * 100)
def compute():
    end = time.process_time() + 0.2
    while time.process_time() < end: pass
write_drafts(); compute()
with open('spun', 'w') as f: f.write(str(spun[0] // 1000))
`;
  const dir = mkdtempSync(join(tmpdir(), 'perfly-hook-')), cwd = process.cwd();
  try {
    mkdirSync(join(dir, 'work')); writeFileSync(join(dir, 'main.py'), MAIN); process.chdir(dir); assert.equal(await record([python, 'main.py'], { out: 'out', heap: false }), 0);
    const a = analyze(load('out')), { rec } = a, own = rec.recorder.reduce((s, x) => s + x.us, 0), least = +readFileSync('spun', 'utf8');
    assert.deepEqual(rec.frames.filter(f => /perfly_\w+\.py$/.test(f.file)), []);
    // The rest of the work for a file comes on top of `least`.
    assert.ok(own > 0.97 * least && own < 1.5 * least, `own work ${own}, at least ${least}`); assert.match(overview(a), /perfly itself used [\d.]+ ms more\. That is not in these numbers/);
  } finally { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); }
});
