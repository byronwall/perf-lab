// What Python processes load again before their work, and the waits of a process that nobody needs at that time. Each case is a small program of its own.
// PERFLY_PYTHON picks the Python, as in python-recorder.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze, type Finding } from '../src/engine/index.ts';
import { load } from '../src/load.ts';
import { finding } from '../src/text.ts';

const want = process.env.PERFLY_PYTHON ?? 'python3', python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;
/** Runs `main` of these files with the recorder, and gives its analysis. */
function record(files: Record<string, string>, main: string) {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-workers-')), out = join(dir, 'out');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  execFileSync(python, [join(dir, main)], { cwd: dir, env: { ...process.env, PERFLY_OUT: out, PYTHONPATH: join(import.meta.dirname, '../record/python') } });
  const a = analyze(load(out)); rmSync(dir, { recursive: true }); return a;
}
const BURN = `import time
def burn(seconds):
    end = time.thread_time() + seconds
    while time.thread_time() < end:
        sum(range(1000))
`;

// A bakery: each round starts new workers, and each of them loads bakery.py again, with its slow import and the call that fills the shelves.
const BAKERY = (guard: boolean) => `import multiprocessing
import recipes
from work import burn

def fill_shelves():
    burn(.15)

def bake(cake):
    burn(.01)

${guard ? 'if __name__ == "__main__":\n    fill_shelves()' : 'fill_shelves()'}

if __name__ == '__main__':
    for day in range(2):
        ovens = [multiprocessing.get_context('spawn').Process(target=bake, args=(cake,)) for cake in range(3)]
        for oven in ovens:
            oven.start()
        for oven in ovens:
            oven.join()
`;
test('processes that load the main file of their parent again: which file, how often, and what it costs', () => {
  const files = { 'work.py': BURN, 'recipes.py': 'from work import burn\nburn(.1)\n' }, text = BAKERY(false), a = record({ ...files, 'bakery.py': text }, 'bakery.py'), fs = a.findings(), [f] = fs;
  assert.equal(f.kind, 'main-again'); assert.match(f.title, /^6 processes each loaded bakery\.py again before their work: [\d,]+ ms of CPU in all\.$/);
  const cpu = +f.title.match(/([\d,]+) ms/)![1].replaceAll(',', ''); assert.ok(cpu > 1200 && cpu < 2600, `6 × 250 ms: ${cpu}`);
  const all = finding(a, f); assert.match(all, new RegExp(`line ${text.split('\n').indexOf('fill_shelves()') + 1}, which calls fill_shelves: `)); assert.match(all, /line 2, an import: /); assert.match(all, /process bake/);
  assert.match(f.next, /^Put the code of line \d+ under if __name__ == "__main__":, so that only the main program runs it\. Move imports/);
  assert.ok(f.saving.us > 300_000 && f.saving.us <= a.rec.meta.end, `it waited for them: ${f.saving.us}`);
  // The time is in this finding, and in no other.
  assert.deepEqual(fs.filter(x => x !== f && !x.minor && /fill_shelves|recipes/.test(finding(a, x)) && x.roots.some(r => a.rec.roots[r].name === 'process bake')).map(x => x.title), []);
  // With the guard the call is gone. The import is left, and the advice is about that.
  const b = record({ ...files, 'bakery.py': BAKERY(true) }, 'bakery.py'), g = b.findings().find(x => x.kind === 'main-again')!;
  assert.doesNotMatch(finding(b, g), /fill_shelves/); assert.match(g.next, /^Move the imports/); assert.ok(g.cost[0].us < f.cost[0].us);
});

// A waiter who takes orders from standard input, and looks for them every 10 ms.
const WAITER = `import select, sys
while True:
    ready, _, _ = select.select([sys.stdin], [], [], .01)
    if ready and not sys.stdin.readline():
        break
`;
const START = `import subprocess, sys
from work import burn
def start(name, **more):
    return subprocess.Popen([sys.executable, name], **more)
`;
/** The name of the program is `Python` with a framework build on macOS, and `python3` or so elsewhere. */
const of = (name: string, rest = '') => new RegExp(`^python\\S* ${name.replace('.', '\\.')}${rest}`, 'i');
const waits = (fs: Finding[], name: string) => fs.filter(f => f.kind === 'many-waits' && !f.minor && of(name, ' ').test(f.title));

