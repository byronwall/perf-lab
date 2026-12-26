import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/index.ts';
import { compare, compareSides, costOf, headline, sayLost, side, why, type Side } from '../src/compare.ts';
import { builder, oracle } from './build.ts';

/** 20 requests of `code` ms code and one query of about `db` ms. The machine took `unit` for its fixed piece of work, and 1,000 when it was quiet. */
function shop(db: number, unit?: number, { code = 5, n = 20, extra = 0, inside = true } = {}) {
  const b = builder();
  for (let i = 0; i < n; i++) {
    const t = i * 200, wait = db + i % 5, r = b.root('GET /shop', t, t + code + wait), k = b.entry(r, t), q = b.io(r, 'db', t + 3, t + 3 + wait, k);
    b.run(k, t, t + 3); b.run(q, t + 3 + wait, t + code + wait); Object.assign(b.rec.roots[r], { first: k, last: q });
  }
  for (let i = 0; i < extra; i++) { const t = i * 20 + 150, r = b.root('GET /price', t, t + 2), k = b.entry(r, t); b.run(k, t, t + 2); Object.assign(b.rec.roots[r], { first: k, last: k, ...(inside && { parent: 0 }) }); }
  if (unit) b.rec.meta.pace = Array.from({ length: 10 }, (_, i) => [i, i < 2 ? 1000 : unit, i < 2 ? 300 : unit * 0.3]);
  for (const r of b.rec.roots) r.cpu = r.t1 - r.t0;
  return analyze(b.done());
}
const verdict = (...x: [ReturnType<typeof shop>, ReturnType<typeof shop>]) => compare(...x).changes[0].verdict;

test('compare: the cause that moved, and its range', () => {
  const [c] = compare(shop(40, 1000), shop(20, 1050)).changes;
  assert.deepEqual([c.verdict, c.p50, c.mean], ['the machine can explain it', [47_000, 27_000], [47_000, 27_000]]);
  assert.deepEqual(c.causes.filter(x => x.was !== x.now), [{ cause: 'db', was: 42_000, now: 22_000 }]);
  assert.ok(c.range![0] > 0.5 && c.range![1] < 0.65, String(c.range)); // 27 / 47 = 0.57
  assert.equal(verdict(shop(40, 1000), shop(40, 1000)), 'no clear difference');
  assert.equal(verdict(shop(40), shop(20)), 'machine not measured');
});

test('compare: a verdict only when the whole difference of the machine cannot explain it', () => {
  // The machine is 1.3 times slower on one side for 8 of 10 measures, and a program can feel that more. A change to a quarter is clear in both directions. One to 0.89 is not.
  const code = (ms: number, unit: number) => shop(1, unit, { code: ms });
  for (const [was, now] of [[1000, 1300], [1300, 1000]]) {
    assert.equal(verdict(code(40, was), code(10, now)), 'faster');
    assert.equal(verdict(code(10, was), code(40, now)), 'slower');
    assert.equal(verdict(code(40, was), code(35, now)), 'the machine can explain it');
    assert.equal(verdict(code(35, was), code(40, now)), 'the machine can explain it');
  }
  // On a very busy machine own code proves nothing, however large the change. Nor does the time of a query, on any machine.
  assert.equal(verdict(code(5, 1000), code(60, 2000)), 'the machine can explain it');
  assert.equal(verdict(shop(40, 1000), shop(5, 1000)), 'the machine can explain it');
});

test('compare: a kind that hardly runs any more, and what cost time in it', () => {
  const c = compare(shop(40, 1000, { extra: 100 }), shop(40, 1000, { extra: 5 })), price = c.changes.find(x => x.name === 'GET /price')!;
  assert.deepEqual([price.verdict, price.count], ['runs less often', [100, 5]]);
  assert.deepEqual(c.lost.filter(x => x.key === 'own|GET /price').map(x => x.ran), [{ name: 'GET /price', count: [100, 5], failed: [0, 0], open: [0, 0] }]);
  assert.equal(c.lost.find(x => x.key === 'wait|GET /shop')!.verdict, 'no clear difference');
  // The same counts from outside are another load. That says nothing about the code.
  const d = compare(shop(40, 1000, { extra: 100, inside: false }), shop(40, 1000, { extra: 5, inside: false }));
  assert.notEqual(d.changes.find(x => x.name === 'GET /price')!.verdict, 'runs less often');
  assert.deepEqual([...new Set(d.lost.map(x => x.verdict))], ['the load differs']);
});

