/** The open heap lane of the timeline, drawn on its canvas: the heap over time, the large allocations with their names, and the
 *  events that made most. It also places the names of marks, for this lane and for the one of an event. */
import { ticks } from './ui.tsx';
import { inkOn, type P } from './look.ts';
import { size } from '../../src/memory.ts';

/** Names of marks along a time, in two rows. The first in the list takes its place first. A name slides along its mark to find
 *  room, and one that has none is left out: its mark stays. No name lies on another, on the line of another, or outside of lo to hi.
 *  `row` -1: no name. */
export function place<T extends { mx: number; w: number }>(l: T[], lo: number, hi: number): (T & { tx: number; row: number })[] {
  const put: { mx: number; tx: number; w: number; row: number }[] = [];
  return l.map(m => {
    for (const at of [m.mx - 10, m.mx - m.w + 10, m.mx - 3]) {
      const tx = Math.max(lo, Math.min(hi - m.w, at));
      const row = tx + m.w > hi ? undefined : [0, 1].find(r => put.every(p => p.row === r ? tx > p.tx + p.w + 12 || tx + m.w < p.tx - 12
        : p.row < r ? p.mx < tx - 3 || p.mx > tx + m.w + 3 : m.mx < p.tx - 3 || m.mx > p.tx + p.w + 3));
      if (row === undefined) continue;
      put.push({ mx: m.mx, tx, w: m.w, row }); return { ...m, tx, row };
    }
    return { ...m, tx: lo, row: -1 };
  });
}

/** Text of 11px, the size of the canvas and of the names of marks. */
export const short = (t: string, n: number) => t.length > n ? `${t.slice(0, n - 1)}…` : t;

export type Mark = { i: number; t: number; v: number; bytes: number; name: string };
export type Maker = { t0: number; t1: number; bytes: number; name: string; row: number };
export type Flag = { i: number; x: number; y: number; tx: number; ty: number; w: number };
/** Where a bar of an event that made most, or its name, can be clicked. `k`: its place in the list. */
export type Box = { k: number; x0: number; x1: number; y: number };
/** Rows of the events that made most, and the height of one. */
export const ROWS = 4, ROW = 15;
/** Above the picture: the legend, then two rows of names. */
const HEAD = 52;

export type Lane = {
  c: CanvasRenderingContext2D; p: ReturnType<typeof P>; left: number; right: number; top: number; base: number; end: number;
  win: [number, number]; x: (t: number) => number; hi: Float64Array; stays: (t: number) => number; /** Whether `stays` says something at a time. */ knows: (t: number) => boolean; peak: number;
  marks: Mark[]; makers: Maker[]; rowsName: string; picked?: number; /** When each snapshot was taken. */ snaps: number[];
};
/** The height of a number of bytes. */
export const heightOf = (top: number, base: number, peak: number) => (v: number) => base - v / (peak * 1.03 || 1) * (base - top - HEAD);
export const chartTop = (top: number) => top + HEAD;

