/** How long the events of one kind took, before above the line and after below it, on a log scale. The page and the picture draw it. */
import { createMemo, For, Show } from 'solid-js';
import { ms } from '../../src/engine/index.ts';
import { banded, clear, STEPS, type Change } from '../../src/compare.ts';
import { P } from './look.ts';

export type Scale = { W: number; pad: number; X: (us: number) => number; marks: number[]; span: [number, number] };
/** One scale for all rows, from the shortest event to the longest. */
export function logScale(xs: Change[], W: number, pad = 8, room = 74): Scale {
  const k = xs.flatMap(x => x.bins.flat().map(b => b[0])), lo = k.length ? Math.min(...k) / STEPS - 0.06 : 3, hi = Math.max(k.length ? (Math.max(...k) + 1) / STEPS + 0.06 : 4, lo + 0.5), per = (W - 2 * pad) / (hi - lo);
  const X = (us: number) => pad + (Math.min(hi, Math.max(lo, Math.log10(Math.max(1, us)))) - lo) * per, marks: number[] = [];
  // Every 10 times, or 1, 2 and 5 when there is room, or fewer when there is none.
  const fine = per * 0.3 > room ? [1, 2, 5] : per * 0.47 > room ? [1, 3] : [1], every = Math.ceil(room / per);
  for (let e = Math.floor(lo); e <= hi; e++) if (e % every === 0) for (const m of fine) { const v = m * 10 ** e; if (Math.log10(v) >= lo && Math.log10(v) <= hi) marks.push(v); }
  return { W, pad, X, marks, span: [lo, hi] };
}
export const Axis = (p: { s: Scale; size?: number }) => <svg width={p.s.W} height="16"><AxisText {...p} y={12} /></svg>;
export const AxisText = (p: { s: Scale; y: number; size?: number }) => <For each={p.s.marks}>{v => <text x={p.s.X(v)} y={p.y} class="axis" style={{ 'font-size': `${p.size ?? 11}px` }} fill={P().subtle} text-anchor={p.s.X(v) > p.s.W - 26 ? 'end' : p.s.X(v) < 26 ? 'start' : 'middle'}>{ms(v)}</text>}</For>;

/** The color of what came after: green and red need a verdict. */
export const tone = (x: Change) => x.verdict === 'faster' ? P().good : x.verdict === 'slower' ? P().bad : P().ink;
type Bar = { x: number; w: number; n: [number, number]; us: [number, number] };
/** Steps of the scale put together until each bar is at least `least` wide. */
export function bars(x: Change, s: Scale, least = 4): Bar[] {
  const per = (s.W - 2 * s.pad) / (s.span[1] - s.span[0]) / STEPS, g = Math.max(1, Math.ceil(least / per)), m = new Map<number, [number, number]>();
  x.bins.forEach((l, i) => { for (const [k, n] of l) { const b = Math.floor(k / g); (m.get(b) ?? m.set(b, [0, 0]).get(b)!)[i as 0 | 1] += n; } });
  return [...m].map(([b, n]) => { const us: [number, number] = [10 ** (b * g / STEPS), 10 ** ((b + 1) * g / STEPS)]; return { x: s.pad + (b * g / STEPS - s.span[0]) * per * STEPS, w: g * per, n, us }; });
}
export function Spread(p: { x: Change; s: Scale; h: number; least?: number; r?: number }) {
  const mid = () => p.h / 2, r = () => p.r ?? 4.5, gap = () => r() / 2, B = createMemo(() => bars(p.x, p.s, p.least)), most = () => Math.max(1, ...B().flatMap(b => b.n)), tall = (n: number) => n ? Math.max(1.5, n / most() * (mid() - gap() - 6)) : 0;
  const both = () => p.x.count[0] > 0 && p.x.count[1] > 0, X = (us: number) => p.s.X(us), a = () => X(p.x.p50[0]), b = () => X(p.x.p50[1]);
  /** From the median before: how far the machine alone can move it. Only a line of change that leaves it is evidence. */
  const band = () => { const m = p.x.machine; return m && banded(p.x) && both() && [m[0] > 0 ? X(p.x.p50[0] * m[0]) : p.s.pad, m[1] > 0 ? X(p.x.p50[0] * m[1]) : p.s.W - p.s.pad]; };
  return <>
    <For each={p.s.marks}>{v => <line x1={X(v)} x2={X(v)} y1="0" y2={p.h} stroke={P().grid} />}</For>
    <Show when={band()}>{m => <rect x={m()[0]} y={mid() - r() - 2.5} width={Math.max(0, m()[1] - m()[0])} height={2 * r() + 5} rx="2" fill={P().band} />}</Show>
    <For each={B()}>{q => <><Show when={q.n[0]}><rect x={q.x} y={mid() - gap() - tall(q.n[0])} width={Math.max(1, q.w - 1)} height={tall(q.n[0])} fill={P().busy} /></Show><Show when={q.n[1]}><rect x={q.x} y={mid() + gap()} width={Math.max(1, q.w - 1)} height={tall(q.n[1])} fill={P().muted} /></Show></>}</For>
    <Show when={p.x.count[0] > 1}><line x1={X(p.x.p95[0])} x2={X(p.x.p95[0])} y1="2" y2={mid() - gap()} stroke={P().subtle} stroke-dasharray="2 2" /></Show>
    <Show when={p.x.count[1] > 1}><line x1={X(p.x.p95[1])} x2={X(p.x.p95[1])} y1={mid() + gap()} y2={p.h - 2} stroke={P().ink} stroke-dasharray="2 2" /></Show>
    <Show when={both() && Math.abs(a() - b()) > 1}><line x1={a()} x2={b()} y1={mid()} y2={mid()} stroke={clear(p.x) ? tone(p.x) : P().muted} stroke-width={r() / 1.8} /></Show>
    <Show when={p.x.count[0]}><circle cx={a()} cy={mid()} r={r()} fill={P().panel} stroke={P().subtle} stroke-width={r() / 2.4} /></Show>
    <Show when={p.x.count[1]}><circle cx={b()} cy={mid()} r={r()} fill={tone(p.x)} stroke={P().panel} stroke-width="1" /></Show>
  </>;
}
