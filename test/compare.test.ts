import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/index.ts';
import { compare, compareSides, headline, sayLost, side, why, type Side } from '../src/compare.ts';
import { builder, oracle } from './build.ts';

/** 20 requests of `code` ms code and one query of about `db` ms. The machine took `unit` for its fixed piece of work, and 1,000 when it was quiet. */
function shop(db: number, unit?: number, { code = 5, n = 20, extra = 0, inside = true } = {}) {
  const b = builder();
  for (let i = 0; i < n; i++) {
    const t = i * 200, wait = db + i % 5, r = b.root('GET /shop', t, t + code + wait), k = b.entry(r, t), q = b.io(r, 'db', t + 3, t + 3 + wait, k);
    b.run(k, t, t + 3); b.run(q, t + 3 + wait, t + code + wait); Object.assign(b.rec.roots[r], { first: k, last: q });
  }
  for (let i = 0; i < extra; i++) { const t = i * 20 + 150, r = b.root('GET /price', t, t + 2), k = b.entry(r, t); b.run(k, t, t + 2); Object.assign(b.rec.roots[r], { first: k, last: k, ...(inside && { parent: 0 }) }); }
  if (unit) b.rec.meta.pace = Array.from({ length: 10 }, (_, i) => [i, i < 2 ? 1000 : unit]);
  return analyze(b.done());
}
const verdict = (...x: [ReturnType<typeof shop>, ReturnType<typeof shop>]) => compare(...x).changes[0].verdict;

test('compare: the cause that moved, and its range', () => {
  const [c] = compare(shop(40, 1000), shop(20, 1050)).changes;
  assert.deepEqual([c.verdict, c.p50, c.mean], ['faster', [47_000, 27_000], [47_000, 27_000]]);
  assert.deepEqual(c.causes.filter(x => x.was !== x.now), [{ cause: 'db', was: 42_000, now: 22_000 }]);
  assert.ok(c.range![0] > 0.5 && c.range![1] < 0.65, String(c.range)); // 27 / 47 = 0.57
  assert.equal(verdict(shop(40, 1000), shop(40, 1000)), 'no clear difference');
  assert.equal(verdict(shop(40), shop(20)), 'machine not measured');
});

test('compare: a verdict only when the whole difference of the machine cannot explain it', () => {
  // The machine is 1.3 times slower on one side for 8 of 10 measures, and a program can feel that more. A change to 0.36 is clear in both directions. One to 0.89 is not.
  for (const [was, now] of [[1000, 1300], [1300, 1000]]) {
    assert.equal(verdict(shop(40, was), shop(10, now)), 'faster');
    assert.equal(verdict(shop(10, was), shop(40, now)), 'slower');
    assert.equal(verdict(shop(40, was), shop(35, now)), 'the machine can explain it');
    assert.equal(verdict(shop(35, was), shop(40, now)), 'the machine can explain it');
  }
  // On a very busy machine own code proves nothing, however large the change. A wait for something outside still does.
  assert.equal(verdict(shop(2, 1000, { code: 5 }), shop(2, 2000, { code: 60 })), 'the machine can explain it');
  assert.equal(verdict(shop(40, 2000), shop(5, 1000)), 'faster');
});

test('compare: a kind that hardly runs any more, and what cost time in it', () => {
  const c = compare(shop(40, 1000, { extra: 100 }), shop(40, 1000, { extra: 5 })), price = c.changes.find(x => x.name === 'GET /price')!;
  assert.deepEqual([price.verdict, price.count], ['runs less often', [100, 5]]);
  assert.deepEqual(c.lost.filter(x => x.key === 'own|GET /price').map(x => x.ran), [{ name: 'GET /price', count: [100, 5], failed: [0, 0] }]);
  assert.equal(c.lost.find(x => x.key === 'wait|GET /shop')!.verdict, 'no clear difference');
  // The same counts from outside are another load. That says nothing about the code.
  const d = compare(shop(40, 1000, { extra: 100, inside: false }), shop(40, 1000, { extra: 5, inside: false }));
  assert.notEqual(d.changes.find(x => x.name === 'GET /price')!.verdict, 'runs less often');
  assert.deepEqual([...new Set(d.lost.map(x => x.verdict))], ['the load differs']);
});

