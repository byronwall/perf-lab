import assert from 'node:assert/strict';
import test from 'node:test';
import { bar } from '../page/src/bar.ts';

test('the bar of a picture has each kind of time at its real length, also when each segment is far under a pixel', () => {
  // 1,000 px for 11 s: 110,000 segments of 0.1 ms, one in ten a collection, and one wait of a second in the middle.
  const segs: [number, number, 'run' | 'gc' | 'net'][] = []; let t = 0;
  for (let i = 0; i < 100_000; i++) { if (i === 50_000) { segs.push([t, t + 1e6, 'net']); t += 1e6; } segs.push([t, t + 100, i % 10 ? 'run' : 'gc']); t += 100; }
  const k = 1000 / t, out = bar(segs, k), px = (c: string) => out.filter(s => s[2] === c).reduce((a, s) => a + s[1] - s[0], 0) * k;
  for (const [c, us] of [['run', 9e6], ['gc', 1e6], ['net', 1e6]] as const) assert.ok(Math.abs(px(c) - us * k) < 3, `${c}: ${px(c)} px, not ${us * k}`);
  assert.ok(out.length < 1000 && out.every((s, i) => !i || Math.abs(s[0] - out[i - 1][1]) < 1), 'few shapes, with nothing blank');
});
