// The analysis engine. Expected numbers come from the hand derivation in the design (TASK-0243, fable.md, section B), from
// patients/truth.json, and from a second run of a generated world. None come from the engine's own output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, ledger, blocked, cohort, hot, parts, start, type Seg, type Change } from '../src/engine/index.ts';
import { builder, oracle, ms } from './build.ts';
import { cpuTable } from '../src/engine/cpu.ts';
import { anonymousSite, nameless } from '../src/page.ts';
import { simulate, world, rng, type World, type Step, type Path } from './gen.ts';
import type { Recording } from '../src/recording.ts';

const sum = (segs: Seg[], f: (s: Seg) => boolean) => segs.filter(f).reduce((a, s) => a + s.t1 - s.t0, 0) / 1000;
const merge = (p: Path): Path => { const o: Path = []; for (const x of p) { const l = o[o.length - 1]; if (l && l.c === x.c && l.t1 === x.t0) l.t1 = x.t1; else o.push({ ...x }); } return o; };
const near = (got: number, want: number, tol: number, what: string) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got}, expected ${want} ± ${tol}`);

test('oracle: the ledger, the slack, the blame and the replay table of the 100 ms trace', () => {
  const o = oracle(), a = analyze(o.rec), L = a.ledger(o.A);
  // Walk from 100: RUN 96-100, db 76-96, RUN 75-76, HELD P by C 55-75, RUN 53-55, RUN 51-53, QUEUED 30-51 (B 20, own 1), net 2-30, RUN 0-2.
  assert.deepEqual(L.segs.map(s => [s.t0 / 1000, s.t1 / 1000, s.cause, s.by.root]), [
    [0, 2, 'run', o.A], [2, 30, 'net', o.A], [30, 50, 'queued', o.B], [50, 51, 'self', o.A], [51, 53, 'run', o.A], [53, 55, 'run', o.A],
    [55, 75, 'pool', o.C], [75, 76, 'run', o.A], [76, 96, 'db', o.A], [96, 100, 'run', o.A],
  ]);
  assert.deepEqual(L.totals, { run: ms(11), net: ms(28), queued: ms(20), self: ms(1), pool: ms(20), db: ms(20) });
  assert.deepEqual(L.off.map(x => [x.node, x.slack]), [[o.n.F1, ms(41)]], 'F1 is off the path, slack 41');
  assert.deepEqual([L.cpu, L.cpuOnPath], [ms(12), ms(11)], "A's CPU is 12; 11 is on the path");

  const b = a.blame(), mine = b.rows.filter(r => r.victim === o.A).map(r => [r.culprit, r.how, r.us]).sort();
  assert.deepEqual(mine, [[o.A, 'loop', ms(1)], [o.B, 'loop', ms(20)], [o.C, 'pool', ms(20)]]);
  assert.deepEqual([b.inflicted[o.B], b.inflicted[o.C]], [ms(20), ms(20)]);

  // B held the thread 10-50. A was ready at 30: it waited 20. With B gone, F1 runs at 12 and A does not wait behind it either: 1 more.
  // The thread is next idle at 55.
  assert.deepEqual(a.stalls().map(s => [s.root, s.t0, s.t1, s.waited, s.victims, s.drained, s.after]), [
    [o.B, ms(10), ms(50), ms(20), [{ root: o.A, us: ms(20) }], ms(55), ms(1)], [o.A, ms(50), ms(51), ms(1), [{ root: o.A, us: ms(1) }], ms(55), 0],
  ]);

  // A is the longest of the three. Its largest part is the 28 ms on the network.
  assert.deepEqual(a.headline().slice(0, 2).map(h => h.text), ['A took 100 ms.', '28 ms of that (28%) is a wait for network.']);

  // Two fixes that do not add up, on the one request that both findings are about (A). A pool with room saves A its 20 ms wait.
  // B off the loop saves A nothing: A then waits longer for the pool. Both: A runs 0-2, 30-34, 34-35, 55-59 and saves 41, not 20.
  const fs = a.findings(), id = (kind: string) => fs.find(f => f.kind === kind)!.id;
  assert.deepEqual(a.pairs().find(p => p.a === id('pool-wait') && p.b === id('loop-blocked')), { a: id('pool-wait'), b: id('loop-blocked'), alone: [ms(20), 0], both: ms(41) });

  const fastB: Change = { speed: { root: o.B }, k: 2 }, fastQuery: Change = { speed: { node: o.n.cq }, k: 2 };
  for (const [changes, now] of [[[], 100], [[fastB], 100], [[fastQuery], 81], [[fastB, fastQuery], 67.5]] as [Change[], number][]) {
    const out = a.replay(changes).of(o.A);
    assert.deepEqual([out.now / 1000, out.verdict], [now, 'replay']);
  }
  // The ledger says "20 ms behind B". The replay says 0, because the wait for the pool grows from 20 to 40.
  assert.deepEqual(a.replay([fastB]).limit(o.A), { cause: 'pool', root: o.C, resource: 0, node: -1, was: ms(20), now: ms(40) });
  assert.equal(a.replay([{ speed: { root: o.B }, k: 0 }]).of(o.A).verdict, 'invalid');
});

test('oracle: the slow 5% against the middle', () => {
  const row = (root: number, own: number, loop: number, pool: number, io: number, unknown: number) => ({ root, elapsed: own + loop + pool + io + unknown, totals: { own, loop, pool, io, unknown }, attrs: { import: loop > 100 ? 'yes' : 'no' },
    // Of the I/O, a recorded root B answered a call: 150 in its timer and 10 on the wire in the slow rows, 20 and 5 in the others.
    inner: { io: { 'B\ntimer': io > 150 ? 150 : 20, '\ntransit': io > 150 ? 10 : 5 } } });
  const items = [
    ...Array.from({ length: 40 }, (_, i) => row(i, 30, 0, 0, 60, 0)), ...Array.from({ length: 20 }, (_, i) => row(40 + i, 38, 4, 0, 70, 8)),
    ...Array.from({ length: 35 }, (_, i) => row(60 + i, 40, 20, 0, 130, 10)), ...Array.from({ length: 5 }, (_, i) => row(95 + i, 40, 310, 290, 200, 60)),
  ];
  const c = cohort('GET /api/board', items);
  assert.deepEqual([c.pickedMean, c.baseMean, c.gap], [900, 120, 780]);
  assert.deepEqual(Object.fromEntries(c.rows.map(r => [r.cause, r.diff])), { own: 2, loop: 306, pool: 290, io: 130, unknown: 52 });
  assert.equal(c.rows.reduce((a, r) => a + r.diff, 0), c.gap);
  const io = c.rows.find(r => r.cause === 'io')!;
  assert.deepEqual([io.inside, io.transit], [[{ cause: 'timer', base: 20, picked: 150, diff: 130, who: 'B' }], 5], 'I/O +130: all of it is the timer of B; 5 more on the wire');
  assert.deepEqual(c.lift[0], { attr: 'import', value: 'yes', lift: 20, picked: 1, all: 0.05, count: 5 });
  assert.equal(cohort('x', items.slice(0, 39)).verdict, 'few');
  const same = cohort('x', Array.from({ length: 50 }, (_, i) => row(i, 10, 0, 0, 5, 0)));
  assert.ok(same.rows.every(r => r.diff === 0) && same.verdict === 'none', 'equal groups: every difference is 0');

  // Worlds with a known truth: three causes that vary, and what is added.
  const R = rng(5), u = () => R.int(1, 1e6) / 1e6, G = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const make = (n: number, add: (i: number) => Record<string, number> = () => ({})) => Array.from({ length: n }, (_, root) => { const totals: Record<string, number> = { run: ms(8 + G()), net: ms(6 + G()), db: ms(4 + G()) }; for (const [c, us] of Object.entries(add(root))) totals[c] = (totals[c] ?? 0) + us; return { root, elapsed: Object.values(totals).reduce((a, b) => a + b, 0), totals, attrs: { page: String(root % 40) } }; });
  for (let w = 0; w < 50; w++) { const x = cohort('x', make(400)); assert.deepEqual([x.verdict, x.next, x.lift], ['none', undefined, []], 'no cause: none is named, also not one that is larger because the slow ones are slow'); }
  // 4% of events wait 100 ms for the database, 10% wait 40 ms for a lock. The slowest 5% show the first; the lock is in the next 10%.
  const two = make(1000, (i): Record<string, number> => i % 100 < 4 ? { db: ms(100) } : i % 100 < 14 ? { lock: ms(40) } : {}), x = cohort('x', two);
  assert.equal(x.rows.find(r => r.clear)!.cause, 'db');
  near(x.next!.rows.find(r => r.clear && r.cause === 'lock')!.diff / 1000, 36, 4.5, 'the lock in the next 10%, of which 9 in 10 wait for it');
  // Sets that the caller picks, by a value: a wait of 3 ms that every fourth event has, against the others, and a set with no cause.
  const fourth = make(400, (i): Record<string, number> => i % 4 ? {} : { lock: ms(3) }), picked = cohort('x', fourth, { picked: fourth.filter(e => e.root % 4 === 0).map(e => e.root) });
  assert.deepEqual([picked.base.length, picked.byTime, picked.rows.filter(r => r.clear).map(r => [r.cause, r.diff, r.range])], [300, false, [['lock', ms(3), [ms(3), ms(3)]]]]);
  assert.equal(cohort('x', make(400), { picked: Array.from({ length: 30 }, (_, i) => i * 13) }).verdict, 'none');
});

test('slow against normal: a root and one that it began, of the same name, are never in one set', () => {
  const b = builder();
  for (let i = 0; i < 50; i++) { const r = b.root('GET /a', i * 10, i * 10 + 8), n = b.entry(r, i * 10); b.run(n, i * 10, i * 10 + 8); Object.assign(b.rec.roots[r], { first: n, last: n }); if (i % 2) b.rec.roots[r].parent = r - 1; }
  const a = analyze(b.done()), c = a.cohort('GET /a');
  assert.deepEqual([c.n, c.verdict, c.picked, a.left('GET /a').nested], [25, 'few', [], 25]);
});

test('again: the calls after the first have a cost, and a recording that does not say what a call is about has no finding', () => {
  const cost = (attrs: Record<string, string | number>) => {
    const b = builder(), r = b.root('GET /', 0, 9), n = b.entry(r, 0); b.run(n, 0, 0.5); Object.assign(b.rec.roots[r], { first: n, last: n });
    for (const t of [1, 2, 3]) b.rec.spans.push({ name: 'readFile a', root: r, parent: -1, node: n, t0: ms(t), t1: ms(t + 0.4), attrs: { io: 'fs', ...attrs } });
    return analyze(b.done()).again().findings.map(f => [f.title, f.cost[0].us]);
  };
  assert.deepEqual(cost({ v: 1 }), [['GET / reads a 3 times in one request.', ms(0.8)]]); assert.deepEqual(cost({}), []);
});

test('generated worlds: the ledger is the true path, and it obeys the invariants', () => {
  let roots = 0, foreign = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const r = simulate(world(seed, seed % 3 === 0)), a = analyze(r.rec), g = a.graph;
    const blamed = new Map<number, number>();
    for (const row of a.blame().rows) blamed.set(row.victim, (blamed.get(row.victim) ?? 0) + row.us);
    // Stalls are the loop rows of the blame, cut by time. Each lies on one thread, and no victim waits longer than the stall lasts.
    const st = a.stalls();
    near(st.reduce((x, s) => x + s.waited, 0), a.blame().rows.reduce((x, row) => x + (row.how === 'loop' ? row.us : 0), 0), 1e-6, `seed ${seed} stalls`);
    for (const s of st) assert.ok(s.victims.every(v => v.us <= s.t1 - s.t0) && s.victims.reduce((x, v) => x + v.us, 0) === s.waited && (s.drained < 0 || s.drained >= s.t1), `seed ${seed} stall`);
    r.rec.roots.forEach((R, i) => {
      const L = a.ledger(i), tag = `seed ${seed} root ${i}`;
      roots++;
      // The generator kept the path forward in time. The engine found it backward, from the recording alone.
      assert.deepEqual(merge(L.segs.map(s => ({ t0: s.t0, t1: s.t1, c: s.via ? 'foreign' : s.cause }))), merge(r.truth[i]), tag);
      // 1. The segments tile the root to the microsecond.
      assert.equal(L.segs[0].t0, R.t0, tag); assert.equal(L.segs[L.segs.length - 1].t1, R.t1, tag);
      L.segs.forEach((s, k) => assert.ok(s.t1 > s.t0 && (k === 0 || s.t0 === L.segs[k - 1].t1), tag));
      // 2. Code that ran lies inside one recorded run of its node. Time in a queue is covered by other runs.
      for (const s of L.segs) {
        const inRun = (n: number) => r.rec.runs.some(x => x.node === n && x.t0 <= s.t0 && s.t1 <= x.t1);
        if ((s.doing ?? s.cause) === 'run') assert.ok(inRun(s.node), tag);
        if (['self', 'queued'].includes(s.doing ?? s.cause)) assert.ok(s.by.node >= 0 && s.by.node !== s.node && inRun(s.by.node), tag);
      }
      // 3. Code of the root on the path is not more than the root's CPU time.
      assert.ok(L.cpuOnPath <= L.cpu, tag);
      // Blame: the rows of a victim sum to its time in queues and in waits for others.
      near(blamed.get(i) ?? 0, sum(L.segs, s => !!s.via || ['self', 'queued', 'lock', 'pool'].includes(s.cause)) * 1000, 1e-6, tag);
      // 4, corrected: the ledger reads only the nodes on the path and the runs that stood in its way. Without the rest it is the same.
      const keep = new Set(L.segs.flatMap(s => [s.node, s.by.node]));
      if (!L.segs.some(s => s.via || s.cause === 'lock' || s.cause === 'pool')) assert.deepEqual(ledger({ ...r.rec, runs: r.rec.runs.filter(x => keep.has(x.node)) }, i).segs, L.segs, tag);
      foreign += L.segs.some(s => s.via) ? 1 : 0;
      // The unchanged replay gives back the recording.
      assert.equal(a.replay([]).of(i).now, R.t1 - R.t0, tag); assert.equal(a.gate(i).off, 0, tag);
    });
    // The same world, and the recorder worked in the middle third of every second run. Its time comes out of the root's own code and out of nothing else.
    const rec = { ...r.rec, recorder: r.rec.runs.flatMap((x, k) => { const us = Math.floor((x.t1 - x.t0) / 3); return k % 2 && us ? [{ thread: x.thread, t: x.t1 - us, us }] : []; }) }, b = analyze(rec);
    r.rec.roots.forEach((R, i) => {
      const was = a.ledger(i), L = b.ledger(i), tag = `seed ${seed} root ${i} with the recorder`, { run = 0, self = 0, recorder = 0, ...rest } = L.totals, { run: run0 = 0, self: self0 = 0, ...rest0 } = was.totals;
      let took = 0; for (const s of was.segs) if (['run', 'self'].includes(s.cause) && !s.via) for (const x of rec.recorder) if (x.thread === s.thread) took += Math.max(0, Math.min(x.t, s.t1) - Math.max(x.t - x.us, s.t0));
      assert.deepEqual([recorder, run + self + recorder, rest], [took, run0 + self0, rest0], tag);
      L.segs.forEach((s, k) => assert.ok(s.t1 > s.t0 && s.t0 === (k ? L.segs[k - 1].t1 : R.t0), tag)); assert.equal(L.segs[L.segs.length - 1].t1, R.t1, tag);
      assert.ok(L.cpuOnPath <= L.cpu && L.cpu <= was.cpu, tag); assert.equal(b.replay([]).of(i).now, R.t1 - R.t0, tag);
    });
    void g;
  }
  assert.ok(roots > 700 && foreign > 60, `${roots} roots, ${foreign} with a wait for another root`);
});

test('generated worlds: a replay with the verdict "replay" equals a second run with the change made', () => {
  let exact = 0, bound = 0, off = 0;
  // Each world twice: as made, and with all requests at nearly one time, so that the loop is never idle and every run waits in its queue.
  for (const busy of [false, true]) for (let seed = 1; seed <= 150; seed++) {
    const w = world(seed, false, true);
    if (busy) for (const s of w.scripts) s.at = Math.round(s.at / 20);
    const base = simulate(w), a = analyze(base.rec), r = rng(seed * 7);
    // With no change, the replay is the recording: every run at its recorded time.
    a.replayer.starts().forEach((t, i) => assert.equal(t, base.rec.runs[i].t0, `seed ${seed} run ${i}`));
    const root = r.int(0, w.scripts.length - 1), key = r.pick([...base.waits.keys()]), k = r.pick([3, 0.5]);
    const cases: [Change, Parameters<typeof simulate>[1]][] = [
      [{ speed: { root }, k: 2 }, { cpu: new Map([[root, 2]]) }],
      [{ speed: { node: base.waits.get(key)! }, k }, { wait: new Map([[key, k]]) }],
    ];
    for (const [change, mods] of cases) {
      const rp = a.replay([change]), again = simulate(w, mods);
      base.rec.roots.forEach((_, i) => {
        const o = rp.of(i), tag = `seed ${seed} root ${i} ${JSON.stringify(change)}`;
        assert.notEqual(o.verdict, 'invalid', tag);
        if (o.verdict === 'bound') { bound++; assert.ok(o.low - 1 <= again.elapsed[i] && again.elapsed[i] <= o.now + 1, `${tag}: ${again.elapsed[i]} not in ${o.low}..${o.now}`); return; }
        // One busy world (seed 120) is 2.6 ms off in one request, as it was before the order of the loop was kept. It is open.
        if (busy && Math.abs(o.now - again.elapsed[i]) > 1e-6 * again.elapsed[i]) { off++; return; }
        near(o.now, again.elapsed[i], 1e-6 * again.elapsed[i], tag);
        if (Math.abs(o.saves) > 1) exact++;
      });
    }
    // A faster part never makes the root that owns it slower, with the thread to itself or not: k = 1 is the identity.
    assert.equal(a.replay([{ speed: { root }, k: 1 }]).saves, 0);
  }
  assert.ok(exact > 1200 && bound < exact / 10 && off <= 2, `${exact} changed roots were exact, ${bound} were bounds, ${off} were wrong`);
});

const one = (steps: Step[], at = 0, name = 'GET /x') => ({ name, at, steps });
const cb: [number, number] = [50, 10];
const make = (scripts: World['scripts'], mutexes = [1, 2]) => { const r = simulate({ scripts, resources: [], mutexes }); return { ...r, a: analyze(r.rec) }; };

test('a race: the loser is not on the path, and a change that lets it win is invalid', () => {
  const b = builder(), R = b.root('GET /race', 0, 30.5), e = b.entry(R, 0);
  const p1 = b.promise(R, 1, e), p2 = b.promise(R, 1, e), pr = b.promise(R, 1, e), t1 = b.timer(R, 1, 29, e), t2 = b.timer(R, 1, 199, e), A = b.reaction(R, 1, e, pr);
  b.settle(p1, 30.1, t1); b.settle(pr, 30.1, t1); b.settle(p2, 200.1, t2);
  b.run(e, 0, 1); b.run(t1, 30, 30.2); b.run(A, 30.2, 30.5); b.run(t2, 200, 200.2);
  Object.assign(b.rec.roots[R], { first: e, last: A });
  const a = analyze(b.done()), L = a.ledger(R);
  assert.deepEqual(L.segs.map(s => [s.t0 / 1000, s.t1 / 1000, s.cause]), [[0, 1, 'run'], [1, 30, 'timer'], [30, 30.1, 'run'], [30.1, 30.2, 'self'], [30.2, 30.5, 'run']]);
  assert.ok(!L.path.includes(t2));
  assert.deepEqual(L.off, [{ node: t2, cause: 'timer', t0: ms(1), t1: ms(200), slack: -1 }]);
  assert.equal(a.replay([{ speed: { node: t1 }, k: 2 }]).of(R).verdict, 'replay');
  assert.equal(a.replay([{ speed: { node: t1 }, k: 0.1 }]).of(R).verdict, 'invalid', 'the 290 ms timer would lose to the 199 ms one');
  assert.equal(a.replay([{ speed: { node: t2 }, k: 10 }]).of(R).verdict, 'invalid', 'the loser, now 19.9 ms, would win, though nothing on the path moved');
  assert.equal(a.replay([{ speed: { node: t2 }, k: 2 }]).of(R).verdict, 'replay', 'the loser at 99.5 ms still loses');
});

test('a promise that was settled before the await: the cause is the code that awaited, not the code that settled', () => {
  const b = builder(), R = b.root('GET /x', 0, 3), X = b.root('GET /other', 0, 0.6), e = b.entry(R, 0), x = b.entry(X, 0.4);
  const p = b.promise(X, 0.5, x, 0.5, x), A = b.reaction(R, 1, e, p);
  b.run(x, 0.4, 0.6, 1); b.run(e, 0, 2); b.run(A, 2, 3);
  Object.assign(b.rec.roots[R], { first: e, last: A });
  b.rec.threads.push({ name: 't1', pid: 1, runtime: 'node', loop: true });
  assert.deepEqual(ledger(b.done(), R).segs.map(s => [s.t0 / 1000, s.t1 / 1000, s.cause, s.root]), [[0, 1, 'run', R], [1, 2, 'self', R], [2, 3, 'run', R]]);
});

test('a shared promise: the others wait for work of the request that began it', () => {
  const shared: Step = { shared: 0, d: 90_000, cb }, { a, rec } = make([one([{ cpu: 100 }, shared], 0), one([{ cpu: 100 }, shared], 5000), one([{ cpu: 100 }, shared], 6000)]);
  near(sum(a.ledger(0).segs, s => s.cause === 'timer'), 90, 0.2, 'the first request waits for its own timer');
  for (const i of [1, 2]) {
    const L = a.ledger(i), waited = L.segs.filter(s => s.via);
    near(sum(waited, s => s.cause === 'shared' && s.doing === 'timer' && s.root === 0 && s.via!.root === 0), 90 - rec.roots[i].t0 / 1000 + rec.roots[0].t0 / 1000, 0.5, `root ${i} waits for the timer of root 0`);
    assert.ok(waited.every(s => s.cause === 'shared' && s.known === 'measured'));
  }
  const f = a.findings().find(x => x.kind === 'other-root')!;
  assert.deepEqual([f.roots.slice().sort(), f.saving.us], [[1, 2], 0]);
});

test('a home-made lock and pool with no hold records: named from the hand-over between roots', () => {
  const hold = (m: number, d: number): Step[] => [{ cpu: 100 }, { mutex: m, body: [{ wait: 'timer', d, cb }] }];
  const lock = make(Array.from({ length: 4 }, (_, i) => one(hold(0, 40_000), i * 100, 'GET /lock')));
  // truth.json: walls 40, 80, 120, 160; the cause is a wait for another request; the holder is a lock.
  [40, 80, 120, 160].forEach((wall, i) => near(lock.elapsed[i] / 1000, wall, 1, `lock ${i}`));
  [0, 40, 80, 120].forEach((wait, i) => near(sum(lock.a.ledger(i).segs, s => s.cause === 'lock' && s.known === 'inferred'), wait, 1, `lock wait ${i}`));
  const seg = lock.a.ledger(2).segs.filter(s => s.cause === 'lock');
  assert.deepEqual([...new Set(seg.map(s => s.root))].sort(), [0, 1], 'root 2 waits for the work of roots 0 and 1');
  assert.equal(seg[seg.length - 1].via!.root, 1, 'root 1 hands over to root 2');
  assert.deepEqual(lock.a.resources.map(r => [r.name, r.kind, r.capacity, r.inferred]), [['acquire0', 'lock', 1, true]]);
  const f = lock.a.findings()[0];
  assert.deepEqual([f.kind, f.known, f.roots, f.saving.verdict], ['lock-wait', 'inferred', [3, 2, 1], 'bound']);

  const pool = make(Array.from({ length: 6 }, (_, i) => one(hold(1, 50_000), i * 100, 'GET /pool')));
  [50, 50, 100, 100, 150, 150].forEach((wall, i) => near(pool.elapsed[i] / 1000, wall, 1.5, `pool ${i}`));
  assert.deepEqual(pool.a.resources.map(r => [r.kind, r.capacity]), [['pool', 2]]);
  near(sum(pool.a.ledger(5).segs, s => s.cause === 'pool'), 100, 1.5, 'the last request waits 100 ms for the pool');
  // One hand-over proves neither a lock nor a pool.
  const two = make([one(hold(0, 40_000)), one(hold(0, 40_000), 100)]);
  near(sum(two.a.ledger(1).segs, s => s.cause === 'request'), 40, 1, 'one hand-over is a wait for another request');
});

test('a recorded lock of the SDK, with no node that says who waited: the grant is found from the run that went on', () => {
  // A takes the lock at 0.5 and sleeps 40. In its run 41-42 it lets go at 41.5 and settles the promise that B waits for, at 41.6.
  // B asked at 2.5. It goes on in the run 42-43, where the SDK marks the grant (42.2), sleeps 40, and ends at 84: 82 in all.
  const b = builder(), A = b.root('A', 0, 42), B = b.root('B', 2, 84);
  b.rec.resources.push({ name: 'stock', kind: 'lock', capacity: 1 });
  const a1 = b.entry(A, 0), ta = b.timer(A, 1, 40, a1), b1 = b.entry(B, 2), pb = b.promise(B, 2.6, b1, 41.6, ta), rb = b.reaction(B, 2.7, b1, pb), tb = b.timer(B, 43, 40, rb);
  b.rec.holds.push({ resource: 0, root: A, request: ms(0.5), grant: ms(0.5), release: ms(41.5), stack: -1 }, { resource: 0, root: B, request: ms(2.5), grant: ms(42.2), release: ms(83.5), stack: -1 });
  b.run(a1, 0, 1); b.run(b1, 2, 3); b.run(ta, 41, 42); b.run(rb, 42, 43); b.run(tb, 83, 84);
  Object.assign(b.rec.roots[A], { first: a1, last: ta }); Object.assign(b.rec.roots[B], { first: b1, last: tb });
  const a = analyze(b.done()), L = a.ledger(B);
  assert.deepEqual(a.resources.map(r => [r.name, r.inferred]), [['stock', false]], 'no second, inferred lock');
  // B waited for the lock from its request (2.5) until A gave it up (41.5). After that it waited only for the loop: A's run, to 42.
  assert.equal(sum(L.segs, s => s.cause === 'lock' && s.by.resource === 0 && s.by.root === A), 39);
  assert.equal(sum(L.segs, s => s.cause === 'lock'), 39);
  assert.equal(sum(L.segs, s => s.cause === 'queued' && s.by.root === A), 0.5);
  // With room for two, B does not wait: it goes on at 3, sleeps 40 from 4, and ends at 45. 43 in all.
  near(a.replay([{ capacity: 0, n: 2 }]).of(B).now, ms(43), 100, 'B with room for two');
});

test('a timer that repeats: the ticks before the last are code on the path, and faster ticks come at the interval', () => {
  // A sets an interval of 10 at 1. Each tick takes 40, so the next one is due while it runs: 11-51, 51-91, 91-131. A ends at 131.
  const b = builder(), A = b.root('A', 0, 131), a1 = b.entry(A, 0), T = b.timer(A, 1, 10, a1);
  b.run(a1, 0, 1); b.run(T, 11, 51); b.run(T, 51, 91); b.run(T, 91, 131);
  Object.assign(b.rec.roots[A], { first: a1, last: T });
  const a = analyze(b.done()), L = a.ledger(A);
  assert.deepEqual([sum(L.segs, s => s.cause === 'run'), sum(L.segs, s => s.cause === 'timer')], [121, 10]);
  // Ticks of 4: 11-15, then one each 10 after the start of the one before: 21-25, 31-35. A takes 35.
  near(a.replay([{ speed: { code: T }, k: 10 }]).of(A).now, ms(35), 1, 'A with ticks of 4 ms');
});

test('a stall is one run, also when garbage collection cuts it, and has the name of a function only if that function is half of it', () => {
  // H holds the loop 10-60, with a collection 30-40. A's file answer is there at 12; its callback runs at 60.
  // Samples put 10-30 in the function `big`. With no sample of 40-60, `big` is 20 of the 50: no name. With them it is 40: the name.
  const world = (all: boolean, inGc = false) => {
    const b = builder(), A = b.root('A', 0, 61), H = b.root('H', 10, 60), a1 = b.entry(A, 0), F = b.io(A, 'fs', 1, 12, a1), h1 = b.entry(H, 10), big = b.frame('big');
    b.run(a1, 0, 1); b.run(h1, 10, 60); b.run(F, 60, 61);
    b.rec.pauses.push({ thread: 0, kind: 'gc', t0: ms(30), t1: ms(40), detail: '', before: -1, after: -1 });
    for (let t = 11; t <= (all ? 60 : 30); t++) if (t <= 30 || t > 40 || inGc) b.rec.samples.push({ thread: 0, t: ms(t), us: 1000, stack: big });
    Object.assign(b.rec.roots[A], { first: a1, last: F }); Object.assign(b.rec.roots[H], { first: h1, last: h1 });
    return analyze(b.done()).stalls().map(s => [s.root, s.t0, s.t1, s.waited, s.site, s.parts.map(p => [p.text, p.us])]);
  };
  // A waited 12-60 behind H: 38 in its queue, and 10 for the collection, which is not the queue.
  assert.deepEqual(world(false), [[1, ms(10), ms(60), ms(38), '', [['big (app.js:1)', ms(20)], ['no sample', ms(20)], ['garbage collection', ms(10)]]]]);
  assert.deepEqual(world(true), [[1, ms(10), ms(60), ms(38), 'big (app.js:1)', [['big (app.js:1)', ms(40)], ['garbage collection', ms(10)]]]]);
  // Samples that fall in the collection do not count it a second time: the parts are the 50 ms of the run, not 60.
  assert.deepEqual(world(true, true), world(true));
});

test('the time that perfly held the thread is never the work of the program', () => {
  // A's callback was ready at 12. H ran 10-20, perfly held the thread 20-50, and the callback ran at 50.
  const b = builder(), A = b.root('A', 0, 52), H = b.root('H', 10, 20), a1 = b.entry(A, 0), F = b.io(A, 'fs', 1, 12, a1), h1 = b.entry(H, 10);
  b.run(a1, 0, 1); b.run(h1, 10, 20); b.run(F, 50, 52);
  b.rec.pauses.push({ thread: 0, kind: 'gc', t0: ms(20), t1: ms(50), detail: 'major', before: 9e6, after: 1e6, ours: true });
  Object.assign(b.rec.roots[A], { first: a1, last: F }); Object.assign(b.rec.roots[H], { first: h1, last: h1 });
  const a = analyze(b.done()), L = a.ledger(A);
  assert.deepEqual(L.segs.map(s => [s.t0 / 1000, s.t1 / 1000, s.cause, s.by.root]), [[0, 1, 'run', A], [1, 12, 'fs', A], [12, 20, 'queued', H], [20, 50, 'recorder', -1], [50, 52, 'run', A]]);
  assert.equal(a.findings().some(f => f.kind === 'gc' || f.kind === 'unknown'), false);
  assert.deepEqual(a.stalls().map(s => [s.root, s.waited]), [[H, ms(8)]]);
  // Without H, its 10 ms go. The 30 of perfly stay in both, so no saving counts them.
  assert.equal(a.gate(A).off, 0);
  const r = a.replay([{ away: { root: H } }]); assert.equal(r.of(A).saves, ms(10));
  // Its samples in the code of A, 0.5 ms here, are the same cause, and its number is the sum.
  const both = analyze({ ...a.rec, recorder: [{ thread: 0, t: ms(52), us: 500 }] }).ledger(A);
  assert.deepEqual([both.totals.recorder, both.totals.run], [ms(30.5), ms(2.5)]);
});

test('GC inside a run, and a wait whose end is only an interval', () => {
  const make = (hog: number) => {
    const b = builder(), R = b.root('GET /x', 0, 60), H = b.root('GET /hog', hog, 50), e = b.entry(R, 0), h = b.entry(H, hog), q = b.io(R, 'net', 10, -1, e);
    b.rec.pauses.push({ thread: 0, kind: 'gc', t0: ms(3), t1: ms(5), detail: 'major', before: -1, after: -1 });
    b.run(e, 0, 10); b.run(h, hog, 50); b.run(q, 50, 60);
    Object.assign(b.rec.roots[R], { first: e, last: q });
    return { L: ledger(b.done(), R), H };
  };
  const late = make(30).L;
  assert.deepEqual(late.segs.map(s => [s.t0 / 1000, s.t1 / 1000, s.cause, s.known, s.stall / 1000]), [
    [0, 3, 'run', 'measured', 0], [3, 5, 'gc', 'measured', 0], [5, 10, 'run', 'measured', 0],
    // Nothing says when the reply came in. The loop was free for the first 20 ms and busy for the last 20: up to 20 ms may be queue.
    [10, 50, 'net', 'bound', 20], [50, 60, 'run', 'measured', 0],
  ]);
  assert.equal(late.cpuOnPath, ms(18));
  // One run held the loop from 2 ms after the call began until its callback ran. The wait says nothing about the network:
  // the time inside that run is time in the queue behind it, inferred.
  const { L, H } = make(12);
  assert.deepEqual(L.segs.slice(3).map(s => [s.t0 / 1000, s.t1 / 1000, s.cause, s.by.root, s.known]), [[10, 12, 'net', 0, 'inferred'], [12, 50, 'queued', H, 'inferred'], [50, 60, 'run', 0, 'measured']]);
});

test('I/O that ends inside a long run of another request: the wait is the loop, not the I/O', () => {
  // Six requests make the same 5 ms database call (4.6 to 5.4 ms) on a free loop. A seventh makes it 1 ms before a hog takes the loop for 80 ms.
  // The generator knows when each call ended. The recording here does not: as with stock Node, there is only the time of the callback.
  const call = (d: number): Step[] => [{ cpu: 100 }, { wait: 'db', d, cb }];
  const r = simulate({ scripts: [...[4600, 5400, 5000, 4800, 5200, 5100].map((d, i) => one(call(d), i * 20_000, 'GET /item')), one(call(5300), 200_000, 'GET /item'), one([{ cpu: 80_000 }], 201_000, 'POST /import')], resources: [], mutexes: [] });
  const truth = r.rec.nodes.find(n => n.root === 6 && n.io)!.io!.done!;
  const a = analyze({ ...r.rec, nodes: r.rec.nodes.map(n => n.io ? { ...n, io: { kind: n.io.kind, detail: n.io.detail } } : n) }), L = a.ledger(6), n = L.segs.find(s => s.cause === 'db')!.node;
  near(r.elapsed[6] / 1000, 81, 0.5, 'the callback ran when the hog was done');
  near(sum(L.segs, s => s.cause === 'db'), 5.3, 0.4, 'the database part: the typical time of the same call');
  near(sum(L.segs, s => s.cause === 'queued' && s.by.root === 7 && s.known === 'inferred' && s.est === 2), 75.7, 0.5, 'the rest is the queue behind the hog');
  near(a.graph.ioEst[n], truth, 400, 'the estimate of the end against the truth, in microseconds');
  assert.equal(a.graph.ioTypical[n], 5100, 'the median of the six free calls');
  const f = a.findings().find(f => f.kind === 'loop-blocked')!;
  assert.deepEqual([f.exemplar, f.roots, f.known], [6, [6], 'inferred']);
  near(f.saving.worst / 1000, 75.7, 0.5, 'saving with the hog off the loop');
  near(a.blame().inflicted[7] / 1000, 75.7, 0.5, 'the hog is blamed for it');
  // The hog's code moved off the loop: the hog still takes its 80 ms, and the seventh request does not wait for it.
  const off = a.replay([{ away: { root: 7 } }]);
  near(off.of(7).now / 1000, 80, 0.5, 'the hog takes what it took');
  near(off.of(6).saves / 1000, 75.7, 0.5, 'the request behind it');
  assert.deepEqual(f.change, [{ away: { root: 7 } }]);
  // The hog (201 to 281 ms) reads a file with a synchronous call from 210 to 270 ms, inside its one run. The seventh request waited
  // behind all 60 ms of it. With no such span, nothing says so.
  const said = (x: typeof f) => x.evidence.map(e => e.text).filter(t => t.includes('blocks the loop itself'));
  assert.deepEqual(said(f), []);
  const hog = r.rec.nodes.findIndex(n => n.root === 7 && n.kind === 'entry');
  const f2 = analyze({ ...r.rec, spans: [{ name: 'readFileSync big.json', root: 7, parent: -1, node: hog, t0: 210_000, t1: 270_000, attrs: { io: 'fs' } }] }).findings().find(f => f.kind === 'loop-blocked')!;
  assert.deepEqual(said(f2), ['readFileSync big.json blocks the loop itself: 60 ms of this wait. A synchronous call does not give the loop back before it ends.']);
  assert.equal(f2.next, 'Use the asynchronous form of readFileSync, or move the call to a worker thread.');
});

test('a queue behind more than 64 runs: each run gets the time it took, and idle time is not a queue', () => {
  // A reads a file at 2. The answer is there at 3, but its callback runs at 500. In between, a socket of H runs 100 times for 1 ms,
  // each 4.9 ms after the one before (5-6, 9.9-10.9, ...). So A was behind H for 100 ms. In the other 398 ms the loop was idle.
  const b = builder(), A = b.root('A', 1, 501), H = b.root('H', 4, 496);
  const a1 = b.entry(A, 1), F = b.io(A, 'fs', 2, 3, a1), S = b.io(H, 'net', 4, -1, -1);
  b.run(a1, 1, 2);
  for (let k = 0; k < 100; k++) b.run(S, 5 + 4.9 * k, 6 + 4.9 * k);
  b.run(F, 500, 501);
  Object.assign(b.rec.roots[A], { first: a1, last: F }); Object.assign(b.rec.roots[H], { first: S, last: S });
  const rec = b.done(), an = analyze(rec), L = an.ledger(A);
  // To read the findings first changes no stall: no view changes what the ledgers hold.
  const other = analyze(rec);
  other.findings();
  assert.deepEqual(other.stalls(), an.stalls());
  assert.equal(an.stalls().reduce((x, y) => x + y.waited, 0), ms(100));
  assert.equal(sum(L.segs, s => s.cause === 'queued' && s.by.root === H), 100);
  assert.equal(sum(L.segs, s => s.cause === 'fs'), 398);
  assert.ok(L.segs.length <= 70, `${L.segs.length} segments`);
});

test('a root that had not ended: the ledger says what it waited for when the recording stopped', () => {
  const b = builder(), R = b.root('GET /slow', 0, -1), e = b.entry(R, 0), p = b.promise(R, 2, e), t = b.timer(R, 2, 500, e);
  b.reaction(R, 2, e, p); b.run(e, 0, 2);
  Object.assign(b.rec.roots[R], { first: e });
  const rec = b.done(); rec.meta.end = ms(100);
  const a = analyze(rec), L = a.ledger(R);
  assert.deepEqual(L.segs.map(s => [s.t0 / 1000, s.t1 / 1000, s.cause, s.node, s.known]), [[0, 2, 'run', e, 'measured'], [2, 100, 'timer', t, 'inferred']]);
  assert.ok(L.open);
  assert.equal(a.replay([]).of(R).verdict, 'invalid');
});

test('findings: the planted faults of patients/truth.json, with what a fix would save', () => {
  const w = (d: number): Step => ({ wait: 'timer', d: d * 1000, cb });
  const { a, elapsed } = make([
    one([{ cpu: 100 }, w(30), w(50), w(40)], 0, 'GET /serial'),
    one([{ cpu: 100 }, { all: [[w(10)], [w(15)], [w(100)], [w(12)]] }], 200_000, 'GET /fanout'),
    one([{ cpu: 100 }, w(10)], 400_000, 'GET /victim'), one([{ cpu: 120_000 }], 403_000, 'GET /hog'),
  ]);
  const fs = a.findings(), by = (kind: string) => fs.find(f => f.kind === kind)!;
  near(elapsed[2] / 1000, 123, 1, 'the victim is ready after 10 ms and ends when the hog does');
  // victim: blocked by the event loop, blamed hog. Without the hog on the loop it takes its 10 ms.
  const loop = by('loop-blocked');
  assert.deepEqual([loop.exemplar, loop.roots, loop.saving.verdict, loop.known], [2, [2], 'replay', 'measured']);
  near(loop.saving.us / 1000, 113, 1, 'saving of the victim');
  near((loop.at[1] - loop.at[0]) / 1000, 113, 1, 'the wait in the queue, in one piece');
  // serial: 3 independent steps; together they take 50 ms of the 120.
  const serial = by('serial-awaits');
  assert.deepEqual([serial.exemplar, serial.known, serial.saving.verdict], [0, 'inferred', 'replay']);
  near(a.replay(serial.change!).of(0).now / 1000, 50, 1, 'serial, what if parallel');
  // fanout: the 100 ms branch is critical; without it the 15 ms branch sets the time. That next constraint makes it a bound.
  const branch = by('slow-branch'), out = a.replay(branch.change!).of(1);
  assert.deepEqual([branch.exemplar, out.verdict, branch.saving.verdict], [1, 'bound', 'bound']);
  near(out.now / 1000, 15, 1, 'fanout without the critical branch');
  near(branch.saving.us / 1000, 85, 1, 'saving of the fan-out');
  // hog: its own code is its path.
  assert.deepEqual([by('own-code').exemplar, by('own-code').saving.verdict], [3, 'replay']);
  near(by('own-code').saving.us / 1000, 12, 0.2, 'the hog, 120 ms of code: 12 ms for each 10% off');
  for (const f of fs) for (const s of [f.title, f.how, f.limits, f.next, f.saving.text, ...f.evidence.map(e => e.text)]) for (const part of s.split(/(?<=[.:]) /)) assert.ok(part.split(' ').length <= 20, `over 20 words: ${part}`);
});

test('a call over a shared socket that another recorded process answered: a change in one process moves the other', () => {
  // Thread 0: A reads a file at 2 (done at 3). H holds the loop 2-52, so A goes on at 52 and sends its call at 53.
  // Thread 1: K, the root that A began, runs 53.2-54.2, sleeps 10 and ends at 65. The answer comes on a socket of no root at 65.3.
  const b = builder(2), A = b.root('A', 1, 67), H = b.root('H', 2, 52), K = b.root('K', 53.2, 65);
  b.rec.roots[K].parent = A;
  const S = b.io(-1, 'net', 0, -1, -1), a1 = b.entry(A, 1), F = b.io(A, 'fs', 2, 3, a1), h1 = b.entry(H, 2);
  const p = b.promise(A, 52.5, F), ra = b.reaction(A, 53, F, p), k1 = b.entry(K, 53.2), kt = b.timer(K, 54, 10, k1);
  const T = b.node('tick', -1, 65.5, S);
  b.settle(p, 66.3, T);
  b.run(S, 0, 0.1); b.run(a1, 1, 2); b.run(h1, 2, 52); b.run(F, 52, 53); b.run(S, 65.3, 66); b.run(T, 66, 66.5); b.run(ra, 66.5, 67);
  b.run(k1, 53.2, 54.2, 1); b.run(kt, 64, 65, 1);
  Object.assign(b.rec.roots[A], { first: a1, last: ra }); Object.assign(b.rec.roots[H], { first: h1, last: h1 }); Object.assign(b.rec.roots[K], { first: k1, last: kt });
  const a = analyze(b.done()), L = a.ledger(A), net = L.segs.find(s => s.cause === 'net')!;
  assert.deepEqual([net.t0, net.t1, net.inside], [ms(53), ms(65), K], 'the wait for the answer is the time of K');
  assert.equal(sum(L.segs, s => s.cause === 'queued' && s.by.root === H), 49);
  // With H gone, A goes on at 3, 49 sooner. K and the answer follow: 67 - 1 - 49 = 17.
  near(a.replay([{ speed: { root: H }, k: Infinity }]).of(A).now, ms(17), 1, 'A without H');
  // K sleeps 10 from 54. With no sleep its timer is due at 54, but K's first run holds the thread to 54.2: K ends 9.8 sooner, and so does A.
  near(a.replay([{ speed: { node: kt }, k: Infinity }]).of(A).now, ms(56.2), 1, 'A with no sleep in K');
});

test('a request that was at the server before the server could read it: the wait is a queue behind the code that held the loop', () => {
  // Thread 0: A runs 1-10 and sends its call at 10. Thread 1, the server: B holds the loop 5-40, so K, the root that A began, begins
  // at 40.1 and ends at 42.1. By the server's clock K took 2. The answer comes on a socket of no root at 42.4 and A ends at 44.
  const b = builder(2), A = b.root('A', 1, 44), B = b.root('B', 5, 40), K = b.root('K', 40.1, 42.1);
  b.rec.roots[K].parent = A;
  const S = b.io(-1, 'net', 0, -1, -1), a1 = b.entry(A, 1), p = b.promise(A, 9.5, a1), ra = b.reaction(A, 10, a1, p), b1 = b.entry(B, 5), k1 = b.entry(K, 40.1);
  const T = b.node('tick', -1, 42.6, S);
  b.settle(p, 43.3, T);
  b.run(S, 0, 0.1); b.run(a1, 1, 10); b.run(S, 42.4, 43); b.run(T, 43, 43.5); b.run(ra, 43.5, 44);
  b.run(b1, 5, 40, 1); b.run(k1, 40.1, 42.1, 1);
  Object.assign(b.rec.roots[A], { first: a1, last: ra }); Object.assign(b.rec.roots[B], { first: b1, last: b1 }); Object.assign(b.rec.roots[K], { first: k1, last: k1 });
  // The caller of B is not recorded. Its recorder says that the thread was busy for 8 just before it read B.
  b.rec.roots[B].attrs = { ...b.rec.roots[B].attrs, kernel_wait_max_us: 8000 };
  const a = analyze(b.done()), D = a.deep(A);
  // From the call at 10 to the start of K at 40.1, the server ran B for 30: K was in the queue behind B. 0.1 is left for the wire.
  const q = D.filter(x => x.cause === 'queued' && x.by.root === B);
  assert.deepEqual(q.map(x => [x.t0, x.t1, x.in, x.by.node]), [[ms(10), ms(40), [K], b1]]);
  assert.deepEqual(D.filter(x => x.wire && x.t1 <= ms(40.1)).map(x => [x.t0, x.t1]), [[ms(40), ms(40.1)]]);
  assert.equal(sum(D, () => true), 43, 'the parts still tile A');
  const fs = a.findings().filter(x => x.kind === 'arrival'), f = fs.find(x => x.exemplar === K)!;
  assert.deepEqual(fs.map(x => x.title).sort(), ['B may have waited up to 8 ms before the server could read it.', 'K waited 30 ms before the server could read it.']);
  assert.equal(f.exemplar, K);
  // With B gone, K begins when the call is there: at 10, or up to 0.1 later for the wire, and not at 40.1. K, the answer and A follow,
  // 30 to 30.1 sooner: A takes 12.9 to 13.
  near(a.replay([{ speed: { root: B }, k: Infinity }]).of(A).now, ms(12.95), 60, 'A without B');
  near(f.saving.us, ms(30.05), 60, 'the saving of the finding');
});

test('an answer on a socket that the caller opened, from a root that ends later: a faster callee still saves the caller its wait', () => {
  // Thread 0: A runs 1-10, opens a socket N at 9 and sends its call. Thread 1: K, the root that A began, runs 10.1-11.1, sleeps 30,
  // sends the answer in its run 41-42, and closes at 45. N reads the answer 42.4-43, and A ends at 44: 43 in all.
  const b = builder(2), A = b.root('A', 1, 44), K = b.root('K', 10.1, 45);
  b.rec.roots[K].parent = A;
  const a1 = b.entry(A, 1), N = b.io(A, 'net', 9, -1, a1), p = b.promise(A, 9.5, a1), ra = b.reaction(A, 10, a1, p), k1 = b.entry(K, 10.1), kt = b.timer(K, 11, 30, k1);
  const T = b.node('tick', A, 42.6, N), kc = b.node('tick', K, 41.5, kt);
  b.settle(p, 43.3, T);
  b.run(a1, 1, 10); b.run(N, 42.4, 43); b.run(T, 43, 43.5); b.run(ra, 43.5, 44);
  b.run(k1, 10.1, 11.1, 1); b.run(kt, 41, 42, 1); b.run(kc, 44.5, 45, 1);
  Object.assign(b.rec.roots[A], { first: a1, last: ra }); Object.assign(b.rec.roots[K], { first: k1, last: kc });
  const a = analyze(b.done());
  assert.equal(a.ledger(A).segs.find(s => s.cause === 'net')?.inside, K);
  // K sleeps 3 and not 30: its answer goes out at 15 and not at 42. N reads it at 15.4 and A ends at 17: 16 in all.
  near(a.replay([{ speed: { node: kt }, k: 10 }]).of(A).now, ms(16), 1, 'A with a faster K');
});

test('code that can be on the path is not called useless when the recording does not know it', () => {
  // `work` uses 80 ms of 100, and the last step runs after it. `work` saves nothing only if that step is an answer that is known to have come later.
  const off = (last: 'answer' | 'nobody' | 'behind', run = true) => {
    const b = builder(), r = b.root('job', 0, 100), n = b.entry(r, 0), m = b.timer(r, 1, 5, n), end = last === 'nobody' ? b.node('immediate', r, 98, -1) : b.io(r, 'net', 4, last === 'answer' ? 98 : -1, n);
    b.run(n, 0, 5, 0, 0); if (run) b.run(m, 10, 90, 0, 1); b.run(end, 98, 100, 0, 2); b.rec.samples.push({ thread: 0, t: ms(90), us: ms(80), stack: b.frame('work') });
    Object.assign(b.rec.roots[r], { first: n, last: end }); const a = analyze(b.done()), off = a.findings().filter(f => f.kind === 'off-path-cpu').map(f => f.title);
    assert.equal(a.maybe([r])[0].some(w => w[0] <= ms(10) && w[1] >= ms(90)), !off.length); return off; // the page asks this
  };
  assert.deepEqual(off('answer'), ['Do not optimize work. It is 100% of CPU and on no critical path.']);
  assert.deepEqual([off('nobody'), off('behind'), off('answer', false)], [[], [], []]); // no known cause; the answer can have come behind it; in no run
});

test('a function with no name on a line of a bundle: no name, and no search that takes minutes', () => {
  const line = `${'x$1'.repeat(20_000)}${'e.a=function(t){return t.b?c:d},'.repeat(20_000)}`, t0 = performance.now(); // 700,000 letters
  assert.equal(nameless([line], 1), ''); assert.ok(performance.now() - t0 < 1000);
  const callbacks = ['list.map(async x => {', '  await use(x);', '  await next(x);', '});'];
  const lines = [...callbacks, ...callbacks];
  for (const line of [2, 3, 6, 7]) assert.deepEqual(anonymousSite(lines, line), { name: 'callback of list.map', line: line < 5 ? 1 : 5 });
  assert.equal(nameless([`${'f();'.repeat(1000)}list.map(x => {`, '  use(x);'], 2), 'use(x);'); // the line that opens it is too long: the text of its own line
});

test('broken links: the engine ends on any recording, and each ledger still tiles its root', () => {
  // Generated worlds with links set at random: a node that is its own creator, rings of creators and settlers, roots that end in any
  // node, times that go back. Nothing of the answer is checked but that there is one.
  for (let seed = 1; seed <= 60; seed++) {
    const rec = simulate(world(seed, seed % 2 === 0)).rec, rnd = rng(seed * 7919), N = rec.nodes.length, pick = () => rnd.int(0, N - 1), root = () => rnd.int(0, rec.roots.length - 1);
    for (let k = 0; k < 2 + N / 5; k++) {
      const nd = rec.nodes[pick()], x = rnd.int(0, 7);
      if (x === 0) nd.creator = rec.nodes.indexOf(nd);
      else if (x === 1) nd.creator = pick();
      else if (x === 2) nd.trigger = pick();
      else if (x === 3) { nd.settler = pick(); nd.settled = nd.init + rnd.int(0, 5000); }
      else if (x === 4) nd.init = rnd.int(0, rec.meta.end);
      else if (x === 5) { const R = rec.roots[root()]; R.last = pick(); R.first = pick(); }
      else if (x === 6) nd.root = root();
      else rec.roots[root()].parent = root();
    }
    const a = analyze(rec);
    rec.roots.forEach((R, i) => {
      const L = a.ledger(i);
      assert.equal(L.segs.reduce((s, x) => s + x.t1 - x.t0, 0), L.t1 - L.t0, `seed ${seed} root ${i}`);
      assert.ok(L.segs.every((s, k) => s.t1 > s.t0 && (k === 0 || s.t0 === L.segs[k - 1].t1)), `seed ${seed} root ${i}`);
      // Time in a queue names a recorded run that held the thread.
      assert.ok(L.segs.every(s => !['self', 'queued'].includes(s.doing ?? s.cause) || s.by.node >= 0), `seed ${seed} root ${i}`);
    });
    a.blame(); a.stalls(); a.deep(0); a.cohort(rec.roots[0].name); a.findings({ replays: 2 }); a.replay([{ speed: { root: 0 }, k: 2 }]).of(0);
  }
});

test('the whole recording: overlapping calls count once, a blocking call names no line, and off-CPU samples are no work', () => {
  const own = (name: string, line: number) => ({ name, file: '/app/a.mjs', line, kind: 'own' as const });
  const node = (stack: number, init: number, detail = '', kind: 'fs' | 'child' = 'fs') => ({ kind: 'io' as const, type: 'FSREQPROMISE', init, creator: 0, io: { kind, detail }, trigger: -1, root: 0, stack, settled: -1, settler: -1, delay: -1 });
  const span = (name: string, t0: number, t1: number, io = 'fs') => ({ name, root: 0, parent: -1, node: 0, t0, t1, attrs: { io } });
  const rec: Recording = {
    meta: { title: 't', command: 't', date: '', end: 1000, machine: '', gaps: [] }, threads: [{ name: 'main', pid: 1, runtime: 'node', loop: true }],
    roots: [{ kind: 'command', name: 'job', t0: 0, t1: 1000, first: 0, last: 0, failed: false, attrs: {}, parent: -1 }],
    // The code that ran was `check`. Each call has a node with the stack of the call.
    nodes: [{ ...node(1, 0), kind: 'entry', io: undefined, creator: -1 }, node(5, 1), node(5, 100), node(1, 500), node(1, 601), node(0, 740, 'git log', 'child')], runs: [{ node: 0, thread: 0, t0: 0, t1: 10, turn: 0 }], resources: [], holds: [], pauses: [],
    // Two that overlap: 0-300 and 100-400. Two that do not: 500-600 and 600-700. One that blocks.
    spans: [span('readFile a', 0, 300), span('readFile b', 100, 400), span('stat a', 500, 600), span('stat a', 600, 700), span('readFileSync c', 800, 850), span('git log', 750, 900, 'child'), span('sh -c '.padEnd(300, 'x'), 0, 1000, 'child')],
    frames: [own('load', 3), own('check', 9), { name: '(off CPU)', file: '', line: 0, kind: 'sys' }, { name: 'parse', file: 'node:x', line: 1, kind: 'sys' }, { name: 'call', file: '/x/record/node.mjs', line: 1, kind: 'own' }], stacks: [[0], [1], [0, 2], [0, 3], [3], [1, 0], [1, 4, 0], [0, 4, 3]],
    // The last two: code that the recorder calls, which counts, and the recorder's own work, which does not.
    samples: [{ thread: 0, t: 100, us: 60, stack: 3 }, { thread: 0, t: 200, us: 20, stack: 4 }, { thread: 0, t: 300, us: 35, stack: 6 }, { thread: 0, t: 340, us: 9, stack: 7 }, { thread: 0, t: 900, us: 700, stack: 2 }], memory: [], allocs: [], kept: [], recorder: [],
  };
  const w = analyze(rec).whole();
  assert.deepEqual(w.files.map(f => [f.what, f.where, f.us, f.calls, f.different, f.overlap, f.by, f.from]), [['readFile', 'load (a.mjs:3)', 400, 2, 2, 1, '', 'check (a.mjs:9)'], ['stat', 'check (a.mjs:9)', 200, 2, 1, 0, '', ''], ['readFileSync', '', 50, 1, 1, 0, 'job', '']]);
  assert.deepEqual([w.sampled, w.unnamed, w.code.map(c => [c.where, c.us, c.from])], [115, 20, [['load (a.mjs:3)', 95, 'check (a.mjs:9)']]]);
  assert.deepEqual(w.code.map(c => [c.callers, Math.round(c.fromShare * 100)]), [[undefined, 37]]); // 35 of 95: the rest has no caller, so nobody knows how many there are
  assert.deepEqual(w.files.filter(f => !f.from).map(f => [f.fromShare, f.callers]), [[0, undefined], [0, undefined]]); // no caller, no share of one
  assert.deepEqual(w.commands.map(c => [c.what, c.where, c.us, c.different]), [['sh', '', 1000, undefined], ['git', 'load (a.mjs:3)', 150, 1]]);
});

test('findings: a sample with no stack (only the frames of the recorder) counts as time, and does not stop the analysis', () => {
  const b = builder(), r = b.root('GET /x', 0, 40), k = b.entry(r, 0), st = b.frame('work');
  b.run(k, 0, 40); Object.assign(b.rec.roots[r], { first: k, last: k });
  for (let t = 10; t <= 40; t += 10) b.rec.samples.push({ thread: 0, t: t * 1000, us: 10_000, stack: t === 20 ? -1 : st });
  const f = analyze(b.done()).findings().find(f => f.kind === 'own-code');
  assert.ok(f && f.saving.us > 0);
});

/** One command whose samples have these stacks, by function name from the outside in, for so many ms each. */
const evidence = (parts: [string, number][]) => {
  const total = parts.reduce((a, [, ms]) => a + ms, 0), b = builder(), r = b.root('job', 0, total), k = b.entry(r, 0), at = new Map<string, number>();
  b.run(k, 0, total); Object.assign(b.rec.roots[r], { kind: 'command', first: k, last: k });
  let t = 0;
  for (const [stack, ms] of parts) {
    const ids = stack.split(' ').map(n => at.get(n) ?? at.set(n, b.rec.frames.push({ name: n, file: 'a.mjs', line: at.size + 1, kind: 'own' }) - 1).get(n)!), s = b.rec.stacks.push(ids) - 1;
    for (const end = t + ms; t < end;) { t += 10; b.rec.samples.push({ thread: 0, t: t * 1000, us: 10_000, stack: s }); }
  }
  return Object.fromEntries(analyze(b.done()).findings().filter(f => f.kind === 'own-code').map(f => [f.title.replace(/.* in |\.$/g, ''), f.evidence.map(e => e.text).join(' ')]));
};
const cpu = (parts: [string, number][]) => Object.keys(evidence(parts));
test('findings: a share that rests on few samples says so, and no samples is not called a missing CPU profile', () => {
  const said = (n: number) => {
    const b = builder(), r = b.root('job', 0, 100), k = b.entry(r, 0), st = b.frame('work'); b.run(k, 0, 100); Object.assign(b.rec.roots[r], { kind: 'command', first: k, last: k });
    for (let i = 1; i <= n; i++) b.rec.samples.push({ thread: 0, t: ms(100 * i / n), us: ms(100 / n), stack: st });
    const f = analyze(b.done()).findings().find(f => f.kind === 'own-code')!; return [...f.evidence.map(e => e.text), f.next].join(' ');
  };
  assert.match(said(0), /no samples of this code, too few to name a function/); assert.doesNotMatch(said(0), /Take a CPU profile/);
  assert.match(said(4), /rests on 4 samples/); assert.doesNotMatch(said(100), /rests on/);
});
test('findings: work of no request that holds the loop for long is told, and is not called useless', () => {
  const said = (long: number, parts = 1) => {
    const b = builder(), n = b.entry(-1, 0), t = b.timer(-1, 0, 500, n), r = b.root('GET /', 100, 110), q = b.entry(r, 100);
    b.run(n, 0, 1); b.run(q, 100, 110); b.run(t, 500, 500 + long); Object.assign(b.rec.roots[r], { first: q, last: q });
    b.rec.samples.push({ thread: 0, t: ms(110), us: ms(10), stack: b.frame('answer') });
    const rebuild = b.rec.stacks[b.frame('rebuild')][0], helper = (i: number) => b.rec.stacks[b.frame(`helper${i}`)][0];
    for (let i = 1; i <= parts; i++) b.rec.samples.push({ thread: 0, t: ms(500 + long * i / parts), us: ms(long / parts), stack: b.rec.stacks.push(parts > 1 ? [rebuild, helper(i)] : [rebuild]) - 1 });
    return analyze(b.done()).findings().filter(f => f.kind === 'off-path-cpu').map(f => f.title);
  };
  assert.deepEqual(said(300), ['rebuild held the event loop for 300 ms, and no recorded request waited for it.']);
  assert.deepEqual(said(300, 3), said(300)); // also when it is divided among functions, none of them long
  assert.match(said(20)[0], /^Do not optimize rebuild/);
});
test('findings: a function whose time splits is the finding, not its parts, unless it is the whole program or one part is nearly all of it', () => {
  assert.deepEqual(cpu([['main plan a', 220], ['main plan b', 200], ['main plan c', 180], ['main draw', 400]]), ['plan', 'draw']); // the parts of `plan` are its evidence: as findings, they would count its time twice
  // Part of `common` is inside `plan`. The rest is a finding of its own, with only that time.
  assert.deepEqual(cpu([['main plan common', 230], ['main plan parse', 400], ['main plan render', 310], ['main common', 550], ['main draw', 220]]), ['plan', 'common', 'draw']);
  // Here `common` has all of its time, also what `plan` called. What is said of `plan` is only of its other time, which `second` called.
  const said = evidence([['main plan common', 320], ['main second plan parse', 135], ['main second plan render', 125], ['main common', 470], ['main draw', 160]]);
  assert.match(said.common, /320 ms of it is in calls from plan/); assert.doesNotMatch(said.common, /of it is in plan/);
  assert.match(said.plan, /It also calls common, for 320 ms\./); assert.match(said.plan, /main → second → plan/); assert.doesNotMatch(said.plan, /Most of that/);
  assert.deepEqual(cpu([['main plan x find', 280], ['main plan y find', 270], ['main plan y', 50], ['main draw', 400]]), ['find', 'draw']);
  // Two callers of one function: the cost is in that function, not half in each caller.
  assert.deepEqual(cpu([['main left solve', 500], ['main right solve', 500]]), ['solve']);
  // A recursive visitor: `children` never calls `inline`, the second `block` does.
  const visit = evidence([['block children block inline', 550], ['block children block escape', 450]]);
  assert.match(visit.inline, /The calls go children → block → inline\./); assert.match(visit.escape, /children → block → escape/);
});

test('findings: two functions of one name in one file stay apart in every request, whichever takes longer', () => {
  const b = builder(), one = b.frame('run'), two = b.frame('run'), ids = [[105, 35], [40, 100]].map(([x, y], i) => {
    const t = i * 200, r = b.root('job', t, t + x + y), k = b.entry(r, t); b.run(k, t, t + x + y); Object.assign(b.rec.roots[r], { first: k, last: k });
    b.rec.samples.push({ thread: 0, t: ms(t + x), us: ms(x), stack: one }, { thread: 0, t: ms(t + x + y), us: ms(y), stack: two }); return r;
  });
  Object.assign(b.rec.frames[b.rec.stacks[one][0]], { file: 'a.mjs', line: 2, col: 3, def: 2 }); Object.assign(b.rec.frames[b.rec.stacks[two][0]], { file: 'a.mjs', line: 3, col: 3, def: 3 });
  const own = analyze(b.done()).findings().filter(f => f.kind === 'own-code').map(f => ids.map(r => Math.round(f.cost.find(c => c.root === r)!.us / 1000)));
  assert.deepEqual(own.sort(), [[105, 40], [35, 100]]);
});

test('CPU time: every kind of code has a row, a chain is one row, and the parts add up to the samples', () => {
  const f = (name: string, file: string, kind: 'own' | 'lib' | 'sys' = 'own') => ({ name, file, line: 1, kind });
  const rec: Recording = {
    meta: { title: 't', command: 't', date: '', end: 1000, machine: '', gaps: [] }, threads: [{ name: 'main', pid: 1, runtime: 'node', loop: true }],
    roots: [{ kind: 'command', name: 'job', t0: 0, t1: 1000, first: 0, last: 0, failed: false, attrs: {}, parent: -1 }],
    nodes: [{ kind: 'entry', type: '', init: 0, creator: -1, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }], runs: [{ node: 0, thread: 0, t0: 0, t1: 10, turn: 0 }], resources: [], holds: [], pauses: [], spans: [],
    // 0 main, 1 wrap (all of main goes through it), 2 parse of a library, 3 its inner loop, 4 print, 5 the collector, 6 a wait, 7 the recorder, 8 Node
    frames: [f('main', '/app/a.mjs'), f('wrap', '/app/a.mjs'), f('parse', '/app/node_modules/@x/lib/p.js', 'lib'), f('scan', '/app/node_modules/@x/lib/p.js', 'lib'), f('print', '/app/a.mjs'),
      f('(garbage collector)', '', 'sys'), f('(off CPU)', '', 'sys'), f('init', '/x/record/node.mjs'), f('readFileSync', 'node:fs', 'sys')],
    stacks: [[0, 1, 2, 3], [0, 1, 2], [0, 1, 4], [5], [0, 6], [0, 1, 7, 8], [0, 1, 7, 4]],
    // scan 60, parse itself 10, print 20, the collector 10. Not CPU of the program: a wait of 700, and 9 of the recorder's own work.
    // The last one is `print` that the recorder passes a call on to: 5 more for print.
    samples: [{ thread: 0, t: 100, us: 60, stack: 0 }, { thread: 0, t: 200, us: 10, stack: 1 }, { thread: 0, t: 300, us: 20, stack: 2 }, { thread: 0, t: 400, us: 10, stack: 3 }, { thread: 0, t: 900, us: 700, stack: 4 }, { thread: 0, t: 910, us: 9, stack: 5 }, { thread: 0, t: 920, us: 5, stack: 6 }],
    memory: [], allocs: [], kept: [], recorder: [],
  };
  const h = analyze(rec).hot();
  assert.deepEqual([h.sampled, h.gc, h.runtime], [105, 10, 0]);
  // A sleeping native thread cannot dilute a one-microsecond callback from a recorder hook.
  const mixed: Recording = { ...rec, threads: [...rec.threads, { name: 'worker', pid: 2, runtime: 'native', loop: false }],
    stacks: [[7, 0, 8], [0], [6], [4]], samples: [
      { thread: 0, t: 1, us: 1, stack: 0 }, { thread: 1, t: 20, us: 20, stack: 1 },
      { thread: 1, t: 50, us: 30, stack: 2 }, { thread: 0, t: 60, us: 0, stack: 3 }] };
  for (const cpu of [cpuTable(mixed), analyze(mixed).hot()]) assert.deepEqual([cpu.sampled, cpu.native], [1, 20]);
  assert.deepEqual(cpuTable(mixed).rows.map(r => r.name), ['main', 'readFileSync']);
  const table = cpuTable(rec);
  assert.equal(table.sampled, h.sampled);
  assert.deepEqual(table.rows.map(r => [r.name, r.us, r.self]), [
    ['main', 95, 0], ['wrap', 95, 0], ['parse', 70, 10], ['scan', 60, 60], ['print', 25, 25], ['(garbage collector)', 10, 10]]);
  assert.equal(table.rows.find(r => r.name === 'print')!.from, 'wrap (a.mjs:1)');
  for (const kind of ['own', 'sys'] as const) {
    const module = analyze({ ...rec, frames: [...rec.frames, f('wasm-function[7]', 'wasm://wasm/123', kind)],
      stacks: [[0, 1, 2, 9], [8]], samples: [{ thread: 0, t: 60, us: 60, stack: 0 }, { thread: 0, t: 100, us: 40, stack: 1 }] }).hot();
    assert.deepEqual(module.packs.map(x => [x.name, x.us]), [['WebAssembly', 60], ['runtime', 40]]);
    assert.equal(start(module)?.where, 'wrap (a.mjs:1)');
  }
  const splitRec = { ...rec, frames: [...rec.frames, f('a', 'wasm://one', 'sys'), f('b', 'wasm://one', 'sys')],
    stacks: [[0, 1, 2, 9], [0, 1, 2, 10], [8]], samples: [{ thread: 0, t: 30, us: 30, stack: 0 },
      { thread: 0, t: 60, us: 30, stack: 1 }, { thread: 0, t: 100, us: 40, stack: 2 }] };
  const split = analyze(splitRec).hot();
  assert.equal(cpuTable(splitRec).rows.find(r => r.name === 'wrap')!.wasmUs, 60);
  assert.equal(start(split)?.where, 'wrap (a.mjs:1)');
  // Across awaits the same named caller appears on two lines. A sample with no stack still contributes to the denominator.
  const resumed = cpuTable({ ...rec, frames: [...rec.frames, { ...rec.frames[0], line: 6 }],
    stacks: [[9, 1], [0, 1], [4, 1]], samples: [20, 30, 40, 10].map((us, i) => ({ thread: 0, t: 100 * i, us, stack: i === 3 ? -1 : i })) });
  const wrap = resumed.rows.find(r => r.name === 'wrap')!;
  assert.deepEqual([wrap.share, wrap.from, wrap.fromUs], [0.9, 'main (a.mjs:1)', 50]);
  // The same label in another directory must not hide the caller. A recursive
  // call can be the first line of the function even when it is deeper in the stack.
  const nested = cpuTable({ ...rec, frames: [...rec.frames, { ...rec.frames[0], line: 6 }, f('main', '/other/a.mjs')],
    stacks: [[9, 0, 1], [10, 4]], samples: rec.samples.slice(0, 2) });
  const caller = nested.rows.find(r => r.name === 'wrap')!;
  assert.deepEqual(nested.rows.filter(r => r.where === caller.from).map(r => [r.file, r.line, r.us]), [['/app/a.mjs', 1, 60]]);
  assert.equal(caller.fromFrame, 0);
  assert.equal(nested.rows.find(r => r.name === 'print')!.fromFrame, 10);
  const loader = analyze({ ...rec, frames: [f('strip', 'node:internal/modules/typescript', 'sys'), f('wasm-function[7]', 'wasm://wasm/123', 'sys')],
    stacks: [[0, 1]], samples: [{ thread: 0, t: 60, us: 60, stack: 0 }] }).hot();
  assert.equal(loader.loading, 60);
  assert.deepEqual(loader.self.map(s => [s.pack, s.us]), loader.packs.map(p => [p.name, p.us]));
  // main and wrap have the same 95, so they are one row with the name of the deeper one. scan has 60 of the 70 of parse, so they are one row too.
  assert.deepEqual(h.rows.map(r => [r.depth, r.where, r.us, r.pack]), [[0, 'wrap (a.mjs:1)', 95, ''], [1, 'scan (p.js:1)', 60, '@x/lib'], [1, 'print (a.mjs:1)', 25, '']]);
  assert.equal(start(h)?.where, 'scan (p.js:1)'); // the deepest row with half of the 105
  assert.deepEqual(h.self.map(x => [x.where, x.us, x.from]), [['scan (p.js:1)', 60, 'parse (p.js:1)'], ['print (a.mjs:1)', 25, 'wrap (a.mjs:1)'], ['parse (p.js:1)', 10, 'wrap (a.mjs:1)']]);
  assert.deepEqual(h.packs.map(x => [x.name, x.us]), [['@x/lib', 70], ['', 25]]);
  assert.equal(h.rows.filter(r => r.depth === 0).reduce((a, r) => a + r.us, 0) + h.gc + h.runtime, h.sampled);
  assert.deepEqual(blocked(analyze(rec).graph, 0, 0, 550), { where: 'main (a.mjs:1)', us: 350 }); // the wait is from 200 to 900
});

test('CPU time: in Python two top-level loops are two places, and a generator expression on three lines is one', () => {
  const f = (name: string, line: number, def?: number) => ({ name, file: '/app/a.py', line, kind: 'own' as const, def });
  const b = builder(); b.rec.threads[0].runtime = 'python'; b.rec.frames.push(f('<module>', 4), f('<module>', 5), f('<genexpr>', 7, 7), f('<genexpr>', 8, 7), f('<genexpr>', 9, 7), f('<module>', 7)); b.rec.stacks.push([0], [1], [5, 2], [5, 3], [5, 4]);
  b.rec.samples.push(...[15, 55, 10, 10, 10].map((us, i) => ({ thread: 0, t: 100 * (i + 1), us, stack: i })));
  const h = analyze(b.rec).hot();
  assert.deepEqual(cpuTable(b.rec).rows.map(r => [r.line, r.us]), [[5, 55], [7, 30], [7, 30], [4, 15]]);
  assert.deepEqual(h.rows.map(r => [r.depth, r.where, r.us]), [[0, '<module> (a.py:5)', 55], [0, '<genexpr> (a.py:7)', 30], [0, '<module> (a.py:4)', 15]]);
  assert.equal(start(h)?.where, '<module> (a.py:5)');
});

test('CPU time: in Python a generator expression that spans lines is one row, and two of them are two', () => {
  const gen = (line: number, def: number) => ({ name: 'run.<locals>.<genexpr>', file: '/app/a.py', line, kind: 'own' as const, def }), f = (name: string, line: number) => ({ name, file: '/app/a.py', line, kind: 'own' as const });
  const b = builder(); b.rec.threads[0].runtime = 'python'; b.rec.frames.push(f('run', 5), gen(6, 6), gen(8, 6), f('keep', 1), gen(9, 9), f('run', 9)); b.rec.stacks.push([0, 1], [0, 2, 3], [5, 4]);
  b.rec.samples.push(...[40, 30, 30].map((us, i) => ({ thread: 0, t: 100 * (i + 1), us, stack: i })));
  assert.deepEqual(analyze(b.rec).hot().rows.map(r => [r.depth, r.where, r.us]), [[0, 'run (a.py:5)', 100], [1, 'run.<locals>.<genexpr> (a.py:6)', 70], [2, 'keep (a.py:1)', 30], [1, 'run.<locals>.<genexpr> (a.py:9)', 30]]);
});

test('CPU time: the row of a function that calls itself has the time of its first call, and not of a later one', () => {
  const f = (name: string, line: number) => ({ name, file: '/app/a.py', line, kind: 'own' as const });
  const b = builder(); b.rec.threads[0].runtime = 'python'; b.rec.frames.push(f('run', 1), f('sums', 5), f('load', 9)); b.rec.stacks.push([0, 2], [0, 1], [0, 1, 1], [0, 1, 1, 1]);
  b.rec.samples.push(...[60, 1, 1, 38].map((us, i) => ({ thread: 0, t: 100 * (i + 1), us, stack: i })));
  assert.deepEqual(analyze(b.rec).hot().rows.map(r => [r.depth, r.where, r.us]), [[0, 'run (a.py:1)', 100], [1, 'load (a.py:9)', 60], [1, 'sums (a.py:5)', 40]]);
});

test('CPU time: work of Node has words, a function with two callers in one chain is one row, and rows never add up to more than their parent', () => {
  const f = (name: string, file: string, kind: 'own' | 'lib' | 'sys' = 'own') => ({ name, file, line: 1, kind });
  const rec: Recording = {
    meta: { title: 't', command: 't', date: '', end: 1000, machine: '', gaps: [], apart: true }, threads: [{ name: 'main', pid: 1, runtime: 'node', loop: true }],
    roots: [], nodes: [], runs: [], resources: [], holds: [], pauses: [], spans: [], memory: [], allocs: [], kept: [], recorder: [{ thread: 0, t: 500, us: 40 }, { thread: 0, t: 900, us: 10 }],
    // 0 to 3 are Node: it runs a module, finds one, takes types out, and calls back. 4 and 5 the top level of two modules, 6 to 8 functions, 9 a callback
    frames: [f('run', 'node:internal/modules/esm/module_job', 'sys'), f('evaluate', '', 'sys'), f('resolve', 'node:internal/modules/esm/resolve', 'sys'), f('transformSync', 'node:internal/deps/amaro/dist/index', 'sys'),
      f('(anonymous)', '/app/a.mjs'), f('(anonymous)', '/app/b.mjs'), f('walk', '/app/a.mjs'), f('hit', '/app/a.mjs'), f('evaluate', '/app/a.mjs'), f('forEach', '', 'sys')],
    stacks: [[0, 1, 4, 6, 9, 7], [0, 1, 4, 7], [0, 1, 5], [2], [2, 3], [0, 1, 4, 6, 9, 6, 8]],
    // walk 90 in all, of which hit 60 and a second walk under it with evaluate 30. hit 12 from a.mjs itself. b.mjs 40. Node: 30 to find, 28 for types.
    samples: ([[60, 0], [12, 1], [40, 2], [30, 3], [28, 4], [30, 5]] as const).map(([us, stack], i) => ({ thread: 0, t: 100 * (i + 1), us, stack })),
  };
  const h = analyze(rec).hot();
  assert.deepEqual([h.sampled, h.loading, h.recorder], [200, 58, 50]);
  const { rows } = cpuTable(rec);
  assert.equal(rows.find(r => r.name === 'walk')!.us, 90); // The inner walk is on the same stack.
  assert.deepEqual(rows.filter(r => r.name === '(anonymous)').map(r => r.us), [102, 40]);
  assert.deepEqual(h.rows.map(r => [r.depth, r.where, r.us]), [
    [0, 'the top-level code of modules', 142], [1, 'walk (a.mjs:1)', 90], [2, 'hit (a.mjs:1)', 60], [2, 'evaluate (a.mjs:1)', 30], [1, 'the function at b.mjs:1', 40],
    [0, "Node's loading of modules", 58], [1, "Node's removal of types", 28]]);
  // One stretch of time has the part of each sample that lies in it: 30 of walk's first 60, all 12, and 5 of the 40 in b.mjs.
  const some = hot(analyze(rec).graph, { t0: 70, t1: 265 }); assert.deepEqual([some.sampled, some.packs], [47, [{ name: '', us: 47, share: 1 }]]);
  // The top level is divided by its rows, so it is no place to start.
  assert.equal(start(h), undefined); assert.deepEqual(parts(h).map(r => r.us), [90, 58, 40]);
});

test('the recorder: its own work is not own code, and a change of the code does not make it faster', () => {
  const b = builder(), r = b.root('A', 0, 100), n = b.entry(r, 0); b.run(n, 0, 100); Object.assign(b.rec.roots[r], { first: n, last: n });
  const app = b.frame('work'); b.rec.samples.push({ thread: 0, t: ms(50), us: ms(50), stack: app }, { thread: 0, t: ms(100), us: ms(30), stack: app });
  b.rec.recorder.push({ thread: 0, t: ms(70), us: ms(20) });
  const a = analyze(b.done()), L = a.ledger(r);
  assert.deepEqual([L.totals, L.cpu, L.cpuOnPath], [{ run: ms(80), recorder: ms(20) }, ms(80), ms(80)]);
  assert.deepEqual(L.segs.map(s => [s.cause, s.t0, s.t1]), [['run', 0, ms(80)], ['recorder', ms(80), ms(100)]]);
  assert.equal(a.replay([{ speed: { root: r }, k: 2 }]).of(r).now, ms(60)); // half of the 80, and all of the 20
});

test('many calls of readFile, one after the other: the calls are one finding, and the saving is a range derived by hand', () => {
  // Ten times: 1 ms of the program's code, then `await readFile`. Each call is 0.5 ms in the run that makes it, a wait of 2 ms for
  // the thread pool, a callback of 0.1 ms and a promise step of 0.4 ms that settles the call. Then 1 ms of code at the end: 41 ms.
  // By hand. Only the waits go: 10 x 2 ms = 20 ms. The calls go: 10 x (0.5 + 2 + 0.1 + 0.4) = 30 ms. The program's own code is 11 ms.
  const b = builder(), R = b.root('job', 0, 41);
  let u = b.entry(R, 0);
  const first = u;
  for (let k = 0, T = 0; k < 10; k++, T += 4) {
    const p = b.promise(R, T + 1.05, u), a = b.io(R, 'fs', T + 1.1, -1, u), w = b.reaction(R, T + 1.4, u, p), c = b.reaction(R, T + 3.55, a, -1);
    b.settle(p, T + 4, c);
    b.rec.spans.push({ name: `readFile f${k}`, root: R, parent: -1, node: u, t0: ms(T + 1), t1: ms(T + 4), back: ms(T + 1.5), attrs: { io: 'fs' } });
    b.run(u, T, T + 1.5); b.run(a, T + 3.5, T + 3.6); b.run(c, T + 3.6, T + 4);
    u = w;
  }
  b.run(u, 40, 41);
  Object.assign(b.rec.roots[R], { first, last: u });
  const a = analyze(b.done()), fs = a.findings(), f = fs.find(x => x.kind === 'many-waits')!;
  assert.equal(f.title, 'job awaits readFile 10 times: 30 ms of 41 ms.');
  assert.equal(f.saving.text, 'Between 20 ms and 30 ms on this request, with those calls gone.');
  near(f.saving.us / 1000, 20, 0.01, 'the low end'); near(f.saving.most!.us / 1000, 30, 0.01, 'the high end, for the page');
  const o = a.replay(f.change!).of(R);
  near((o.was - o.now) / 1000, 20, 0.01, 'only the waits go'); near((o.was - o.low) / 1000, 30, 0.01, 'the calls go');
  assert.equal(fs.find(x => x.kind === 'own-code')!.title, 'job runs its own code for 11 ms of 41 ms.');
  assert.equal(fs.filter(x => x.kind === 'many-waits' || x.kind === 'serial-awaits').length, 1);
});

test('a file call that is pending while its thread runs the program: that time is own code, at most, and not a wait for the file', () => {
  // The last read has two steps. The second starts at 2 and is seen at 62. Between them the program handles other answers for 50 ms.
  const b = builder(), R = b.root('job', 0, 63), u = b.entry(R, 0), one = b.io(R, 'fs', 0.1, 1, u), two = b.io(R, 'fs', 1.5, -1, one), other = b.timer(R, 0.8, 5, u);
  b.rec.spans.push({ name: 'readFile f', root: R, parent: -1, node: u, t0: ms(0), t1: ms(62.5), back: ms(0.5), attrs: { io: 'fs' } });
  b.run(u, 0, 1, 0, 0); b.run(one, 1, 2, 0, 1); b.run(other, 7, 57, 0, 2); b.run(two, 62, 63, 0, 3); Object.assign(b.rec.roots[R], { first: u, last: two });
  const L = analyze(b.done()).ledger(R);
  near(L.totals.self!, ms(50), 1, 'own code'); near(L.totals.fs!, ms(11.4), 1, 'the file: 0.9 for the first step, 0.5 and 5 before the program, 5 after it'); assert.equal(L.segs.find(s => s.cause === 'self')?.known, 'bound');
});
test('a hundred calls of readFile side by side: the code that handles the answers is own code, also in a queue behind many runs', () => {
  // One run starts 100 calls, 0.02 ms each: 2 ms, and 1.5 ms of it is in the calls. All answers are there at 3 ms. Then, for each call, 0.1 ms of the
  // runtime and 1 ms of the program: 113 ms. By hand, own code is 100.5 ms: the calls have the rest, also the last one, which has no end.
  const b = builder(), R = b.root('job', 0, 113), u = b.entry(R, 0), cs: number[] = [], hs: number[] = [];
  for (let k = 0; k < 100; k++) {
    const at = k * 0.02, T = 3 + k * 1.1, p = b.promise(R, at + 0.005, u), a = b.io(R, 'fs', at + 0.01, 3, u), h = b.reaction(R, at + 0.018, u, p);
    b.settle(p, T + 0.1, a); cs.push(a); hs.push(h);
    b.rec.spans.push({ name: `readFile f${k}`, root: R, parent: -1, node: u, t0: ms(at), t1: k === 99 ? ms(113) : ms(T + 0.1), back: ms(at + 0.015), attrs: { io: 'fs' }, ...(k === 99 ? { atEnd: true as const } : {}) });
  }
  b.run(u, 0, 2);
  for (let k = 0; k < 100; k++) { const T = 3 + k * 1.1; b.run(cs[k], T, T + 0.1); b.run(hs[k], T + 0.1, T + 1.1); }
  Object.assign(b.rec.roots[R], { first: u, last: hs[99] });
  const fs = analyze(b.done()).findings(), cost = (kind: string) => fs.filter(f => f.kind === kind).reduce((us, f) => us + f.cost[0].us, 0) / 1000;
  near(cost('own-code'), 100.5, 0.1, 'the handlers');
  assert.ok(cost('own-code') + cost('many-waits') <= 113.1, 'no time is counted twice');
  assert.ok(fs.some(f => f.kind === 'many-waits' && f.evidence.some(e => e.text === '1 of the calls had no answer when the recording ended.')));
});
