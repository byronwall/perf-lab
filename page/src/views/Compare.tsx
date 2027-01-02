/** Two recordings side by side: each kind of event before and after on one scale, and each thing that costs time. A row shows its numbers in the inspector. Every word and number comes from the `Comparison`. */
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { count, data, ms, noun, ordered } from '../data.ts';
import { CAUSE_TEXT } from '../../../src/engine/index.ts';
import { barsOf, costOf, countsOf, endsNote, movedOf, NOTHING, partOf, sayNow, sayPair, sayWas, signed, timeOf, type Change, type Lost, type Pair } from '../../../src/compare.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { Axis, bars, logScale, Spread, type Scale } from '../dots.tsx';
import { Dot, Head, hideTip, Some, tip } from '../ui.tsx';

const C = () => data.compare!.result;
/** Loads the page again with the other recording. */
export const switchTo = (which: 'before' | 'after', open?: string) => { const h = new URLSearchParams(); if (which === 'before') h.set('d', 'before'); if (open) h.set('f', open); if (at('v') === 'off') h.set('v', 'off'); location.hash = h.toString(); location.reload(); };
export const isBefore = () => new URLSearchParams(location.hash.slice(1)).get('d') === 'before';

/** The chosen row. `w` holds the name of a kind, or `cost ` and the key of a thing that costs time. */
const LOST = 'cost ';
const chosenLost = () => { const c = at('w'); return c?.startsWith(LOST) ? C().lost.find(x => x.key === c.slice(LOST.length)) : undefined; };
const chosenKind = () => C().changes.find(x => x.name === at('w')) ?? C().changes[0];
const pick = (w: string) => go({ w }, 'replace');
/** Down and up go from row to row, and the focus is the selection. */
const keys = (e: KeyboardEvent) => { const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; if (!d) return; const l = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.cmprow')], n = l[l.indexOf(document.activeElement as HTMLElement) + d]; if (n) { e.preventDefault(); n.focus(); } };

export default function Compare() {
  const [w, setW] = createSignal(0), top = Math.max(1, ...C().changes.flatMap(x => x.mean.map(m => m ?? 0))), longest = Math.max(1, ...C().lost.flatMap(x => x.cost.map(v => v ?? 0)));
  const box = (el: HTMLElement) => { const o = new ResizeObserver(() => setW(el.clientWidth)); o.observe(el); onCleanup(() => o.disconnect()); };
  const means = () => w() >= 900, name = () => Math.round(Math.min(230, Math.max(150, w() * 0.16))), plot = () => Math.min(820, w() - 40 - name() - 164 - 28 - (means() ? 230 : 0));
  const s = createMemo(() => logScale(C().changes, Math.max(200, plot()))), cols = () => `${name()}px 164px ${s().W}px${means() ? ' 216px' : ''}`;
  return <div class="cmp" ref={box} onKeyDown={keys}>
    <div class="cmplead"><h1 class="wrap">{C().title}</h1><Show when={C().more.length}><p>{C().more.map(m => `${m}.`).join(' ')}</p></Show><Show when={C().ask}>{t => <p>{t()}</p>}</Show><p class="sub">{C().limits}</p></div>
    <p class="flagged">Machine: {C().machine}</p>
    <Show when={C().used.length}><section class="cmplost cmpused"><Head t="What the whole program used" sub="before above after" /><For each={C().used}>{u => { const top = Math.max(1, ...(u.key === 'copies' ? barsOf(C()).find(b => b.key === 'disk') ?? u : u).v.map(v => v ?? 0)); return <div class="lostrow usedrow"><span>{u.what[0].toUpperCase() + u.what.slice(1)}</span><span class="sub wrap">{u.by ?? u.note}</span>
      <span class="pairbar"><i style={{ width: `${(u.v[0] ?? 0) / top * 100}%`, background: P().busy }} /><i style={{ width: `${(u.v[1] ?? 0) / top * 100}%`, background: P().muted }} /></span><span class="num r"><span class="sub">{sayWas(u)}</span> → <b>{sayNow(u)}</b></span></div>; }}</For></section></Show>
    <section class="cmpother"><Head t="Not the same in the two recordings, beside the times" n={C().differs.length} /><Some of={C().differs} most={4}>{d => <div><span class="sub wrap">{d.what}</span><span class="wrap num">{d.text}</span></div>}</Some>
      <Show when={!C().differs.length}><p class="sub">{NOTHING[0].toUpperCase() + NOTHING.slice(1)}.</p></Show></section>
    <Show when={w() > 0}>
      <div class="cmphead" style={{ 'grid-template-columns': cols() }}><span>Kind</span><span>Median</span><Axis s={s()} /><Show when={means()}><span>Mean {noun(1)}, and calls seen for each</span></Show></div>
      <Some of={C().changes} most={8} word="kinds">{x => <button class="row cmprow kindrow" classList={{ on: !chosenLost() && chosenKind() === x }} aria-pressed={!chosenLost() && chosenKind() === x} style={{ 'grid-template-columns': cols() }} onClick={() => pick(x.name)} onFocus={() => pick(x.name)}>
        <span class="wrap"><b style={{ display: 'block', 'line-height': 1.3 }}>{x.name}</b><span class="sub num">{count(x.ran[0])} → {count(x.ran[1])}{endsNote(x) && `, ${endsNote(x)}`}</span></span>
        <span><span class="num"><span class="sub">{timeOf(x, 'p50', 0)}</span> → <b>{timeOf(x, 'p50', 1)}</b></span><br /><span class="sub num">{x.by}</span></span>
        <Plot x={x} s={s()} /><Show when={means()}><Means x={x} top={top} /></Show></button>}</Some>
      <Key />
      <Show when={C().lost.length}><section class="cmplost"><Head t="What costs time" n={C().lost.length} sub={`for each ${noun(1)} of its kind, or for each from outside when kinds share it, before above after`} />
        <Some of={C().lost} most={10}>{x => { const key = LOST + x.key; return <button class="row cmprow lostrow" classList={{ on: at('w') === key }} aria-pressed={at('w') === key} onClick={() => pick(key)} onFocus={() => pick(key)}><Dot c={x.cause} /><span class="wrap">{x.name}</span><span class="sub num">{x.by}</span>
          <span class="pairbar"><i style={{ width: `${(x.cost[0] ?? 0) / longest * 100}%`, background: P().busy }} /><i style={{ width: `${(x.cost[1] ?? 0) / longest * 100}%`, background: P().muted }} /></span><span class="num r"><span class="sub">{costOf(x, 0)}</span> → <b>{costOf(x, 1)}</b></span></button>; }}</Some></section></Show>
    </Show></div>;
}
const Plot = (p: { x: Change; s: Scale }) => {
  const over = (e: PointerEvent) => { const x = e.clientX - (e.currentTarget as Element).getBoundingClientRect().left, b = bars(p.x, p.s).find(b => x >= b.x && x < b.x + b.w); if (b) tip(e, () => <><b class="num">{ms(b.us[0])} to {ms(b.us[1])}</b><span class="num">{count(b.n[0])} before, {count(b.n[1])} after</span></>, 170); else hideTip(); };
  return <svg width={p.s.W} height="79" onPointerMove={over} onPointerLeave={hideTip}><Spread x={p.x} s={p.s} h={79} /></svg>;
};
/** The mean event as two bars of causes, before above after, and its calls. */
function Means(p: { x: Change; top: number }) {
  const Row = (q: { i: 0 | 1 }) => <Show when={p.x.mean[q.i]} fallback={<span class="meanrow" />}><span class="meanrow"><i class="cbar" style={{ width: `${p.x.mean[q.i]! / p.top * 144}px` }}><For each={ordered(Object.fromEntries(p.x.causes.map(c => [c.cause, (q.i ? c.now : c.was) ?? 0])))}>{c => <span style={{ flex: `${p.x.causes.find(k => k.cause === c)![q.i ? 'now' : 'was']} 0 0`, background: colorOf(c) }} />}</For></i><span class={`num ${q.i ? 'strong' : 'sub'}`}>{timeOf(p.x, 'mean', q.i)}</span></span></Show>;
  return <span class="means"><Row i={0} /><Row i={1} /><Show when={p.x.calls.length}><span class="sub num cmpcalls">{p.x.calls.map(sayPair).join(', ')}</span></Show></span>;
}
const Key = () => <div class="reqkey cmpkey">
  <span><svg width="22" height="14"><For each={[4, 7, 5]}>{(h, i) => <><rect x={i() * 4} y={7 - h} width="3" height={h} fill={P().busy} /><rect x={8 + i() * 4} y="7" width="3" height={h} fill={P().muted} /></>}</For></svg>Before above, after below</span>
  <span><svg width="34" height="12"><line x1="5" x2="28" y1="6" y2="6" stroke={P().muted} stroke-width="2.5" /><circle cx="5" cy="6" r="3.5" fill={P().panel} stroke={P().subtle} stroke-width="1.75" /><circle cx="29" cy="6" r="4" fill={P().ink} /></svg>The median moved</span>
  <span><svg width="6" height="12"><line x1="3" x2="3" y1="0" y2="12" stroke={P().subtle} stroke-dasharray="2 2" /></svg>95% took less</span>
  <Show when={C().pace}><span><svg width="18" height="12"><rect y="1" width="18" height="10" rx="2" fill={P().band} /></svg>Where the machine alone would put the median, an estimate</span></Show></div>;

/** The inspector: the numbers of the chosen row. */
export function CompareInfo() {
  return <Show when={chosenLost()} keyed fallback={<Show when={chosenKind()} keyed fallback={<p class="sub">Nothing ran in either one.</p>}>{x => <KindInfo x={x} />}</Show>}>{x => <LostInfo x={x} />}</Show>;
}
const Numbers = (p: { of: (Pair & { other?: boolean })[] }) => <For each={p.of}>{n => <div class="cc"><span>{n.what}</span><span class="num r sub">{sayWas(n)}</span><span class="num r">{sayNow(n)}</span><span class="r sub">{n.other ? 'differs' : ''}</span></div>}</For>;
function KindInfo(p: { x: Change }) {
  const [all, setAll] = createSignal(false), x = p.x, list = () => all() ? x.causes : movedOf(x), top = Math.max(1, ...x.causes.flatMap(k => [k.was ?? 0, k.now ?? 0])), two = (of: 'p50' | 'p95' | 'mean') => `${timeOf(x, of, 0)} → ${timeOf(x, of, 1)}`, own = x.differs.filter(d => /^(status|other addresses) /.test(d));
  return <><div class="kick">{x.by}</div><h3 class="wrap">{x.name}</h3>
    <dl class="kv2 wide"><For each={countsOf(x)}>{c => <><dt>{c.what[0].toUpperCase() + c.what.slice(1)}</dt><dd class="num">{sayWas(c)} → {sayNow(c)}</dd></>}</For><dt>Median</dt><dd class="num">{two('p50')}</dd><Show when={x.machine}>{m => <><dt>Machine alone</dt><dd class="num">{m().map(ms).join(' to ')}, an estimate</dd></>}</Show><dt>95%</dt><dd class="num">{two('p95')}</dd><dt>Mean</dt><dd class="num">{two('mean')}</dd></dl>
    <Show when={x.calls.length}><Head t={`Calls seen for each ${noun(1)}`} sub="mean, before, after" /><Numbers of={x.calls} /></Show>
    <Head t="How they came" sub="before, after" /><Show when={x.load} fallback={<p class="sub">They began inside other events.</p>}>{l => <Numbers of={l()} />}</Show><For each={own}>{d => <p class="wrap num">{d}</p>}</For>
    <Head t={`Where a mean ${noun(1)} spends it`} sub="before, after" /><For each={list()}>{k => <div class="cc"><span class="ccn"><Dot c={k.cause} /><span>{CAUSE_TEXT[k.cause]}</span></span><span class="num r sub">{partOf(k.was)}</span><span class="num r">{partOf(k.now)}</span><span class="num r strong">{x.by ? signed(k.now! - k.was!) : ''}</span><span class="ccb"><i style={{ width: `${(k.was ?? 0) / top * 100}%`, background: P().busy }} /><i style={{ width: `${(k.now ?? 0) / top * 100}%`, background: colorOf(k.cause) }} /></span></div>}</For>
    <Show when={x.causes.length > list().length || all()}><button class="btn quiet more" onClick={() => setAll(!all())}>{all() ? 'Show only what moved' : `Show ${x.causes.length - list().length} more that hardly moved`}</button></Show><Recordings /></>;
}
function LostInfo(p: { x: Lost }) {
  const x = p.x, here = isBefore() ? 0 : 1;
  const open = (i: 0 | 1) => i === here ? go({ v: undefined, f: x.found[i]!.id, s: undefined, r: undefined, w: undefined }) : switchTo(i ? 'after' : 'before', x.found[i]!.id);
  const Found = (q: { i: 0 | 1; t: string }) => <><Head t={q.t} /><Show when={x.found[q.i]} fallback={<p class="sub">No finding is about it. {x.cost[q.i] ? 'It still costs the time above.' : ''}</p>}>{f => <><p class="wrap">{f().title}</p><div class="acts"><button class="btn" onClick={() => open(q.i)}>Open this finding</button></div></>}</Show></>;
  return <><div class="kick">{x.by}</div><h3 class="wrap">{x.name}</h3>
    <dl class="kv2"><dt>For each</dt><dd class="num">{costOf(x, 0)} → {costOf(x, 1)}</dd><dt>Count</dt><dd class="num">{count(x.count[0])} → {count(x.count[1])}</dd></dl>
    <Found i={0} t="Largest finding before" /><Found i={1} t="Largest finding after" /><Recordings /></>;
}
const Recordings = () => <><Head t="The recordings" /><dl class="kv2"><dt>Before</dt><dd class="wrap">{data.compare!.before}</dd><dt>After</dt><dd class="wrap">{data.compare!.after}</dd></dl></>;
