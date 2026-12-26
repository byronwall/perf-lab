import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/index.ts';
import { compare, compareSides, type Side } from '../src/compare.ts';
import { builder } from './build.ts';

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
  // The machine is 1.24 times slower on one side (8 of 10 measures at 1.3 times). A change to 0.57 is clear in both directions. One to 0.89 is not.
  for (const [was, now] of [[1000, 1300], [1300, 1000]]) {
    assert.equal(verdict(shop(40, was), shop(20, now)), 'faster');
    assert.equal(verdict(shop(20, was), shop(40, now)), 'slower');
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
  assert.deepEqual(c.lost.filter(x => x.key === 'own|GET /price').map(x => x.ran), [{ name: 'GET /price', count: [100, 5] }]);
  assert.equal(c.lost.find(x => x.key === 'wait|GET /shop')!.verdict, 'no clear difference');
  // The same counts from outside are another load. That says nothing about the code.
  const d = compare(shop(40, 1000, { extra: 100, inside: false }), shop(40, 1000, { extra: 5, inside: false }));
  assert.notEqual(d.changes.find(x => x.name === 'GET /price')!.verdict, 'runs less often');
  assert.deepEqual([...new Set(d.lost.map(x => x.verdict))], ['the load differs']);
});

test('compare: what is lost in a queue gets a verdict only when the machine was calm', () => {
  const side = (unit: number, queued: number): Side => ({ pace: Array.from({ length: 10 }, (_, i) => i < 2 ? 1000 : unit), found: [{ key: 'queue|GET /shop', id: 'F1', title: '', us: queued }], roots: Array.from({ length: 40 }, (_, i) => ({ name: 'GET /shop', t: i * 1000, us: 10_000 + queued, outer: true, totals: { run: 10_000, queued }, out: 0, parts: { 'queue|GET /shop': queued } })) });
  assert.equal(compareSides(side(1000, 1000), side(1300, 90_000)).lost[0].verdict, 'the machine can explain it');
  assert.equal(compareSides(side(1000, 1000), side(1000, 90_000)).lost[0].verdict, 'slower');
});
