/** Two times of one thing as joined dots on a log scale: now and then, or before and after. */
import { createMemo, For, Show, type Accessor } from 'solid-js';
import { ms } from './data.ts';
import { P } from './look.ts';

export type Scale = { W: number; X: (us: number) => number; marks: Accessor<number[]> };
/** One scale for all rows. `low`: how far under the smallest value it begins. */
export function logScale(values: () => number[], W: number, low = 0.8): Scale {
  const span = createMemo(() => { const v = values().filter(x => x > 0); return [Math.log10(Math.max(100, Math.min(...v, 1e9) * low)), Math.log10(Math.max(1000, ...v) * 1.15)]; });
  const marks = createMemo(() => { const out: number[] = []; for (let e = Math.ceil(span()[0]); e <= span()[1]; e++) out.push(10 ** e); const step = Math.ceil(84 / ((W - 12) / (span()[1] - span()[0]))); return out.filter((_, i) => (out.length - 1 - i) % step === 0); });
  return { W, marks, X: us => 6 + (Math.log10(Math.max(us, 10 ** span()[0])) - span()[0]) / (span()[1] - span()[0]) * (W - 12) };
}
export const Axis = (p: { s: Scale }) => <svg width={p.s.W} height="14"><For each={p.s.marks()}>{v => <text x={p.s.X(v)} y="11" class="axis" text-anchor={p.s.X(v) > p.s.W - 30 ? 'end' : p.s.X(v) < 20 ? 'start' : 'middle'}>{ms(v)}</text>}</For></svg>;
/** p50 above as small dots, p95 below as large ones. With one value there is one pair. */
export function Dots(p: { s: Scale; p50?: [number, number]; p95: [number, number] }) {
  const One = (q: { v: [number, number]; y: number; r: number }) => <>
    <Show when={Math.abs(p.s.X(q.v[0]) - p.s.X(q.v[1])) > 1}><line x1={p.s.X(q.v[0])} x2={p.s.X(q.v[1])} y1={q.y} y2={q.y} stroke={q.v[1] > q.v[0] ? P().bad : P().busy} stroke-width="3" /></Show>
    <Show when={q.v[0] > 0}><circle cx={p.s.X(q.v[0])} cy={q.y} r={q.r} fill={P().panel} stroke={P().subtle} stroke-width="1.75" /></Show><Show when={q.v[1] >= 0}><circle cx={p.s.X(q.v[1])} cy={q.y} r={q.r} fill={q.v[1] > q.v[0] * 1.005 && q.v[0] > 0 ? P().bad : P().ink} /></Show></>;
  return <svg width={p.s.W} height="28"><For each={p.s.marks()}>{v => <line x1={p.s.X(v)} x2={p.s.X(v)} y1="0" y2="28" stroke={P().grid} />}</For><Show when={p.p50} fallback={<One v={p.p95} y={14} r={4.5} />}>{v => <><One v={v()} y={8} r={3} /><One v={p.p95} y={20} r={4.5} /></>}</Show></svg>;
}
export const DotsKey = (p: { from: string; to: string }) => <span><svg width="34" height="10"><circle cx="5" cy="5" r="3.5" fill={P().panel} stroke={P().subtle} stroke-width="1.75" /><line x1="9" x2="26" y1="5" y2="5" stroke={P().busy} stroke-width="3" /><circle cx="29" cy="5" r="4" fill={P().ink} /></svg>{p.from}, {p.to}: the small dots are p50, the large are p95</span>;
