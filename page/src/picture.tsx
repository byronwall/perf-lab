/** Bars of time on one axis, one row for each request or run. Findings, Who and Slow all draw with it. */
import { createMemo, For, Show, type JSX } from 'solid-js';
import { CAUSE_TEXT, type Cause, type Deep, type Seg } from '../../src/engine/index.ts';
import type { Id } from '../../src/recording.ts';
import { a, count, data, ms, noun } from './data.ts';
import { lane } from './request.ts';
import { bareName, mixed, whoRan, type Event } from './events.ts';
import { colorOf, inkOn, P } from './look.ts';
import { hideTip, openRoot, RootCard, ticks, tip } from './ui.tsx';

export type Bar = { t0: number; t1: number; color: string; /** The start or the end is an estimate. */ est?: boolean; pale?: boolean; text?: string; tip?: () => JSX.Element };
export type PRow = { label: string; sub?: string; root?: Id; bars: Bar[]; value?: string; strong?: boolean; head?: string };
export const fit = (t: string, w: number) => { const n = Math.floor((w - 8) / 6.1); return n < 3 ? '' : t.length <= n ? t : n < 7 ? '' : t.slice(0, n - 1) + '…'; };

/** The part of a wait that can be time in a queue: the end of the I/O is known only as an interval, or estimated. */
export const guessed = (s: Seg) => (s.est ?? 0) > 1;
/** Neighbours of one cause as one piece. What is under `least` joins the piece before it. */
export function pieces(segs: (Seg | Deep)[], t0: number, t1: number, least: number, apart?: (s: Seg) => unknown) {
  // What a piece is called: the cause that has the most of it, not the one that it starts with.
  const out: { t0: number; t1: number; cause: Cause; est: boolean; seg: Seg; sum: Map<Cause, number>; guess: number }[] = [];
  const add = (l: typeof out[number], s: Seg, us: number) => { const v = (l.sum.get(s.cause) ?? 0) + us; l.sum.set(s.cause, v); if (guessed(s)) l.guess += us; if (s.cause !== l.cause && v > (l.sum.get(l.cause) ?? 0)) { l.cause = s.cause; l.seg = s; } l.est = l.guess * 2 > l.t1 - l.t0; };
  let lo = 0, hi = segs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (segs[m].t1 <= t0) lo = m + 1; else hi = m; }
  for (; lo < segs.length && segs[lo].t0 < t1; lo++) {
    const s = segs[lo], x = Math.max(s.t0, t0), y = Math.min(s.t1, t1), l = out[out.length - 1], est = guessed(s);
    if (l && ((l.cause === s.cause && l.est === est && (!apart || apart(l.seg) === apart(s))) || y - x < least || l.t1 - l.t0 < least)) { l.t1 = y; add(l, s, y - x); } else out.push({ t0: x, t1: y, cause: s.cause, est, seg: s, sum: new Map([[s.cause, y - x]]), guess: est ? y - x : 0 });
  }
  return out;
}
export const causeBars = (segs: (Seg | Deep)[], t0: number, t1: number, least: number, pale?: (s: Seg) => boolean): Bar[] => pieces(segs, t0, t1, least, pale).map(x => ({ t0: x.t0, t1: x.t1, color: colorOf(x.cause), est: x.est, pale: pale?.(x.seg), text: CAUSE_TEXT[x.cause], tip: () => <><b>{CAUSE_TEXT[x.cause]} <span class="right">{x.est ? 'about ' : ''}{ms(x.t1 - x.t0)}</span></b><Show when={x.est}><div class="sub">Hatched: when the answer was there is an estimate.</div></Show></> }));

