import { createEffect, createMemo, createRoot, createSignal, For, on, Show } from 'solid-js';
import type { Id } from '../../../src/recording.ts';
import { extra } from '../events.ts';
import { Picture, type PRow } from '../picture.tsx';
import { blocks, mixed, whole } from '../request.ts';
import { Chevron } from './Request.tsx';
import { useWidth } from './Code.tsx';
import { a, cohortOf, count, data, elapsed, many, ms, named, noun, pct, quantile, S, slowest, type Kind } from '../data.ts';
import { CAUSE_TEXT, type Cause, type CohortRow } from '../../../src/engine/index.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { CauseBar, Dot, Head, hideTip, openRoot, Parts, RootRow, Some, tip } from '../ui.tsx';

/** Kinds with enough roots for a comparison. */
export const comparable = () => S.kinds().filter(k => (S.scope().kind === undefined || k.name === S.scope().kind) && k.ids.length - k.open - k.failed >= 40);
const chosen = () => { const k = S.kinds(), c = at('c') ?? S.scope().kind; return k.find(x => x.name === c) ?? comparable().sort((x, y) => (y.p95 - y.p50) * y.ids.length - (x.p95 - x.p50)* x.ids.length)[0] ?? spreads()[0]?.k ?? k[0]; };
const C = (() => { let m: (() => ReturnType<typeof cohortOf> | undefined) | undefined; return () => (m ??= createRoot(() => createMemo(() => { const k = chosen(); return k && cohortOf(k.name, k.ids); })))(); })();
/** Kinds that ran more than once, but too few times for a slow 5%: the slowest of each beside the one in the middle, and what the difference is made of. */
const spreads = () => S.kinds().filter(k => S.scope().kind === undefined || k.name === S.scope().kind).flatMap(k => {
  const l = slowest(finished(k.ids)); if (l.length < 2 || l.length >= 40) return [];
  const slow = l[0], mid = l[l.length >> 1], A = whole(slow).totals, B = whole(mid).totals, by = [...new Set([...Object.keys(A), ...Object.keys(B)] as Cause[])].map(c => [c, (A[c] ?? 0) - (B[c] ?? 0)] as const).filter(x => x[1] > 0).sort((x, y) => y[1] - x[1]);
  return [{ k, n: l.length, slow, mid, gap: elapsed(slow) - elapsed(mid), by }];
}).sort((x, y) => y.gap - x.gap);
const signed = (us: number) => `${us >= 0 ? '+' : '−'}${ms(Math.abs(us))}`;

/** The normal request that is most like a slow one: in the middle fifth, then the most equal facts, then the nearest in time. */
const plain = (k: string) => k !== 'url' && k !== 'status';
export function nearest(slow: Id, mid: Id[]): { i: Id; same: string[]; not: string[] } | undefined {
  const R = data.rec.roots, A = R[slow].attrs ?? {}, keys = Object.keys(A).filter(plain); let best: { i: Id; n: number; d: number } | undefined;
  for (const i of mid) { if (i === slow) continue; const B = R[i].attrs ?? {}, n = keys.filter(k => B[k] === A[k]).length, d = Math.abs(R[i].t0 - R[slow].t0); if (!best || n > best.n || (n === best.n && d < best.d)) best = { i, n, d }; }
  if (!best) return undefined; const B = R[best.i].attrs ?? {}, say = (k: string) => `${k} = ${A[k]}`;
  return { i: best.i, same: keys.filter(k => B[k] === A[k]).map(say), not: keys.filter(k => B[k] !== A[k]).map(k => `${k} = ${A[k]}, not ${B[k] ?? 'set'}`) };
}
const inCause = () => { const c = at('s'); return at('v') === 'slow' && c?.startsWith('c:') ? c.slice(2) as Cause : undefined; };
/** The slow ones in the order that the pair steps through: by the chosen cause, else by time. */
const ordered = () => { const c = C(); if (!c) return []; const w = inCause(), l = c.enough ? c.slow : slowest(finished(chosen()!.ids)); return w ? [...l].sort((x, y) => (a.ledger(y).totals[w] ?? 0) - (a.ledger(x).totals[w] ?? 0)) : slowest(l); };
const finished = (ids: Id[]) => ids.filter(i => data.rec.roots[i].t1 >= 0 && !data.rec.roots[i].failed);
extra.push(() => { if (at('v') !== 'slow' || !C()) return; const w = inCause(), c = C()!; if (!c.enough) return { ids: chosen()!.ids, what: chosen()!.name }; return { ids: w ? c.slow.filter(i => (a.ledger(i).totals[w] ?? 0) > elapsed(i) * 0.05) : c.slow, what: w ? `the slow ones with ${CAUSE_TEXT[w]}` : `the slow 5% of ${c.name}` }; });