type Kind = { n?: number; calls?: number; failed?: number; open?: number; name?: string; ahead?: number; status?: string; url?: string; timer?: [ms: number, delay: number] };
/** 40 of one kind: `code` ms of own code, `disk` ms in calls, and perhaps a timer. The machine is the same on both sides. */
const kind = (code: number, disk: number, { n = 40, calls = 4, failed = 0, open = 0, name = 'GET /x', ahead = 0, status = '200', url = '/x', timer: [ms, delay] = [0, 0] }: Kind = {}): Side => {
  const all = n + failed + open, both = (x: number): Record<string, number> => x ? { [name]: x, '': x } : {}, timers: Record<string, number> = ms ? { [delay]: ms * 1000 } : {};
  return { pace: [1000, 1000], made: [300, 300], old: false, on: '', attached: false, failed: both(failed), open: both(open), asks: { [name]: { [url]: all }, '': { [url]: all } }, answers: { [name]: { [status]: n } }, delays: { [name]: delay ? { [delay]: all } : {} }, gaps: Array(39).fill(ahead ? 500 : 1000), ahead,
    found: ['own', 'wait'].map(k => ({ key: `${k}|${name}`, id: 'F1', title: '', us: 1 })),
    roots: Array.from({ length: n }, (_, i) => { const us = (code + disk + ms) * 1000 + i % 5; return { name, t: i * 1000, us, outer: true, totals: { run: code * 1000, fs: disk * 1000 }, of: { all: us, code: code * 1000 + i % 5, queue: 0, timers }, calls, parts: { [`own|${name}`]: { all: code * 1000, code: code * 1000, queue: 0, timers: {} }, [`wait|${name}`]: { all: (disk + ms) * 1000, code: 0, queue: 0, timers } } }; }) };
};
/** The verdict of the kind, and of its own code. */
const said = (a: Side, b: Side) => { const c = compareSides(a, b); return [c.changes[0].verdict, c.lost.find(x => x.key.startsWith('own'))!.verdict]; };
const MACHINE = 'the machine can explain it', LOAD = 'the load differs';

test('compare: time that something else can make longer gives no verdict, and the code beside it does', () => {
  assert.deepEqual(said(kind(1, 5), kind(1, 50)), [MACHINE, 'no clear difference']);
  assert.deepEqual(said(kind(40, 5), kind(4, 3)), ['faster', 'faster']);
  assert.deepEqual(said(kind(4, 3), kind(40, 5)), ['slower', 'slower']);
  // Most of the time is in calls, so the code between them proves nothing.
  assert.deepEqual(said(kind(10, 50), kind(2, 50)), [MACHINE, MACHINE]);
  assert.match(why(compareSides(kind(1, 50, { calls: 40 }), kind(1, 5)).changes[0]), /40 calls for each event, then 4\./);
  // What a recording does not tell is not made up.
  assert.deepEqual(said({ ...kind(40, 0), old: true }, kind(4, 0)), [MACHINE, MACHINE]);
  assert.deepEqual(said({ ...kind(40, 0), attached: true }, kind(4, 0)), [MACHINE, MACHINE]);
  assert.equal(said({ ...kind(40, 0), on: 'Node 26' }, kind(4, 0))[0], 'machine not measured');
  // A shorter delay is the code. A timeout that both sides set, and that runs out on one, is not.
  assert.equal(said(kind(1, 0, { timer: [30, 30] }), kind(1, 0, { timer: [5, 5] }))[0], 'faster');
  assert.equal(said(kind(1, 5, { timer: [0, 1000] }), kind(1, 0, { timer: [1000, 1000] }))[0], MACHINE);
});