const ROW = 24, AXIS = 20;
export function Picture(p: { win: [number, number]; /** The time that the axis calls 0. */ zero?: number; width: number; left?: number; rows: PRow[]; /** A span to mark through all rows, and times to name. */ band?: [number, number]; marks?: { t: number; text: string }[]; /** Keep the place of this many rows. */ keep?: number; label: string }) {
  const LEFT = () => p.left ?? 200, RIGHT = 74, W = () => Math.max(120, p.width - LEFT() - RIGHT), x = (t: number) => (t - p.win[0]) / (p.win[1] - p.win[0] || 1) * W(), zero = () => p.zero ?? p.win[0];
  const rows = createMemo(() => { let y = AXIS + 2; return p.rows.map(r => { if (r.head) y += 16; const at = y; y += ROW; return { r, y: at }; }); });
  const H = () => Math.max((rows().at(-1)?.y ?? 0) + ROW, AXIS + 2 + (p.keep ?? 0) * ROW) + (p.marks?.length ? 16 : 2);
  return <svg class="picture" width={p.width} height={H()} role="img" aria-label={p.label}>
    <g transform={`translate(${LEFT()} 0)`}>
      <For each={ticks(p.win[0] - zero(), p.win[1] - zero(), W() / 95)}>{t => <><line x1={x(t + zero())} x2={x(t + zero())} y1={AXIS - 2} y2={H()} stroke={P().grid} /><text x={x(t + zero())} y={11} class="axis" text-anchor={x(t + zero()) < 16 ? 'start' : x(t + zero()) > W() - 18 ? 'end' : 'middle'}>{ms(t)}</text></>}</For>
      <Show when={p.band}>{b => <rect x={x(b()[0])} width={Math.max(1.5, x(b()[1]) - x(b()[0]))} y={AXIS} height={H() - AXIS} fill={P().blocked} fill-opacity=".08" />}</Show>
    </g>
    <For each={rows()}>{({ r, y }) => <g>
      <Show when={r.head}><text x="0" y={y - 4} class="axis">{r.head}</text></Show>
      <Show when={r.root !== undefined && r.root >= 0}><rect class="rowhit" x="0" y={y} width={p.width} height={ROW} rx="4" onPointerMove={e => tip(e, () => <RootCard i={r.root!} />, 340)} onPointerLeave={hideTip} onClick={() => openRoot(r.root!)} /></Show>
      <text x="6" y={y + ROW / 2} class="lab" classList={{ strong: r.strong }} dominant-baseline="middle">{cut(r.label, LEFT() - 14 - (r.sub ? r.sub.length * 6.2 + 8 : 0))}<Show when={r.sub}><tspan class="dim" dx="6">{r.sub}</tspan></Show></text>
      <g transform={`translate(${LEFT()} 0)`}><For each={r.bars}>{b => { const x0 = () => Math.max(0, x(b.t0)), w = () => Math.max(0.8, Math.min(W(), x(b.t1)) - x0()), h = r.strong ? 18 : 14; return <g class="mark" onPointerMove={e => b.tip && tip(e, b.tip, 260)} onPointerLeave={hideTip} onClick={() => r.root !== undefined && r.root >= 0 && openRoot(r.root)}>
        <rect x={x0()} width={Math.max(0.8, w() - (w() > 4 ? 0.8 : 0))} y={y + (ROW - h) / 2} height={h} fill={b.color} fill-opacity={b.pale ? 0.38 : 1} rx={w() > 6 ? 2 : 0} /><Show when={b.est}><rect x={x0()} width={w()} y={y + (ROW - h) / 2} height={h} fill="url(#est)" /></Show>
        <Show when={b.text && w() > 40 && fit(b.text, w())}><text x={x0() + 5} y={y + ROW / 2 + 0.5} class="on" classList={{ halo: b.est }} fill={b.est ? P().ink : b.pale ? P().muted : inkOn(b.color)} dominant-baseline="middle">{fit(b.text!, w())}</text></Show></g>; }}</For></g>
      <Show when={r.value}><text x={p.width - 4} y={y + ROW / 2} class="lab num" classList={{ strong: r.strong }} text-anchor="end" dominant-baseline="middle">{r.value}</text></Show>
    </g>}</For>
    <g transform={`translate(${LEFT()} 0)`} pointer-events="none"><For each={p.marks?.filter(m => m.t >= p.win[0] && m.t <= p.win[1])}>{m => <><line x1={x(m.t)} x2={x(m.t)} y1={AXIS} y2={H() - 13} stroke={P().ink} stroke-opacity=".5" stroke-dasharray="3 3" /><text x={x(m.t)} y={H() - 3} class="axis" text-anchor={x(m.t) > W() - 90 ? 'end' : x(m.t) < 60 ? 'start' : 'middle'}>{m.text}</text></>}</For></g>
  </svg>;
}
const cut = (t: string, w: number) => { const n = Math.floor(w / 6.5); return t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t; };

