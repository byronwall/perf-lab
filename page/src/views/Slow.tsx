import { createMemo, createRoot, For, Show } from 'solid-js';
import { a, cohortOf, count, data, elapsed, many, ms, noun, pct, quantile, S, slowest } from '../data.ts';
import { CAUSE_TEXT, type Cause } from '../../../src/engine/index.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { Dot, Head, hideTip, RootRow, Some, ticks, tip } from '../ui.tsx';

/** Kinds with enough roots for a comparison. */
export const comparable = () => S.kinds().filter(k => (S.scope().kind === undefined || k.name === S.scope().kind) && k.ids.length - k.open - k.failed >= 40);
const chosen = () => { const k = S.kinds(), c = at('c') ?? S.scope().kind; return k.find(x => x.name === c) ?? comparable().sort((x, y) => (y.p95 - y.p50) * y.ids.length - (x.p95 - x.p50) * x.ids.length)[0] ?? k[0]; };
const C = (() => { let m: (() => ReturnType<typeof cohortOf> | undefined) | undefined; return () => (m ??= createRoot(() => createMemo(() => { const k = chosen(); return k && cohortOf(k.name, k.ids); })))(); })();
const signed = (us: number) => `${us >= 0 ? '+' : '−'}${ms(Math.abs(us))}`;