test('compare: the load is every event that arrived, what it asked for, and how they overlapped', () => {
  const was = kind(40, 0);
  assert.deepEqual(said(was, kind(4, 0, { n: 80 })), [LOAD, LOAD]);
  assert.deepEqual(said(was, kind(4, 0, { ahead: 1 })), [LOAD, LOAD]);
  assert.deepEqual(said(was, kind(4, 0, { url: '/x?n=1' })), [LOAD, LOAD]);
  assert.deepEqual(said(was, kind(4, 0, { status: '404' })), ['the answers differ', 'the answers differ']);
  // Less overlap of requests that arrive as far apart as before is what faster code does.
  assert.equal(said({ ...was, ahead: 1 }, kind(4, 0))[0], 'faster');
  const c = compareSides(was, kind(40, 0, { n: 30, open: 10 }));
  assert.deepEqual([c.each, c.outside, headline(c).title], [undefined, [40, 40], 'GET /x: 10 of 40 did not end, before 0 of 40']);
  // The title names the kind with the most of them.
  const y = compareSides({ ...was, roots: [...was.roots, ...kind(40, 0, { n: 9, name: 'job' }).roots] }, { ...kind(40, 0, { n: 30, open: 10 }), roots: [...kind(40, 0, { n: 30 }).roots, ...kind(40, 0, { n: 8, name: 'job' }).roots], open: { 'GET /x': 10, job: 1, '': 11 } });
  assert.match(headline(y).title, /^GET \/x: 10 of 40 did not end/);
});

test('compare: what failed has no time, and a title that is true', () => {
  const c = compareSides(kind(5, 0), kind(5, 0, { n: 0, failed: 40 })), x = c.lost[0];
  assert.deepEqual([c.each, headline(c).title], [undefined, 'GET /x fails more often: 40 of 40, before 0 of 40']);
  assert.deepEqual([sayLost(x).text, costOf(x, 1)], ['GET /x failed 40 of 40 times, not 0 of 40', '–']);
  assert.equal(compareSides(kind(5, 0, { n: 0, failed: 6 }), kind(5, 0, { n: 0, failed: 6 })).changes[0].verdict, 'all failed');
  const few = compareSides(kind(5, 0, { n: 4 }), { ...kind(5, 0, { n: 4 }), roots: [...kind(5, 0, { n: 4 }).roots, ...kind(500, 0, { n: 4, name: 'GET /new' }).roots] });
  assert.equal(headline(few).title, 'GET /x: too few to say');
});

test('compare: a finding and the ledgers call the same thing by one key, so what a finding is about has a cost', () => {
  const s = side(analyze(oracle().rec)), b = builder(), r = b.root('GET /x', 0, 60), k = b.entry(r, 0), q = b.io(r, 'db', 20, 60, k);
  b.run(k, 0, 20); b.run(q, 60, 60); Object.assign(b.rec.roots[r], { first: k, last: q });
  for (const x of [s, side(analyze(b.done()))]) {
    assert.ok(x.found.length > 1);
    for (const f of x.found) assert.ok(x.roots.some(r => r.parts[f.key]?.all > 0), `${f.key}: ${f.title}`);
  }
  // From the oracle's trace: A waits for the pool P that C holds, and behind B's code.
  const names = compareSides(s, s).lost.map(x => x.name);
  assert.ok(names.includes('Wait for the pool P') && names.includes('Queue behind B'), String(names));
});

test('compare: seven on each side are too few', () => {
  assert.equal(compareSides(kind(10, 0, { n: 7 }), kind(1, 0, { n: 7 })).changes[0].verdict, 'too few to say');
  assert.equal(compareSides(kind(10, 0, { n: 8 }), kind(1, 0, { n: 8 })).changes[0].verdict, 'faster');
});
