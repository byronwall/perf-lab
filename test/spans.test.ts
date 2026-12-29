import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spanGroups } from '../src/spans.ts';

test('spans distinguish zero, text and missing attributes and exclude unfinished durations', () => {
  const span = { name: 'lookup', node: 0, parent: -1, root: 0, t0: 10, t1: 20 };
  const rows = spanGroups([{ ...span, attrs: { hit: 0 } }, { ...span, attrs: { hit: 0 }, t1: -1 },
    { ...span, attrs: { hit: '0' }, t1: 13 }, { ...span, attrs: {}, t1: 12 }], ['hit']);
  assert.deepEqual(rows.map(g => [g.attrs.hit, g.count, g.open, g.us]), [[0, 1, 1, 10], ['0', 1, 0, 3], [null, 1, 0, 2]]);
});