const UNKNOWN = 'No full collection near: what stays is not known';
export function openLane(q: Lane): { flags: Flag[]; boxes: Box[] } {
  const { c, p, left: L, right, top, base, win, x } = q, pw = right - L, n = q.hi.length, sw = pw / n, Y = heightOf(top, base, q.peak);
  // It covers the bands of the long runs, which go through the lanes above.
  c.fillStyle = p.page; c.fillRect(L - 4, top - 1, pw + 8, q.end - top + 1);
  c.fillStyle = p.grid; for (const t of ticks(win[0], win[1], pw / 130)) c.fillRect(Math.round(x(t)), top + 20, 1, q.end - top - 20);
  c.textAlign = 'right';
  for (const v of ticks(0, q.peak, Math.max(2, Math.min(4, (base - top - HEAD) / 40)))) if (v && Y(v) > chartTop(top) - 1) {
    c.fillStyle = p.grid; c.fillRect(L, Math.round(Y(v)), pw, 1);
    if (Y(v) > top + 44) { c.fillStyle = p.subtle; c.fillText(size(v), L - 10, Y(v)); }
  }
  // All that there is, pale. What stays, dark.
  c.fillStyle = p.memory; c.globalAlpha = 0.36; c.beginPath(); c.moveTo(L, base);
  for (let i = 0; i < n; i++) { c.lineTo(L + i * sw, Y(q.hi[i])); c.lineTo(L + (i + 1) * sw, Y(q.hi[i])); }
  c.lineTo(right, base); c.fill();
  // Where nothing tells what stays there is no dark area, and the gap says so: it must not look like zero.
  const gaps: [number, number][] = []; let from = -1;
  c.globalAlpha = 0.95;
  for (let i = 0, open = false; i <= n; i += 2) {
    const t = win[0] + i / n * (win[1] - win[0]), px = L + i * sw, known = q.knows(t), top = known ? Y(Math.min(q.hi[Math.min(n - 1, i)], q.stays(t))) : base;
    if (known && !open) { c.beginPath(); c.moveTo(px, base); if (from >= 0) gaps.push([from, px]); from = -1; }
    if (known) c.lineTo(px, top);
    if (open && (!known || i + 2 > n)) { c.lineTo(known ? px : px - 2 * sw, base); c.fill(); }
    if (!known && from < 0 && q.hi[Math.min(n - 1, i)] > 0) from = px;
    open = known;
  }
  if (from >= 0) gaps.push([from, right]);
  c.globalAlpha = 1; c.fillStyle = p.subtle; c.textAlign = 'center';
  for (const [a, b] of gaps) if (b - a > c.measureText(UNKNOWN).width + 24) c.fillText(UNKNOWN, (a + b) / 2, base - 9);
  c.fillStyle = p.line; c.fillRect(L, base, pw, 1);
  c.fillStyle = p.ink; for (const t of q.snaps) if (t >= win[0] && t <= win[1]) c.fillRect(Math.max(L, Math.min(right, x(t)) - 2), top + 21, 2, base - top - 20);

  const flags = place(q.marks.map(m => { const t = `+${size(m.bytes)} ${short(m.name, 24)}`, mx = Math.max(L + 4, Math.min(right - 4, x(m.t))); return { i: m.i, mx, y: Y(m.v), t, w: c.measureText(t).width }; }), L, q.snaps.length ? right - 6 : right)
    .map(f => ({ i: f.i, x: f.mx, y: f.y, t: f.t, tx: f.tx, ty: top + 28 + f.row * 13, w: f.row < 0 ? 0 : f.w }));
  c.lineWidth = 1; c.strokeStyle = p.faint;
  for (const f of flags) if (f.w) { c.beginPath(); c.moveTo(Math.round(f.x) + 0.5, f.ty + 6); c.lineTo(Math.round(f.x) + 0.5, f.y - 9); c.stroke(); }
  c.textAlign = 'left';
  for (const f of flags) {
    c.fillStyle = f.i === q.picked ? p.accent : p.ink; if (f.w) c.fillText(f.t, f.tx, f.ty);
    c.beginPath(); c.moveTo(f.x, f.y - 8); c.lineTo(f.x + 4, f.y - 1); c.lineTo(f.x - 4, f.y - 1); c.fill();
  }

  // The events that made most: darker when more. A name stands in its bar, else after it when nothing is there.
  const rowY = (k: number) => base + 6 + k * ROW, most = Math.max(1, ...q.makers.map(m => m.bytes));
  if (q.makers.length) { c.fillStyle = p.subtle; c.textAlign = 'right'; c.fillText(q.rowsName, L - 10, rowY(0) + 6); }
  const boxes: Box[] = [], spans = q.makers.map(m => { const x0 = Math.max(L, x(m.t0)); return { m, x0, x1: Math.max(x0 + 3, Math.min(right, x(m.t1))) }; });
  const taken = spans.map(s => [s.x0, s.x1, s.m.row]);
  for (const s of spans) { c.globalAlpha = 0.3 + 0.7 * Math.sqrt(s.m.bytes / most); c.fillStyle = p.memory; c.beginPath(); c.roundRect(s.x0, rowY(s.m.row), s.x1 - s.x0, 12, 2); c.fill(); }
  c.globalAlpha = 1; c.textAlign = 'left';
  for (const [k, { m, x0, x1 }] of spans.entries()) {
    boxes.push({ k, x0: x0 - 2, x1: x1 + 2, y: rowY(m.row) });
    const t = `${short(m.name, 30)}  ${size(m.bytes)}`, tw = c.measureText(t).width, inside = x1 - x0 > tw + 8, tx = inside ? x0 + 4 : x1 + 4;
    if (!inside) { if (tx + tw > right || taken.some(o => o[2] === m.row && o[0] < tx + tw + 4 && o[1] > tx && o[0] !== x0)) continue; taken.push([tx, tx + tw, m.row]); boxes.push({ k, x0: tx, x1: tx + tw, y: rowY(m.row) }); }
    c.fillStyle = inside && m.bytes > most * 0.4 ? inkOn(p.memory) : p.ink; c.fillText(t, tx, rowY(m.row) + 6.5);
  }
  return { flags, boxes };
}