test('a process that waits for its next job while its parent waits for another one has no finding', () => {
  const a = record({ 'work.py': BURN, 'waiter.py': WAITER, 'cook.py': 'from work import burn\nburn(1)\n', 'cafe.py': `${START}
waiter = start('waiter.py', stdin=subprocess.PIPE)
start('cook.py').wait()
waiter.stdin.close()
waiter.wait()
` }, 'cafe.py'), i = a.rec.roots.findIndex(r => of('waiter.py', '$').test(r.name));
  assert.deepEqual(waits(a.findings(), 'waiter.py').map(f => f.title), []);
  assert.ok((a.ledger(i).totals.io ?? 0) > 600_000, 'the time is in the recording');
});
test('a process that waits for a parent that is slow to give out work keeps its finding, and it names the parent', () => {
  const a = record({ 'work.py': BURN, 'waiter.py': WAITER, 'cafe.py': `${START}
waiter = start('waiter.py', stdin=subprocess.PIPE)
burn(1)
waiter.stdin.close()
waiter.wait()
` }, 'cafe.py'), [f] = waits(a.findings(), 'waiter.py');
  assert.match(f.title, /^python\S* waiter\.py waits [\d,]+ ms of [\d,]+ ms for input, most of it while its parent runs its own code\.$/i); assert.match(finding(a, f), /of it python\S* cafe\.py #0 ran its own code/i); assert.ok(f.saving.us < 200_000, `${f.saving.us}`);
  assert.match(a.findings()[0].title, /^python\S* cafe\.py spends [\d,]+ ms of [\d,]+ ms in burn/i, 'the code of the parent comes first');
});
// Nobody writes to this socket: it stands for a slow answer from another machine.
const SHOP = `import select, socket, time
mine, other = socket.socketpair()
end = time.monotonic() + 1
while time.monotonic() < end:
    select.select([mine], [], [], .01)
`;
test('a process that waits for something else keeps its finding when its parent needs it, also through a process beside it', () => {
  const a = record({ 'work.py': BURN, 'shop.py': SHOP, 'cafe.py': `${START}
start('shop.py').wait()
` }, 'cafe.py'); assert.equal(waits(a.findings(), 'shop.py').length, 1);
  // The parent waits for the waiter, and the waiter for the shop: the waiter does not work at that time.
  const b = record({ 'work.py': BURN, 'shop.py': SHOP, 'waiter.py': WAITER, 'cafe.py': `${START}
shop = start('shop.py', stdout=subprocess.PIPE)
waiter = start('waiter.py', stdin=shop.stdout)
shop.stdout.close()
waiter.wait()
shop.wait()
` }, 'cafe.py'); assert.equal(waits(b.findings(), 'shop.py').length, 1);
});
test('a process that waits for the processes that it started: it says so, and a late look at their end is a finding', () => {
  const files = (every: number, work: number) => ({ 'work.py': BURN, 'cook.py': `from work import burn\nburn(${work})\n`, 'host.py': `${START}
import select, socket
mine, other = socket.socketpair()
for guest in range(${work < .1 ? 9 : 3}):
    cook = start('cook.py')
    while cook.poll() is None:
        select.select([mine], [], [], ${every})
`, 'cafe.py': `${START}\nstart('host.py').wait()\n` });
  const a = record(files(.02, .4), 'cafe.py'), [f] = waits(a.findings(), 'host.py');
  assert.match(f.title, /^python\S* host\.py waits [\d,]+ ms of [\d,]+ ms, most of it while the 3 processes that it started work\.$/i); assert.match(finding(a, f), /3 × python\S* cook\.py, of their time: own code/i); const waited = +f.title.match(/waits ([\d,]+) ms/)![1].replaceAll(',', '') * 1000;
  assert.ok(f.saving.us < 0.35 * waited, `the work of the cooks is no saving: ${f.saving.us} of ${waited}`);
  // Each cook is done long before the host looks.
  const b = record(files(.6, .02), 'cafe.py'), [g] = waits(b.findings(), 'host.py'); assert.match(g.title, /^python\S* host\.py awaits one other I\/O call 9 times/i); assert.ok(g.saving.us > 2_000_000);
});

// A slow answer from elsewhere, asked for every 10 ms. Nobody writes to this socket.
const POLL = `import select, socket
mine, other = socket.socketpair()
def poll(times):
    for _ in range(times):
        select.select([mine], [], [], .01)
`;
const polls = (a: ReturnType<typeof record>, name: string) => a.findings().filter(f => f.kind === 'many-waits' && !f.minor && of(name, ' awaits one other I/O call').test(f.title));

test('a process that waits for an answer while its parent is busy keeps its saving, because the parent needs it later', () => {
  const files = { 'work.py': BURN, 'poll.py': POLL, 'worker.py': 'from work import burn\nfrom poll import poll\npoll(25)\nburn(.65)\n', 'other.py': 'from work import burn\nburn(.55)\n' };
  for (const meanwhile of ["start('other.py').wait()", 'burn(.55)']) {
    const a = record({ ...files, 'main.py': `${START}worker = start('worker.py')\n${meanwhile}\nworker.wait()\n` }, 'main.py'), [f] = polls(a, 'worker.py');
    assert.ok(f && f.saving.us > 200_000, `${meanwhile}: ${f?.title}`);
  }
});
test('the part of a wait that no process explains keeps its saving', () => {
  const a = record({ 'work.py': BURN, 'cook.py': 'from work import burn\nburn(.3)\n', 'main.py': `${START}import select, socket
mine, other = socket.socketpair()
for guest in range(8):
    cook = start('cook.py')
    while cook.poll() is None:
        select.select([mine], [], [], .15)
` }, 'main.py'), f = a.findings().find(f => f.kind === 'many-waits' && of('main.py').test(f.title))!;
  assert.match(f.title, /most of it while the 8 processes that it started work/); assert.ok(f.saving.us > 200_000, `${f.saving.us}`); assert.match(f.saving.text, /the part in which none of them worked/); assert.match(f.next, /looks for their end too late/);
});
test('each wait is judged by itself: not by another call of the process, and not by another process with the same name', () => {
  const fetch = 'import sys\nfrom poll import poll\npoll(int(sys.argv[1]))\n';
  // The first call waits while the parent is busy. The repeated one does not.
  const a = record({ 'work.py': BURN, 'poll.py': POLL, 'fetch.py': 'import select\nfrom poll import mine, poll\nselect.select([mine], [], [], .45)\npoll(25)\n', 'main.py': `${START}p = start('fetch.py')\nburn(.42)\np.wait()\n` }, 'main.py');
  assert.ok(polls(a, 'fetch.py')[0]?.saving.us > 200_000);
  const b = record({ 'work.py': BURN, 'poll.py': POLL, 'fetch.py': fetch, 'main.py': `import subprocess, sys
from work import burn
p = subprocess.Popen([sys.executable, 'fetch.py', '20'])
burn(.45)
p.wait()
subprocess.Popen([sys.executable, 'fetch.py', '15']).wait()
` }, 'main.py');
  assert.ok(b.findings().some(f => f.kind === 'many-waits' && of('fetch.py').test(f.title) && f.saving.us > 120_000));
});
test('a wrapper that only waits for its own child does not work, so the process that holds both up keeps its finding', () => {
  const a = record({ 'work.py': BURN, 'poll.py': POLL, 'reader.py': WAITER, 'waiter.py': `${START}start('reader.py').wait()\n`, 'shop.py': 'from poll import poll\npoll(40)\n', 'main.py': `${START}
shop = start('shop.py', stdout=subprocess.PIPE)
waiter = start('waiter.py', stdin=shop.stdout)
shop.stdout.close()
waiter.wait()
shop.wait()
` }, 'main.py');
  assert.ok(polls(a, 'shop.py')[0]?.saving.us > 250_000);
});

const spawn = (top: string, work: string, main: string) => `import multiprocessing, select, socket, time
from work import burn
mine, other = socket.socketpair()
${top}
def work():
    ${work}
if __name__ == '__main__':
    context = multiprocessing.get_context('spawn')
${main.split('\n').map(l => `    ${l}`).join('\n')}
`;
const again = (a: ReturnType<typeof record>) => a.findings().find(f => f.kind === 'main-again')!;
test('loading the main file again delays what comes after it: the parent can lose the time in a later wait', () => {
  const a = record({ 'work.py': BURN, 'main.py': spawn('burn(.2)', 'burn(.38)', 'p = context.Process(target=work)\np.start()\nburn(.36)\np.join()') }, 'main.py'), f = again(a), joined = (a: ReturnType<typeof record>) => a.ledger(0).totals.child ?? 0;
  assert.ok(f.saving.us > 120_000 && f.saving.us <= joined(a), `${f.saving.us} of ${joined(a)}`);
  // A sleep of the parent is not a wait for that process.
  const b = record({ 'work.py': BURN, 'main.py': spawn('burn(.2)', 'pass', 'p = context.Process(target=work)\np.start()\ntime.sleep(1.5)\np.join()') }, 'main.py');
  assert.ok(again(b).saving.us <= joined(b) + 5000, `${again(b).saving.us} of ${joined(b)}`);
});
test('a wait at the end of the main file is a part of its load, also with little CPU', () => {
  const f = again(record({ 'work.py': BURN, 'main.py': spawn('burn(.02)\nfor _ in range(10): select.select([mine], [], [], .03)', 'pass', 'p = context.Process(target=work)\np.start()\np.join()') }, 'main.py'));
  assert.ok(f, 'the load is a finding'); assert.ok(f.saving.us > 250_000, `${f.saving.us}`);
});
test('the time of the loads is not also a saving of the parent that joins the processes', () => {
  const a = record({ 'work.py': BURN, 'main.py': spawn('burn(.085)', 'pass', 'for _ in range(9):\n    p = context.Process(target=work)\n    p.start()\n    p.join()') }, 'main.py'), f = again(a), end = a.rec.roots[0].t1 - a.rec.roots[0].t0;
  const joins = a.findings().filter(x => (x.kind === 'many-waits' || x.kind === 'slow-wait' || x.kind === 'serial-awaits') && x.exemplar === 0 && !x.minor);
  assert.ok(f.saving.us > 600_000, `${f.saving.us}`); for (const j of joins) assert.ok(j.saving.us + f.saving.us <= end, `${j.title}: ${j.saving.us} + ${f.saving.us} of ${end}`);
});
