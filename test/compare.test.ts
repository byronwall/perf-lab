import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/engine/index.ts';
import { compare, repeats } from '../src/compare.ts';
import { slow } from '../src/text.ts';
import { builder, ms } from './build.ts';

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

test('slow: each function has its own time, and code that ran is not named by the file that it read', () => {
  const b = builder(), wait = ['loadUser', 'loadCart', 'loadTax', 'loadAds'].map(b.frame);
  for (let i = 0; i < 60; i++) {
    // Three events wait 25 ms more in each of four functions, and run 40 ms more after a short read.
    const late = i % 20 === 19, run = late ? 41 : 1, each = late ? 27 : 2, t = i * 200, r = b.root('GET /split', t, t + run + 4 * each), n = b.entry(r, t); let at = t + run, last = n;
    b.rec.nodes[n].stack = b.frame('render'); b.run(n, t, at); b.rec.spans.push({ name: 'readFileSync conf.txt', root: r, parent: -1, node: n, t0: ms(t + 0.1), t1: ms(t + 0.2), attrs: { io: 'fs' } });
    for (const stack of wait) { const x = b.timer(r, at, each, last); b.rec.nodes[x].stack = stack; at += each; b.run(x, at, at); last = x; }
    Object.assign(b.rec.roots[r], { first: n, last });
  }
  const text = slow(analyze(b.done()), 'GET /split');
  assert.match(text, /\+100 ms  timer: loadUser \(app.js:1\) 25 ms, loadCart \(app.js:1\) 25 ms, loadTax \(app.js:1\) 25 ms, loadAds \(app.js:1\) 25 ms\n/);
  assert.match(text, /\+40 ms  own code: render \(app.js:1\) 40 ms\n/);
});

test('compare: repeats by request and file, whoever asked, and only when the number of calls is half or double', () => {
  /** One request that reads these files, each as often as it says. */
  const reads = (caller: string, files: Record<string, number>) => {
    const b = builder(), r = b.root('GET /two', 0, 100), n = b.entry(r, 0), stack = b.frame(caller); let t = 1; b.run(n, 0, 1); Object.assign(b.rec.roots[r], { first: n, last: n });
    for (const [f, k] of Object.entries(files)) for (let i = 0; i < k; i++, t++) b.rec.spans.push({ name: `readFile ${f}`, root: r, parent: -1, node: n, t0: ms(t), t1: ms(t + 0.5), attrs: { io: 'fs', v: 1 }, stack });
    return analyze(b.done());
  };
  const was = reads('lint', { a: 3, b: 3, n: 20 });
  assert.deepEqual(repeats(was, reads('docs', { a: 3, b: 4, n: 19 })), { less: [], more: [] });
  assert.deepEqual(repeats(was, reads('lint', { b: 3, n: 3 })).less, ['GET /two reads n: 20 times in one request before, 3 times now.', 'GET /two reads a: 3 times in one request before, not at all now.']);
});