export default function Slow() {
  const c = C, k = createMemo(chosen), rows = createMemo(() => (c()?.rows ?? []).filter(r => Math.abs(r.diff) >= Math.max(1, (c()!.gap || 1) * 0.004)));
  const rest = createMemo(() => (c()?.gap ?? 0) - rows().reduce((s, r) => s + r.diff, 0)), max = () => Math.max(...rows().map(r => Math.max(Math.abs(r.diff), Math.abs(r.range[0]), Math.abs(r.range[1]))), 1), min = () => Math.min(0, ...rows().map(r => Math.min(r.diff, r.range[0])));
  const W = 300, x = (v: number) => (v - min()) / (max() - min() || 1) * W;
  const facts = createMemo(() => (c()?.lift ?? []).filter(l => l.lift >= 1.5 && l.slow >= 0.15 && l.attr !== 'url').slice(0, 6));
  return <div class="slow"><aside class="pick"><div class="hd">Kind</div><For each={S.kinds()}>{q => { const n = () => q.ids.length - q.open - q.failed; return <button class="row pk" classList={{ on: k()?.name === q.name, few: n() < 40 }} aria-pressed={k()?.name === q.name} onClick={() => go({ c: q.name, s: undefined })}><span class="cut">{q.name}</span><span class="num sub">{count(n())}</span></button>; }}</For></aside>
    <Show when={k() && c()} fallback={<p class="empty">No {noun()} here.</p>}><div class="sl">
      <Show when={c()!.enough} fallback={<><p class="lead"><b>{k()!.name}</b> has {many(c()!.n, `finished ${noun(1)}`)} here. A comparison needs 40.</p><Head t="Its slowest" /><For each={c()!.slowest}>{i => <RootRow i={i} max={elapsed(c()!.slowest[0])} />}</For></>}>
        <p class="lead">The slowest 5% of <b>{k()!.name}</b> take <b class="num">{ms(c()!.slowMean)}</b>. The middle takes <b class="num">{ms(c()!.midMean)}</b>. <Show when={rows()[0]}>Most of the gap is {CAUSE_TEXT[rows()[0].cause as Cause]}: <b class="num">{signed(rows()[0].diff)}</b>.</Show></p>
        <div class="gap-table"><div class="kh"><span>Cause</span><span class="r">Middle</span><span class="r">Slow</span><span class="r">Difference</span><span>Sums to {signed(c()!.gap)}</span><span>Because of</span></div>
          <For each={rows()}>{r => { const cause = r.cause as Cause; return <button class="row gaprow" classList={{ on: at('s') === `c:${r.cause}` }} aria-pressed={at('s') === `c:${r.cause}`} onClick={() => go({ s: `c:${r.cause}` })}>
            <span class="name"><Dot c={cause} />{CAUSE_TEXT[cause]}</span><span class="num r">{ms(r.mid)}</span><span class="num r">{ms(r.slow)}</span><span class="num r strong">{signed(r.diff)}</span>
            <svg width={W + 8} height="22" onPointerMove={e => tip(e, () => <><b>{signed(r.diff)}</b><div>95% range {signed(r.range[0])} to {signed(r.range[1])}, from resampling.</div><div>In {pct(r.spread)} of the slow ones this cause alone is longer than a middle {noun(1)}.</div></>, 260)} onPointerLeave={hideTip}><line x1={x(0) + 1} x2={x(0) + 1} y1="0" y2="22" stroke={P().strong} /><rect x={Math.min(x(0), x(r.diff)) + 1} width={Math.max(1, Math.abs(x(r.diff) - x(0)))} y="4" height="14" rx="2" fill={colorOf(cause)} /><path d={`M${x(r.range[0]) + 1} 11H${x(r.range[1]) + 1}m0 -3v6M${x(r.range[0]) + 1} 8v6`} stroke={P().ink} stroke-opacity=".6" fill="none" /></svg>
            <span class="cut sub">{r.culprits.filter(q => q.diff > 0 && q.culprit).slice(0, 2).map(q => `${q.culprit} ${signed(q.diff)}`).join(', ')}</span></button>; }}</For>
          <Show when={Math.abs(rest()) >= 1}><div class="gaprow sub"><span class="name"><i class="dot none" />Smaller causes</span><span /><span /><span class="num r">{signed(rest())}</span><span /><span /></div></Show></div>
        <div class="two"><section><Head t="All of them" sub="share that took this long or less" /><Ecdf ids={k()!.ids} slow={c()!.slow} /></section>
          <section><Head t="What the slow ones share" n={facts().length} sub="facts from note() and the runtime" /><Show when={facts().length} fallback={<p class="sub">No recorded fact is more common in the slow ones. Add one with <span class="mono">note({'{'} cache: 'miss' {'}'})</span> from the SDK.</p>}>
            <For each={facts()}>{f => <div class="lift"><span class="mono cut">{f.attr} = {f.value}</span><span class="num sub">{pct(f.slow)} of slow, {pct(f.all)} of all</span><span class="pair"><i style={{ width: `${f.slow * 100}%`, background: P().ink }} /><i style={{ width: `${f.all * 100}%`, background: P().busy }} /></span></div>}</For></Show></section></div>
      </Show></div></Show></div>;
}
export type Line = { v: number[]; color: string; name: string; dash?: string };
/** The share of roots at or below each time. */
export function Curves(p: { lines: Line[]; w?: number; h?: number; from?: number }) {
  const W = () => p.w ?? 520, H = () => p.h ?? 210, L = 40, B = 22, T = 8, R = 16;
  const lo = createMemo(() => Math.log10(Math.max(10, Math.min(...p.lines.map(l => l.v[0] ?? Infinity))) * 0.92)), hi = createMemo(() => Math.log10(Math.max(100, ...p.lines.map(l => l.v[l.v.length - 1] ?? 0)) * 1.06));
  const x = (us: number) => L + (Math.log10(Math.max(10, us)) - lo()) / (hi() - lo() || 1) * (W() - L - R), y = (s: number) => T + (1 - s) * (H() - T - B);
  const path = (v: number[]) => { let d = `M${x(v[0])} ${y(0)}`; const n = v.length, step = Math.max(1, Math.floor(n / 400)); for (let i = 0; i < n; i += step) d += `H${x(v[i]).toFixed(1)}V${y((Math.min(n, i + step)) / n).toFixed(1)}`; return d + `H${W() - R}`; };
  const marks = () => { const out: number[] = []; for (let e = Math.floor(lo()); e <= hi(); e++) for (const k of [1, 2, 5]) { const v = k * 10 ** e; if (Math.log10(v) >= lo() && Math.log10(v) <= hi()) out.push(v); } return out.length > (W() - L) / 62 ? out.filter(v => /^[15]/.test(String(v))) : out; };
  return <svg class="curves" width={W()} height={H()} onPointerMove={e => { const r = e.currentTarget.getBoundingClientRect(), us = 10 ** (lo() + (e.clientX - r.left - L) / (W() - L - R) * (hi() - lo())); if (e.clientX - r.left < L) return hideTip(); tip(e, () => <><b>Within {ms(us)}</b><div class="kv"><For each={p.lines}>{l => <><span>{l.name}</span><span>{pct(l.v.filter(v => v <= us).length / (l.v.length || 1))}</span></>}</For></div></>, 190); }} onPointerLeave={hideTip}>
    <For each={[0, 0.5, 0.95]}>{s => <><line x1={L} x2={W() - R} y1={y(s)} y2={y(s)} stroke={P().line} /><text x={L - 6} y={y(s)} class="axis" text-anchor="end" dominant-baseline="middle">{s === 0 ? '0%' : s === 0.5 ? 'p50' : 'p95'}</text></>}</For>
    <For each={marks()}>{v => <text x={x(v)} y={H() - 6} class="axis" text-anchor="middle">{ms(v)}</text>}</For>
    <Show when={p.from !== undefined}><rect x={x(p.from!)} width={Math.max(0, W() - R - x(p.from!))} y={T} height={H() - T - B} fill={P().accent} fill-opacity=".08" /></Show>
    <For each={p.lines.filter(l => l.v.length)}>{l => <><path d={path(l.v)} fill="none" stroke={l.color} stroke-width="2" stroke-dasharray={l.dash} /><For each={[0.5, 0.95]}>{s => <circle cx={x(quantile(l.v, s))} cy={y(s)} r="4" fill={P().panel} stroke={l.color} stroke-width="2" />}</For></>}</For>
  </svg>;
}
function Ecdf(p: { ids: number[]; slow: number[] }) {
  const v = createMemo(() => p.ids.filter(i => data.rec.roots[i].t1 >= 0 && !data.rec.roots[i].failed).map(elapsed).sort((x, y) => x - y));
  return <><Curves lines={[{ v: v(), color: P().ink, name: 'All' }]} from={Math.min(...p.slow.map(elapsed))} /><div class="sub">p50 {ms(quantile(v(), 0.5))}, p95 {ms(quantile(v(), 0.95))}. The tinted part is the slow 5%.</div></>;
}
export function SlowStart() {
  const c = C; return <Show when={c()} fallback={<p class="sub">No {noun()} here.</p>}><div class="kick">{c()!.enough ? 'The slow 5%' : 'The slowest'}</div><h3>{c()!.enough ? `${many(c()!.slow.length, noun(1))} of ${c()!.name} took ${ms(Math.min(...c()!.slow.map(elapsed)))} or more.` : c()!.name}</h3><p class="sub">Choose a cause to rank them by it.</p><Some of={slowest(c()!.enough ? c()!.slow : c()!.slowest)} most={14}>{i => <RootRow i={i} max={elapsed(slowest(c()!.enough ? c()!.slow : c()!.slowest)[0])} more={{ f: undefined }} />}</Some></Show>;
}
export function CauseInfo(p: { c: Cause }) {
  const c = C, row = () => c()?.rows.find(r => r.cause === p.c), of = (i: number) => a.ledger(i).totals[p.c] ?? 0, list = createMemo(() => [...(c()?.slow ?? [])].sort((x, y) => of(y) - of(x)));
  return <Show when={row()} fallback={<SlowStart />}>{r => <><div class="kick"><Dot c={p.c} />{CAUSE_TEXT[p.c]}</div><h3>The slow ones have {signed(r().diff)} of it.</h3>
    <dl class="kv2"><dt>Slow</dt><dd class="num">{ms(r().slow)} each</dd><dt>Middle</dt><dd class="num">{ms(r().mid)} each</dd><dt>Range</dt><dd class="num">{signed(r().range[0])} to {signed(r().range[1])}</dd></dl>
    <Show when={r().culprits.some(q => q.culprit)}><Head t="Because of" /><Some of={r().culprits.filter(q => q.culprit && Math.abs(q.diff) > 1)} most={6}>{q => <div class="line"><span class="cut">{q.culprit}</span><span class="grow" /><span class="num">{signed(q.diff)}</span></div>}</Some></Show>
    <Head t={`The slow ${noun()}, by this cause`} n={list().length} /><Some of={list()} most={12}>{i => <RootRow i={i} max={Math.max(...list().map(elapsed))} value={of(i)} more={{ f: undefined }} />}</Some></>}</Show>;
}
export { ticks };