/** The rows of a blocking event: what ran or held on top, and each request that waited, by when its wait began. */
export function eventRows(e: Event, most: number): { win: [number, number]; rows: PRow[]; left: number } {
  const roots = data.rec.roots, len = e.t1 - e.t0, held = e.resource >= 0, name = (r: Id) => r < 0 ? `Code of no ${noun(1)}` : roots[r].name;
  const mine = (s: Seg) => held ? s.by.resource === e.resource : s.thread === e.thread && s.by.root === e.root && (s.cause === 'queued' || s.cause === 'self');
  const waits = (r: Id) => { let t0 = Infinity, t1 = -Infinity; for (const s of a.ledger(r).segs) if (mine(s) && s.t1 > e.t0 && s.t0 < e.t1) { t0 = Math.min(t0, s.t0); t1 = Math.max(t1, s.t1); } return { r, t0, t1 }; };
  const list = e.victims.slice(0, most).map(v => ({ ...waits(v.root), us: v.us })).filter(v => v.t1 > v.t0).sort((x, y) => x.t0 - y.t0);
  const lo = held ? Math.min(...list.map(v => v.t0)) : e.t0, hi = held ? Math.max(...list.map(v => v.t1)) : Math.max(e.t1, Math.min(e.drained, e.t1 + len)), pad = (hi - lo) * 0.09, win: [number, number] = [Math.max(0, lo - pad), hi + pad * 1.6], least = (win[1] - win[0]) / 400;
  const rows: PRow[] = [];
  if (held) {
    // Who had it, as seen by those that waited: one row for each place that it has, up to four.
    const by = new Map<Id, [number, number]>(); for (const v of list) for (const s of a.ledger(v.r).segs) if (mine(s) && s.by.root >= 0 && s.by.root !== v.r) { const h = by.get(s.by.root); if (h && s.t0 <= h[1] + len) { h[0] = Math.min(h[0], s.t0); h[1] = Math.max(h[1], s.t1); } else if (!h) by.set(s.by.root, [s.t0, s.t1]); }
    const lanes: { r: Id; t: [number, number] }[][] = []; for (const [r, t] of [...by].sort((x, y) => x[1][0] - y[1][0])) { const l = [...lanes].sort((x, y) => x.at(-1)!.t[1] - y.at(-1)!.t[1])[0]; if (lanes.length < Math.min(4, a.resources[e.resource].capacity) && (!l || l.at(-1)!.t[1] > t[0] + 50)) lanes.push([{ r, t }]); else if (l && t[1] > l.at(-1)!.t[1]) l.push({ r, t: [Math.max(t[0], l.at(-1)!.t[1]), t[1]] }); }
    lanes.forEach((l, i) => rows.push({ label: i ? '' : e.name, strong: true, bars: l.map(h => ({ t0: h.t[0], t1: h.t[1], color: P().ink, text: `${name(h.r)} #${h.r}`, tip: () => <><b>{name(h.r)} #{h.r} had it <span class="right">{ms(h.t[1] - h.t[0])}</span></b><div class="sub">As seen by the {noun()} below.</div></> })), value: i ? undefined : `size ${a.resources[e.resource].capacity}` }));
  } else rows.push({ label: bareName(e), strong: true, bars: e.node < 0 ? [{ t0: e.t0, t1: e.t1, color: P().busy, text: 'nothing recorded' }] : lane(e.thread, e.t0, e.t1, least).map(b => ({ t0: b.t0, t1: b.t1, color: b.root === e.root || !mixed(e) ? P().ink : P().busy, text: b.root < 0 ? `no ${noun(1)}` : `${name(b.root)} #${b.root}`, tip: () => <><b>{b.root < 0 ? `Code of no ${noun(1)}` : `${name(b.root)} #${b.root}`} <span class="right">{ms(b.us)}</span></b></> })), value: ms(len) });
  list.forEach((v, i) => rows.push({ label: name(v.r), sub: `#${v.r}`, root: v.r, head: i ? undefined : 'Waited', value: ms(v.us), bars: causeBars(a.ledger(v.r).segs, win[0], win[1], least, s => !mine(s)) }));
  return { win, rows, left: Math.min(230, Math.max(150, ...rows.map(r => (r.label.length + (r.sub?.length ?? 0)) * 6.6 + 24))) };
}
export function EventPicture(p: { e: Event; width: number; most?: number; keep?: number }) {
  const m = createMemo(() => eventRows(p.e, p.most ?? 14)), rest = () => p.e.victims.length - m().rows.filter(r => r.root !== undefined).length;
  return <><Picture win={m().win} zero={p.e.resource >= 0 ? m().win[0] : p.e.t0} width={p.width} left={m().left} rows={m().rows} keep={p.keep} band={p.e.resource >= 0 ? undefined : [p.e.t0, p.e.t1]} label={`${p.e.name} and what waited for it`}
      marks={p.e.resource >= 0 || p.e.drained < 0 ? [] : [{ t: p.e.drained, text: p.e.drained - p.e.t1 < 100 ? 'The queue is empty' : `Empty ${ms(p.e.drained - p.e.t1)} later` }]} />
    <Show when={rest() > 0}><p class="sub pnote">{count(rest())} more waited less.</p></Show></>;
}
export const Marks = () => <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true"><defs>
  <pattern id="est" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" x2="0" y1="0" y2="6" stroke={P().panel} stroke-width="5" stroke-opacity=".72" /></pattern></defs></svg>;
