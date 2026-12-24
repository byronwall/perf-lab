import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/index.ts';
import { compare } from '../src/compare.ts';
import { builder } from './build.ts';

/** 20 requests of 5 ms code and one query of about `db` ms. */
function shop(db: number, unit?: number) {
  const b = builder();
  for (let i = 0; i < 20; i++) {
    const t = i * 200, wait = db + i % 5, r = b.root('GET /shop', t, t + 5 + wait), n = b.entry(r, t), q = b.io(r, 'db', t + 3, t + 3 + wait, n);
    b.run(n, t, t + 3); b.run(q, t + 3 + wait, t + 5 + wait); Object.assign(b.rec.roots[r], { first: n, last: q });
  }
  if (unit) b.rec.meta.pace = Array.from({ length: 10 }, (_, i) => [i, unit]);
  return analyze(b.done());
}

test('compare: the cause that moved, and no verdict from a different machine pace', () => {
  const [c] = compare(shop(40, 1000), shop(20, 1050)).changes;
  assert.deepEqual([c.verdict, c.p50, c.mean], ['faster', [47_000, 27_000], [47_000, 27_000]]);
  assert.deepEqual(c.causes.filter(x => x.was !== x.now), [{ cause: 'db', was: 42_000, now: 22_000 }]);
  assert.ok(c.range![0] > 0.5 && c.range![1] < 0.65, String(c.range)); // 27 / 47 = 0.57
  assert.equal(compare(shop(40, 1000), shop(40, 1000)).changes[0].verdict, 'no clear difference');
  assert.equal(compare(shop(20, 1000), shop(40, 1400)).changes[0].verdict, 'machine not the same');
});