test('compare: what is lost in a queue gets a verdict only when the machine was calm', () => {
  const side = (unit: number, queued: number): Side => ({ pace: Array.from({ length: 10 }, (_, i) => i < 2 ? 1000 : unit), made: [], failed: {}, found: [{ key: 'queue|GET /shop', id: 'F1', title: '', us: queued }], roots: Array.from({ length: 40 }, (_, i) => ({ name: 'GET /shop', t: i * 1000, us: 10_000 + queued, outer: true, totals: { run: 10_000, queued }, of: [10_000 + queued, 10_000, 0, 0, queued], calls: 0, parts: { 'queue|GET /shop': [queued, 0, 0, 0, queued] } })) });
  assert.equal(compareSides(side(1000, 1000), side(1300, 90_000)).lost[0].verdict, 'the machine can explain it');
  assert.equal(compareSides(side(1000, 1000), side(1000, 90_000)).lost[0].verdict, 'slower');
});

/** 40 of one kind: `disk` ms in calls to the disk, and `code` ms of own code. The machine is the same on both sides. */
const kind = (code: number, disk: number, { n = 40, calls = 4, failed = 0, name = 'GET /x' } = {}): Side => ({ pace: [1000, 1000], made: [300, 300], failed: failed ? { [name]: failed, '': failed } : {}, found: [{ key: `wait|${name}`, id: 'F1', title: '', us: 1 }],
  roots: Array.from({ length: n }, (_, i) => ({ name, t: i * 1000, us: (code + disk) * 1000 + i % 5, outer: true, totals: { run: code * 1000, fs: disk * 1000 }, of: [(code + disk) * 1000 + i % 5, code * 1000 + i % 5, 0, 0, 0], calls, parts: { [`wait|${name}`]: [disk * 1000, 0, 0, 0, 0] } })) });

test('compare: time that another program can make longer gives no verdict, and the code beside it does', () => {
  const said = (a: Side, b: Side) => { const c = compareSides(a, b); return [c.changes[0].verdict, c.lost[0].verdict]; };
  assert.deepEqual(said(kind(1, 5), kind(1, 50)), ['the machine can explain it', 'the machine can explain it']);
  assert.deepEqual(said(kind(1, 50), kind(1, 5)), ['the machine can explain it', 'the machine can explain it']);
  assert.match(why(compareSides(kind(1, 50, { calls: 40 }), kind(1, 5)).changes[0]), /40 calls for each event, then 4\./);
  assert.deepEqual(said(kind(40, 5), kind(4, 5)), ['faster', 'no clear difference']);
  assert.deepEqual(said(kind(4, 5), kind(40, 5)), ['slower', 'no clear difference']);
});

test('compare: what failed, another load, and a title that is true', () => {
  const failed = compareSides(kind(5, 0), kind(5, 0, { n: 0, failed: 40 }));
  assert.equal(headline(failed).title, 'GET /x fails more often: 40 of 40, before 0 of 40');
  assert.equal(sayLost(failed.lost[0]).text, 'GET /x failed 40 of 40 times, not 0 of 40');
  assert.equal(compareSides(kind(5, 0, { n: 0, failed: 3 }), kind(5, 0, { n: 0, failed: 6 })).changes[0].verdict, 'all failed');
  assert.equal(compareSides(kind(40, 0), kind(4, 0, { n: 80 })).changes[0].verdict, 'the load differs');
  const few = compareSides(kind(5, 0, { n: 4 }), { ...kind(5, 0, { n: 4 }), roots: [...kind(5, 0, { n: 4 }).roots, ...kind(500, 0, { n: 4, name: 'GET /new' }).roots] });
  assert.equal(headline(few).title, 'GET /x: too few to say');
});

test('compare: a finding and the ledgers call the same thing by one key, so what a finding is about has a cost', () => {
  const s = side(analyze(oracle().rec)), b = builder(), r = b.root('GET /x', 0, 60), k = b.entry(r, 0), q = b.io(r, 'db', 20, 60, k);
  b.run(k, 0, 20); b.run(q, 60, 60); Object.assign(b.rec.roots[r], { first: k, last: q });
  for (const x of [s, side(analyze(b.done()))]) {
    assert.ok(x.found.length > 1);
    for (const f of x.found) assert.ok(x.roots.some(r => r.parts[f.key]?.[0] > 0), `${f.key}: ${f.title}`);
  }
  // From the oracle's trace: A waits for the pool P that C holds, and behind B's code.
  const names = compareSides(s, s).lost.map(x => x.name);
  assert.ok(names.includes('Wait for the pool P') && names.includes('Queue behind B'), String(names));
});

test('compare: seven on each side are too few', () => {
  assert.equal(compareSides(kind(10, 0, { n: 7 }), kind(1, 0, { n: 7 })).changes[0].verdict, 'too few to say');
  assert.equal(compareSides(kind(10, 0, { n: 8 }), kind(1, 0, { n: 8 })).changes[0].verdict, 'faster');
});