export default function Slow() {
  const c = C, k = createMemo(chosen), rows = createMemo(() => (c()?.rows ?? []).filter(r => Math.abs(r.diff) >= Math.max(1, (c()!.gap || 1) * 0.004)));
  type Sub = { who: string; cause?: Cause; mid?: number; slow?: number; diff: number };
  /** What a cause was made of in the requests that answered. */
  const subs = (r: CohortRow): Sub[] => { const least = Math.max(1, Math.abs(r.diff) * 0.04), l: Sub[] = r.inside.filter(q => Math.abs(q.diff) >= least).slice(0, 5).map(q => ({ who: q.who, cause: q.cause as Cause, mid: q.middle, slow: q.slow, diff: q.diff })); if (!r.inside.length) return []; if (Math.abs(r.transit) >= least) l.push({ who: 'between the two processes', diff: r.transit }); const rest = r.diff - l.reduce((s, q) => s + q.diff, 0); if (Math.abs(rest) >= least) l.push({ who: 'calls that nothing recorded answered', diff: rest }); return l; };
  const rest = createMemo(() => (c()?.gap ?? 0) - rows().reduce((s, r) => s + r.diff, 0)), max = () => Math.max(...rows().map(r => Math.max(Math.abs(r.diff), Math.abs(r.range[0]), Math.abs(r.range[1]))), 1), min = () => Math.min(0, ...rows().map(r => Math.min(r.diff, r.range[0])));
  const W = 300, x = (v: number) => (v - min()) / (max() - min() || 1) * W + 1, X = useWidth();
  const facts = createMemo(() => (c()?.lift ?? []).filter(l => l.lift >= 1.5 && l.slow >= 0.15 && l.attr !== 'url').slice(0, 6));
  const Diff = (p: { d: number; cause?: Cause; range?: [number, number]; h: number }) => <svg width={W + 8} height="22"><line x1={x(0)} x2={x(0)} y1="0" y2="22" stroke={P().strong} /><rect x={Math.min(x(0), x(p.d))} width={Math.max(1, Math.abs(x(p.d) - x(0)))} y={11 - p.h / 2} height={p.h} rx="2" fill={p.cause ? colorOf(p.cause) : P().busy} /><Show when={p.range}>{r => <path d={`M${x(r()[0])} 11H${x(r()[1])}m0 -3v6M${x(r()[0])} 8v6`} stroke={P().ink} stroke-opacity=".6" fill="none" />}</Show></svg>;
  const few = () => finished(k()?.ids ?? []);
  const n = (q: Kind) => q.ids.length - q.open - q.failed, once_ = createMemo(() => S.kinds().filter(q => n(q) < 2 && q !== k()));
  const groups = createMemo(() => [{ t: 'Kind', l: S.kinds().filter(q => n(q) >= 40) }, { t: 'Under 40, too few for a slow 5%', l: S.kinds().filter(q => n(q) < 40 && (n(q) > 1 || q === k())) }].filter(g => g.l.length));
  const none = createMemo(() => !comparable().length), most = createMemo(() => none() ? spreads() : []);
  /** No kind ran often enough: one table in place of a list of kinds that lead nowhere. */
  const Few = () => <div class="sl" ref={X.ref}><p class="lead"><Show when={most().length} fallback={<>{S.kinds().length === 1 ? <><b>{S.kinds()[0].name}</b> ran</> : 'Each kind ran'} once, so there is nothing to compare. <button class="link lk" onClick={() => go({ v: 'request', s: undefined })}>The {noun(1)} view</button> shows where the time went.</>}>No kind ran 40 times here, so there is no slow 5% to compare. {most().length === 1 ? 'One ran more than once' : `${most().length} ran more than once`}: this is the slowest of each, beside the one in the middle.</Show></p>
    <Show when={most().length}><div class="spreads"><div class="kh"><span>Kind</span><span class="r">Ran</span><span class="r">Middle</span><span class="r">Slowest</span><span class="r">Difference</span><span>What the slowest had more of</span></div>
      <Some of={most()} most={8} word="kinds">{q => <button class="row spr" classList={{ on: k()?.name === q.k.name }} aria-pressed={k()?.name === q.k.name} onClick={() => go({ c: q.k.name, s: undefined })} onDblClick={() => openRoot(q.slow)}><span class="cut">{q.k.name}</span><span class="num r sub">{count(q.n)}</span><span class="num r">{ms(elapsed(q.mid))}</span><span class="num r">{ms(elapsed(q.slow))}</span><span class="num r strong">{signed(q.gap)}</span><span class="sprw"><CauseBar totals={Object.fromEntries(q.by)} of={Math.max(1, most()[0].by.reduce((s, x) => s + x[1], 0))} h={10} /><span class="cut sub">{q.by[0] ? `${CAUSE_TEXT[q.by[0][0]]} ${signed(q.by[0][1])}` : ''}</span></span></button>}</Some></div>
      <Pair width={Math.min(X.w(), 1500)} /></Show></div>;
  return <Show when={!none()} fallback={<div class="slow lone"><Few /></div>}><div class="slow"><aside class="pick"><For each={groups()}>{g => <><div class="hd">{g.t}</div><For each={g.l}>{q => { const n = () => q.ids.length - q.open - q.failed; return <button class="row pk" classList={{ on: k()?.name === q.name, few: n() < 40 }} aria-pressed={k()?.name === q.name} onClick={() => go({ c: q.name, s: undefined })} onDblClick={() => openRoot(slowest(q.ids)[0])}><span class="cut">{q.name}</span><span class="num sub">{count(n())}</span></button>; }}</For></>}</For><Show when={once_().length}><p class="hd">{many(once_().length, 'kind')} ran once: nothing to compare.</p></Show></aside>
    <Show when={k() && c()} fallback={<p class="empty">No {noun()} here.</p>}><div class="sl" ref={X.ref}>
      <Show when={c()!.enough} fallback={<p class="lead"><Show when={few().length > 1} fallback={<><b>{k()!.name}</b> ran {few().length ? 'once' : 'and did not finish'}, so there is nothing to compare it with.</>}><b>{k()!.name}</b> has {many(few().length, `finished ${noun(1)}`)} here, too few for a slow 5%: that needs 40.</Show></p>}>
        <p class="lead">The slowest 5% of <b>{k()!.name}</b> take <b class="num">{ms(c()!.slowMean)}</b>. The middle takes <b class="num">{ms(c()!.midMean)}</b>. <Show when={rows()[0]}>{r => { const q = () => subs(r()).find(q => q.cause); return <>Most of the gap is {CAUSE_TEXT[r().cause as Cause]}: <b class="num">{signed(r().diff)}</b><Show when={q() && q()!.diff > r().diff * 0.3}>, and <b class="num">{signed(q()!.diff)}</b> of that is {CAUSE_TEXT[q()!.cause!]} in {q()!.who}</Show>.</>; }}</Show></p>
        <p class="sub groups">Slow: the {count(c()!.slow.length)} longest. Middle: {count(c()!.mid.length)} from the 40th to the 60th percentile. Each number is a mean.</p>
        <div class="gap-table"><div class="kh"><span>Cause</span><span class="r">Middle</span><span class="r">Slow</span><span class="r">Difference</span><span>Sums to {signed(c()!.gap)}</span><span>Because of</span></div>
          <For each={rows()}>{r => { const cause = r.cause as Cause; return <><button class="row gaprow" classList={{ on: at('s') === `c:${r.cause}` }} aria-pressed={at('s') === `c:${r.cause}`} onClick={() => go({ s: at('s') === `c:${r.cause}` ? undefined : `c:${r.cause}` })} onDblClick={() => openRoot([...c()!.slow].sort((x, y) => (a.ledger(y).totals[cause] ?? 0) - (a.ledger(x).totals[cause] ?? 0))[0])} onPointerMove={e => tip(e, () => <><b>{signed(r.diff)}</b><div>95% range {signed(r.range[0])} to {signed(r.range[1])}, from resampling.</div><div>In {pct(r.spread)} of the slow ones this cause alone is longer than a middle {noun(1)}.</div></>, 260)} onPointerLeave={hideTip}>
            <span class="name"><Dot c={cause} />{CAUSE_TEXT[cause]}</span><span class="num r">{ms(r.mid)}</span><span class="num r">{ms(r.slow)}</span><span class="num r strong">{signed(r.diff)}</span><Diff d={r.diff} cause={cause} range={r.range} h={14} />
            <span class="cut sub">{r.culprits.filter(q => q.diff > 0 && q.culprit).slice(0, 2).map(q => `${named(q.culprit)} ${signed(q.diff)}`).join(', ')}</span></button>
            <For each={subs(r)}>{q => <div class="gaprow inrow"><span class="name">{q.cause ? <><Dot c={q.cause} />{CAUSE_TEXT[q.cause]}</> : <><i class="dot none" />{q.who}</>}</span><span class="num r">{q.mid === undefined ? '' : ms(q.mid)}</span><span class="num r">{q.slow === undefined ? '' : ms(q.slow)}</span><span class="num r">{signed(q.diff)}</span><Diff d={q.diff} cause={q.cause} h={6} /><span class="cut sub">{q.cause ? `in ${q.who}` : ''}</span></div>}</For></>; }}</For>
          <Show when={Math.abs(rest()) >= 1}><div class="gaprow sub"><span class="name"><i class="dot none" />Smaller causes</span><span /><span /><span class="num r">{signed(rest())}</span><span /><span /></div></Show></div></Show>
      <Pair width={Math.min(X.w(), 1500)} />
      <Show when={few().length >= 8}><div class="two"><section><Head t="All of them" sub="share that took this long or less" /><Ecdf ids={k()!.ids} slow={c()!.enough ? c()!.slow : []} /></section>
          <Show when={c()!.enough}><section><Head t="What the slow ones share" n={facts().length} sub="facts from note() and the runtime" /><Show when={facts().length} fallback={<p class="sub">No recorded fact is more common in the slow ones. Add one with <span class="mono">note({'{'} cache: 'miss' {'}'})</span> from the SDK.</p>}>
            <For each={facts()}>{f => <div class="lift"><span class="mono cut">{f.attr} = {f.value}</span><span class="num sub">{pct(f.slow)} of slow, {pct(f.all)} of all</span><span class="pair"><i style={{ width: `${f.slow * 100}%`, background: P().ink }} /><i style={{ width: `${f.all * 100}%`, background: P().busy }} /></span></div>}</For></Show></section></Show></div></Show>
      </div></Show></div></Show>;
}
/** One slow request over the normal one that is most like it, from the same start. */
function Pair(p: { width: number }) {
  const [n, setN] = createSignal(0), list = createMemo(ordered); createEffect(on(list, () => setN(0), { defer: true }));
  const slow = () => list()[Math.min(n(), list().length - 1)], twin = createMemo(() => { const c = C(); if (slow() === undefined || !c) return undefined; if (c.enough) return nearest(slow(), c.mid); const l = slowest(finished(chosen()!.ids)); return l.length > 1 ? { i: l[l.length >> 1], same: [], not: [] } : undefined; });
  const few = () => !C()?.enough;
  const rows = createMemo((): PRow[] => { const s = slow(); if (s === undefined) return []; const T = data.rec.roots[s].t0, win = elapsed(s) || 1; return [s, ...(twin() && twin()!.i !== s ? [twin()!.i] : [])].map((i, q) => { const d = data.rec.roots[i].t0 - T, L = whole(i); return { label: q ? few() ? 'Middle' : 'Normal' : few() ? 'Slowest' : 'Slow', sub: `#${i}`, root: i, strong: true, value: ms(elapsed(i)), bars: blocks(L, win / 220).map(b => ({ t0: b.t0 - d, t1: b.t1 - d, color: colorOf(b.cause), est: b.est * 2 > b.t1 - b.t0, text: CAUSE_TEXT[b.cause], parts: mixed(b) ? b.totals : undefined, tip: () => <><b>{CAUSE_TEXT[b.cause]} <span class="right">{ms(b.t1 - b.t0)}</span></b><Show when={mixed(b)}><Parts totals={b.totals} /></Show><Show when={b.at !== i}><div>In {data.rec.roots[b.at].name} #{b.at}</div></Show><Show when={b.root >= 0 && b.root !== i}><div>Because of {data.rec.roots[b.root].name} #{b.root}</div></Show></> })) }; }); });
  /** Where the difference of these two went. */
  const gap = createMemo(() => { const s = slow(), t = twin(); if (s === undefined || !t || t.i === s) return []; const A = whole(s).totals, B = whole(t.i).totals; return [...new Set([...Object.keys(A), ...Object.keys(B)] as Cause[])].map(c => [c, (A[c] ?? 0) - (B[c] ?? 0)] as const).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, 4).filter(x => Math.abs(x[1]) > 100); });
  return <Show when={slow() !== undefined}><section class="pairs"><Head t={!twin() ? 'Where its time went' : few() ? 'The slowest, beside the one in the middle' : 'One slow, beside a normal one'} sub="their calls are opened"><span class="grow" /><Show when={!few()}><span class="sub num">{count(n() + 1)} of {count(list().length)}</span><button class="icon" aria-label="Previous slow one" disabled={n() <= 0} onClick={() => setN(n() - 1)}><Chevron d="left" /></button><button class="icon" aria-label="Next slow one" disabled={n() >= list().length - 1} onClick={() => setN(n() + 1)}><Chevron d="right" /></button></Show></Head>
    <Picture win={[data.rec.roots[slow()].t0, data.rec.roots[slow()].t0 + elapsed(slow())]} width={p.width} left={130} rows={rows()} keep={2} label="A slow one and a normal one from the same start" />
    <p class="sub pairnote"><Show when={gap().length}>Here the difference is <For each={gap()}>{([c, us], i) => <>{i() ? ', ' : ''}<Dot c={c} /> {CAUSE_TEXT[c]} <b class="num">{signed(us)}</b></>}</For>. </Show><Show when={twin()?.same.length}>Same: {twin()!.same.slice(0, 3).join(', ')}. </Show><Show when={twin()?.not.length}>Not the same: {twin()!.not.slice(0, 2).join(', ')}.</Show></p></section></Show>;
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
  return <><Curves lines={[{ v: v(), color: P().ink, name: 'All' }]} from={p.slow.length ? Math.min(...p.slow.map(elapsed)) : undefined} /><div class="sub">p50 {ms(quantile(v(), 0.5))}, p95 {ms(quantile(v(), 0.95))}.{p.slow.length ? ' The tinted part is the slow 5%.' : ''}</div></>;
}
export function SlowStart() {
  const c = C, kindIds = () => S.kinds().find(k => k.name === c()?.name)?.ids ?? []; return <Show when={c()} fallback={<p class="sub">No {noun()} here.</p>}><div class="kick">{c()!.enough ? 'The slow 5%' : 'All of this kind'}</div><h3>{c()!.enough ? `${many(c()!.slow.length, noun(1))} of ${c()!.name} took ${ms(Math.min(...c()!.slow.map(elapsed)))} or more.` : c()!.name}</h3><Show when={c()!.enough}><p class="sub">Choose a cause to rank them by it.</p></Show><Some of={slowest(c()!.enough ? c()!.slow : kindIds())} most={14}>{i => <RootRow i={i} max={elapsed(slowest(c()!.enough ? c()!.slow : kindIds())[0])} more={{ f: undefined }} />}</Some></Show>;
}
export function CauseInfo(p: { c: Cause }) {
  const c = C, row = () => c()?.rows.find(r => r.cause === p.c), of = (i: number) => a.ledger(i).totals[p.c] ?? 0, list = createMemo(() => [...(c()?.slow ?? [])].sort((x, y) => of(y) - of(x)));
  return <Show when={row()} fallback={<SlowStart />}>{r => <><div class="kick"><Dot c={p.c} />{CAUSE_TEXT[p.c]}</div><h3>The slow ones have {signed(r().diff)} of it.</h3>
    <dl class="kv2"><dt>Slow</dt><dd class="num">{ms(r().slow)} each</dd><dt>Middle</dt><dd class="num">{ms(r().mid)} each</dd><dt>Range</dt><dd class="num">{signed(r().range[0])} to {signed(r().range[1])}</dd></dl>
    <Show when={r().culprits.some(q => q.culprit)}><Head t="Because of" /><Some of={r().culprits.filter(q => q.culprit && Math.abs(q.diff) > 1)} most={6}>{q => <div class="line"><span class="cut">{named(q.culprit)}</span><span class="grow" /><span class="num">{signed(q.diff)}</span></div>}</Some></Show>
    <Head t={`The slow ${noun()}, by this cause`} n={list().length} /><Some of={list()} most={12}>{i => <RootRow i={i} max={Math.max(...list().map(elapsed))} value={of(i)} more={{ f: undefined }} />}</Some></>}</Show>;
}
