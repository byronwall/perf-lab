// Records the two stock patients, drives the planted faults, and asks the engine about each route.
// The expected answers are in patients/truth.json and patients/truth-python.json. PERF_LAB_PYTHON picks the interpreter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from '../src/load.ts';
import { recorderEnv } from '../src/run.ts';
import { analyze, type Analysis, type Finding, type Cause } from '../src/engine/index.ts';

const repo = join(import.meta.dirname, '..');
const want = process.env.PERF_LAB_PYTHON ?? 'python3';
const python = /^\d/.test(want) ? execFileSync('uv', ['python', 'find', '--no-project', want], { encoding: 'utf8' }).trim() : want;

async function record(cmd: string[]): Promise<{ a: Analysis; out: string }> {
  const out = mkdtempSync(join(tmpdir(), 'perf-lab-patient-'));
  const server = spawn(cmd[0], cmd.slice(1), { env: { ...recorderEnv(out), PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  const port = await new Promise<string>((ok, no) => {
    server.stdout.on('data', d => { const m = /listening (\d+)/.exec(text += d); if (m) ok(m[1]); });
    server.on('exit', () => no(new Error('the patient ended early')));
  });
  execFileSync(process.execPath, [join(repo, 'patients/drive.mjs'), port]);
  const ended = new Promise(ok => server.on('exit', ok));
  server.kill('SIGTERM');
  await ended;
  return { a: analyze(load(out)), out };
}

/** The Mac is often busy, so a time may be late, but never early. */
const near = (ms: number, expected: number, what: string, late = 40) => assert.ok(ms > expected - 3 && ms < expected + late, `${what}: ${ms.toFixed(1)} ms, expected about ${expected}`);

function check(a: Analysis, truth: any) {
  // What must hold on any recording. No view changes what another reads: the stalls are the same when the findings are read first.
  // The parts of a stall are at most its time. A finding's number, by how it is known, adds up to that number, and no text has a
  // negative time. (tmp/check-all.ts checks this and more on every recording in tmp/.)
  const st = a.stalls(), other = analyze(a.rec);
  other.findings({ replays: 0 });
  assert.deepEqual(other.stalls(), st);
  for (const x of st) assert.ok(x.parts.reduce((v, p) => v + p.us, 0) <= x.t1 - x.t0 + 1, `stall parts ${JSON.stringify(x)}`);
  const { roots } = a.rec, fs = a.findings();
  for (const f of fs) {
    const c = f.certain, cost = f.cost.reduce((v, y) => v + y.us, 0);
    assert.ok(c.measured >= 0 && c.inferred >= 0 && c.bound >= 0 && (!f.cost.length || Math.abs(c.measured + c.inferred + c.bound - cost) <= 1), `certainty of ${f.title}`);
    for (const t of [f.title, f.how, f.limits, f.next, f.saving.text, ...f.evidence.map(e => e.text)]) assert.ok(!/(^|[\s(])-\d|NaN|undefined/.test(t), t);
  }
  const of = (route: string) => roots.map((r, i) => ({ ...r, i, wall: (r.t1 - r.t0) / 1000 })).filter(r => r.name === `GET /${route}`).sort((x, y) => x.t1 - y.t1);
  const part = (i: number, ...causes: Cause[]) => causes.reduce((s, c) => s + (a.ledger(i).totals[c] ?? 0), 0) / 1000;
  const finding = (kind: Finding['kind'], route: string) => { const f = fs.find(f => f.kind === kind && roots[f.exemplar]?.name === `GET /${route}`); assert.ok(f, `no ${kind} finding for /${route}`); return f; };
  const words = (f: Finding) => [f.title, ...f.evidence.map(e => e.text), f.next].join(' ');

  // Timers: the whole wall is timer wait, and nothing else is a finding worth a look.
  for (const route of ['clean', 'serial', 'fanout', 'race']) for (const r of of(route)) { near(r.wall, truth[route].wall, route); near(part(r.i, 'timer'), truth[route].wall, `${route} timer`, 15); }
  assert.deepEqual(fs.filter(f => f.saving.worst > 8000 && f.roots.length && f.roots.every(i => roots[i].name === 'GET /clean')).map(f => f.title), [], 'clean has nothing to fix');

  // serial: three steps in a row. Together they take the longest one.
  const serial = finding('serial-awaits', 'serial'), [s] = of('serial');
  for (const name of truth.serial.functions ?? ['loadUser', 'loadOrders', 'loadPrices']) assert.ok(words(serial).includes(name), `serial names ${name}`);
  near(a.replay(serial.change!).of(s.i).now / 1000, truth.serial.whatif_parallel, 'serial, steps together', 6);
  assert.equal(serial.known, 'inferred', 'nothing measures that the steps are independent');

  // fanout: one branch is the path. Without it, the next branch sets the time.
  const branch = finding('slow-branch', 'fanout'), [f] = of('fanout');
  assert.ok(words(branch).includes(truth.fanout.critical), `fanout names ${truth.fanout.critical}`);
  near(a.replay(branch.change!).of(f.i).now / 1000, truth.fanout.whatif_without_critical, 'fanout without the slow branch', 6);

  // race: the 200 ms loser is not on the path.
  const race = a.ledger(of('race')[0].i);
  assert.ok(race.off.some(o => o.cause === 'timer' && (o.t1 < 0 || o.t1 > race.t1)), 'the loser of the race is off the path');

  // hog and victim: the victim was ready after 10 ms and waited for the loop. The hog's function is named.
  const [hog] = of('hog'), [victim] = of('victim'), blocked = finding('loop-blocked', 'victim'), own = finding('own-code', 'hog');
  near(part(hog.i, 'run'), truth.hog.wall, 'hog runs');
  assert.ok(words(own).includes(truth.hog.function), `hog names ${truth.hog.function}`);
  near(part(victim.i, 'timer'), truth.victim.ready_after, 'victim timer', 10);
  near(part(victim.i, 'queued', 'gc'), truth.victim.wall - truth.victim.ready_after, 'victim in the queue of the loop');
  near((blocked.at[1] - blocked.at[0]) / 1000, truth.victim.wall - truth.victim.ready_after, 'the wait, in one piece');
  assert.ok(words(blocked).includes('GET /hog') && words(blocked).includes(truth.victim.function === 'build_report' ? 'burn' : truth.victim.function), 'the victim blames the hog and its function');
  assert.deepEqual(a.blame().rows.filter(r => r.victim === victim.i).sort((x, y) => y.us - x.us)[0].culprit, hog.i);
  near(a.replay(blocked.change!).of(victim.i).now / 1000, truth.victim.ready_after, 'victim with the hog off the loop', 6);

  // lock and pool: each request waits for those before it. The size is known.
  for (const [route, cause] of [['lock', 'lock'], ['pool', 'pool']] as const) {
    const t = truth[route], mine = of(route);
    assert.equal(mine.length, t.walls.length);
    mine.forEach((r, i) => { near(r.wall, t.walls[i], `${route} ${i}`); near(part(r.i, cause), t.walls[i] - t.walls[0], `${route} ${i} waits`); });
    const wait = finding(`${cause}-wait`, route), seg = a.ledger(wait.exemplar).segs.find(s => s.cause === cause)!, res = a.resources[seg.by.resource];
    assert.deepEqual([res.kind, res.capacity], [cause, t.size ?? 1]);
    if (t.resource) assert.ok(res.name.startsWith(t.resource), res.name);
    assert.equal(roots[seg.by.root].name, `GET /${t.holder}`);
    assert.equal(wait.roots.length, t.walls.filter((w: number) => w > t.walls[0] + 10).length, 'every request that waited is in the finding');
  }

  // shared: the two others wait for the timer of the request that began the work.
  const shared = of('shared'), owner = [...shared].sort((x, y) => x.t0 - y.t0)[0].i;
  for (const r of shared) {
    near(r.wall, truth.shared.wall, 'shared');
    const timer = a.ledger(r.i).segs.filter(s => (s.doing ?? s.cause) === 'timer');
    assert.ok(timer.every(s => s.root === owner && (r.i === owner || s.cause === 'shared')), truth.shared.owner);
    near(timer.reduce((x, s) => x + s.t1 - s.t0, 0) / 1000, truth.shared.wall, 'shared timer', 6);
  }

  // threads: 8 jobs on a pool of 4. The second 4 wait in its queue.
  const queue = finding('threadpool-queue', 'threads');
  assert.equal(a.resources[a.ledger(queue.exemplar).segs.find(s => s.cause === 'threadpool' && s.by.resource >= 0)!.by.resource].capacity, truth.threads.size);
  assert.match(words(queue), /started 8 jobs at one time/);

  // child and chain.
  const [child] = of('child'), [chain] = of('chain');
  near(part(child.i, 'child'), truth.child.wall, 'child process');
  // The child runs for truth.child.wall, and its start costs more on a busy machine. 10% off the call saves a tenth of what was recorded.
  const off = a.replay(finding('slow-wait', 'child').change!).of(child.i);
  assert.ok(off.saves / 1000 >= 0.08 * truth.child.wall && off.saves <= 0.11 * off.was, `child with 10% off the call saves ${off.saves / 1000} ms of ${off.was / 1000}`);
  near(part(chain.i, 'run', 'self'), truth.chain.wall, 'chain runs');

  // Every root is explained, and the unchanged replay gives back the recording.
  for (const [i, r] of roots.entries()) {
    if (r.kind !== 'http') continue;
    // Unknown time is of two kinds. A wait that no record names is a fault of the recorder or the engine. A callback that was
    // ready while its thread ran nothing is the machine: it gave the thread no CPU. The message says which.
    const un = a.ledger(i).segs.filter(s => s.cause === 'unknown'), sum = (l: typeof un) => l.reduce((v, s) => v + s.t1 - s.t0, 0);
    assert.ok(sum(un.filter(s => !s.idle)) <= 0.02 * (r.t1 - r.t0), `${r.name} has ${sum(un.filter(s => !s.idle)) / 1000} ms that no record explains`);
    assert.ok(sum(un) <= 0.02 * (r.t1 - r.t0), `${r.name}: its thread had ready callbacks and ran nothing for ${sum(un.filter(s => s.idle)) / 1000} ms. The machine is busy.`);
    // On a busy Mac the first requests of a burst can come out in another order: up to 3 ms.
    const again = a.replay([]).recording().roots[i];
    assert.ok(Math.abs(again.t1 - again.t0 - (r.t1 - r.t0)) <= 3000, `${r.name}: the unchanged replay gives ${again.t1 - again.t0}, not ${r.t1 - r.t0}`);
  }
}

// The times are those of a machine that does nothing else. A burst of other work (the test files run side by side) can spoil one
// recording, so a failure gets one more recording. Work that goes on spoils both, and the test fails with the reason.
async function patient(cmd: string[], truth: string) {
  const want = JSON.parse(readFileSync(join(repo, truth), 'utf8'));
  // A recording that fails stays on the disk, and the message says where.
  const once = async () => { const { a, out } = await record(cmd); try { check(a, want); } catch (e) { (e as Error).message += ` (recording: ${out})`; throw e; } rmSync(out, { recursive: true }); };
  try { await once(); } catch (e) { console.error(`first recording: ${(e as Error).message}`); await once(); }
}
test('Node patient: the engine names each planted fault', () => patient([process.execPath, join(repo, 'patients/server.mjs')], 'patients/truth.json'));
test('Python patient: the engine names each planted fault', () => patient([python, join(repo, 'patients/server.py')], 'patients/truth-python.json'));
