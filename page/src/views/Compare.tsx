/** What a change did: each kind of event before and after on one scale, and each thing that costs time. A row shows its numbers in the inspector. */
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { count, data, many, ms, noun, ordered } from '../data.ts';
import { CAUSE_TEXT } from '../../../src/engine/index.ts';
import { banded, by, clear, costOf, failedNote, headline, machineNote, sayLost, why, type Change, type Lost } from '../../../src/compare.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { Axis, bars, logScale, Spread, type Scale } from '../dots.tsx';
import { Dot, Head, hideTip, Some, tip } from '../ui.tsx';

const C = () => data.compare!.result;
const signed = (us: number) => `${us > 0 ? '+' : us < 0 ? '−' : ''}${ms(Math.abs(us))}`;
/** Loads the page again with the other recording. */
export const switchTo = (which: 'before' | 'after', open?: string) => { const h = new URLSearchParams(); if (which === 'before') h.set('d', 'before'); if (open) h.set('f', open); location.hash = h.toString(); location.reload(); };
export const isBefore = () => new URLSearchParams(location.hash.slice(1)).get('d') === 'before';

/** The chosen row. `c` holds the name of a kind, or `cost ` and the key of a thing that costs time. */
const LOST = 'cost ';
const chosenLost = () => { const c = at('c'); return c?.startsWith(LOST) ? C().lost.find(x => x.key === c.slice(LOST.length)) : undefined; };
const chosenKind = () => C().changes.find(x => x.name === at('c')) ?? headline(C()).x;
const pick = (c: string) => go({ c }, 'replace');
/** Down and up go from row to row, and the focus is the selection. */
const keys = (e: KeyboardEvent) => { const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; if (!d) return; const l = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.cmprow')], n = l[l.indexOf(document.activeElement as HTMLElement) + d]; if (n) { e.preventDefault(); n.focus(); } };

export default function Compare() {
  const [w, setW] = createSignal(0), h = headline(C()), note = machineNote(C()), top = Math.max(1, ...C().changes.flatMap(x => x.mean)), longest = Math.max(1, ...C().lost.flatMap(x => x.cost));
  const box = (el: HTMLElement) => { const o = new ResizeObserver(() => setW(el.clientWidth)); o.observe(el); onCleanup(() => o.disconnect()); };
  const means = () => w() >= 900, name = () => Math.round(Math.min(230, Math.max(150, w() * 0.16))), plot = () => Math.min(820, w() - 40 - name() - 164 - 28 - (means() ? 230 : 0));
  const s = createMemo(() => logScale(C().changes, Math.max(200, plot()))), cols = () => `${name()}px 164px ${s().W}px${means() ? ' 216px' : ''}`;
  return <div class="cmp" ref={box} onKeyDown={keys}>
    <div class="cmplead"><h1 class="wrap">{h.title}<Show when={h.x && clear(h.x) && h.x}>{x => <>: <span class="num">{ms(x().p50[0])} → {ms(x().p50[1])}</span>, <span classList={{ better: x().verdict === 'faster', worse: x().verdict === 'slower' }}>{by(x().p50)}</span></>}</Show></h1>
      <Show when={h.x}>{x => <p>{clear(x()) ? 'The median is ' : ''}{why(x())}</p>}</Show>
      <Show when={h.more.length}><p class="sub">{h.more.map(m => m.text).join(' ')}</p></Show></div>
    <Show when={note}><p class="flagged">{note}</p></Show>
    <Show when={w() > 0}>
      <div class="cmphead" style={{ 'grid-template-columns': cols() }}><span>Kind</span><span>Median</span><Axis s={s()} /><Show when={means()}><span>Where a mean {noun(1)} spends it</span></Show></div>
      <Some of={C().changes} most={8} word="kinds">{x => <button class="row cmprow kindrow" classList={{ on: !chosenLost() && chosenKind() === x }} aria-pressed={!chosenLost() && chosenKind() === x} style={{ 'grid-template-columns': cols() }} onClick={() => pick(x.name)} onFocus={() => pick(x.name)}>
        <span class="wrap"><b style={{ display: 'block', 'line-height': 1.3 }}>{x.name}</b><span class="sub num">{count(x.count[0])} → {count(x.count[1])}{failedNote(x) && `, ${failedNote(x)}`}</span></span>
        <span><span class="num"><span class="sub">{x.count[0] ? ms(x.p50[0]) : '–'}</span> → <b>{x.count[1] ? ms(x.p50[1]) : '–'}</b></span><br /><span class={x.verdict === 'faster' ? 'better' : x.verdict === 'slower' ? 'worse' : 'sub'}>{clear(x) ? `${x.verdict}, ${by(x.p50)}` : x.verdict}</span></span>
        <Plot x={x} s={s()} /><Show when={means()}><Means x={x} top={top} /></Show></button>}</Some>
      <Key />
      <Show when={C().lost.length}><section class="cmplost"><Head t="What costs time" n={C().lost.length} sub={C().each ? `for each ${noun(1)} from outside, before above after` : `over all ${noun()}, before above after`} />
        <Some of={C().lost} most={10}>{x => { const say = sayLost(x), key = LOST + x.key; return <button class="row cmprow lostrow" classList={{ on: at('c') === key }} aria-pressed={at('c') === key} onClick={() => pick(key)} onFocus={() => pick(key)}><Dot c={x.cause} /><span class="wrap">{x.name}</span><span class={say.tone === 'good' ? 'better' : say.tone === 'bad' ? 'worse' : 'sub'}>{say.text}</span>
          <span class="pairbar"><i style={{ width: `${x.cost[0] / longest * 100}%`, background: P().busy }} /><i style={{ width: `${x.cost[1] / longest * 100}%`, background: P().muted }} /></span><span class="num r"><span class="sub">{costOf(x, 0)}</span> → <b>{costOf(x, 1)}</b></span></button>; }}</Some></section></Show>
    </Show></div>;
}
const Plot = (p: { x: Change; s: Scale }) => {
  const over = (e: PointerEvent) => { const x = e.clientX - (e.currentTarget as Element).getBoundingClientRect().left, b = bars(p.x, p.s).find(b => x >= b.x && x < b.x + b.w); if (b) tip(e, () => <><b class="num">{ms(b.us[0])} to {ms(b.us[1])}</b><span class="num">{count(b.n[0])} before, {count(b.n[1])} after</span></>, 170); else hideTip(); };
  return <svg width={p.s.W} height="79" onPointerMove={over} onPointerLeave={hideTip}><Spread x={p.x} s={p.s} h={79} /></svg>;
};
/** The mean event as two bars of causes: before above, after below. */
function Means(p: { x: Change; top: number }) {
  const Row = (q: { i: 0 | 1 }) => <Show when={p.x.count[q.i]} fallback={<span class="meanrow" />}><span class="meanrow"><i class="cbar" style={{ width: `${p.x.mean[q.i] / p.top * 144}px` }}><For each={ordered(Object.fromEntries(p.x.causes.map(c => [c.cause, q.i ? c.now : c.was])))}>{c => <span style={{ flex: `${p.x.causes.find(k => k.cause === c)![q.i ? 'now' : 'was']} 0 0`, background: colorOf(c) }} />}</For></i><span class={`num ${q.i ? 'strong' : 'sub'}`}>{ms(p.x.mean[q.i])}</span></span></Show>;
  return <span class="means"><Row i={0} /><Row i={1} /></span>;
}
const Key = () => <div class="reqkey cmpkey">
  <span><svg width="22" height="14"><For each={[4, 7, 5]}>{(h, i) => <><rect x={i() * 4} y={7 - h} width="3" height={h} fill={P().busy} /><rect x={8 + i() * 4} y="7" width="3" height={h} fill={P().muted} /></>}</For></svg>Before above, after below</span>
  <span><svg width="34" height="12"><line x1="5" x2="28" y1="6" y2="6" stroke={P().muted} stroke-width="2.5" /><circle cx="5" cy="6" r="3.5" fill={P().panel} stroke={P().subtle} stroke-width="1.75" /><circle cx="29" cy="6" r="4" fill={P().ink} /></svg>The median moved</span>
  <span><svg width="6" height="12"><line x1="3" x2="3" y1="0" y2="12" stroke={P().subtle} stroke-dasharray="2 2" /></svg>95% took less</span>
  <Show when={C().changes.some(banded)}><span><svg width="18" height="12"><rect y="1" width="18" height="10" rx="2" fill={P().band} /></svg>As far as the machine alone can move it</span></Show></div>;

/** The inspector: the numbers of the chosen row. */
export function CompareInfo() {
  return <Show when={chosenLost()} keyed fallback={<Show when={chosenKind()} keyed fallback={<p class="sub">Nothing ran in either one.</p>}>{x => <KindInfo x={x} />}</Show>}>{x => <LostInfo x={x} />}</Show>;
}
const Said = (p: { v: string; name: string }) => <><div class="kick"><span class={p.v === 'faster' ? 'better' : p.v === 'slower' ? 'worse' : ''}>{p.v}</span></div><h3 class="wrap">{p.name}</h3></>;
function KindInfo(p: { x: Change }) {
  const [all, setAll] = createSignal(false), x = p.x, list = () => x.causes.filter(k => all() || Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03), top = Math.max(1, ...x.causes.flatMap(k => [k.was, k.now])), two = (f: (i: 0 | 1) => string) => `${x.count[0] ? f(0) : '–'} → ${x.count[1] ? f(1) : '–'}`;
  return <><Said v={x.verdict} name={x.name} /><p>{why(x)}</p>
    <dl class="kv2"><dt>Count</dt><dd class="num">{two(i => count(x.count[i]))}</dd><For each={[['Failed', x.failed], ['Did not end', x.open]] as const}>{([t, n]) => <Show when={n[0] || n[1]}><dt>{t}</dt><dd class="num">{count(n[0])} → {count(n[1])}</dd></Show>}</For><dt>Median</dt><dd class="num">{two(i => ms(x.p50[i]))}</dd><dt>95%</dt><dd class="num">{two(i => ms(x.p95[i]))}</dd><dt>Mean</dt><dd class="num">{two(i => ms(x.mean[i]))}</dd></dl>
    <Head t={`Where a mean ${noun(1)} spends it`} sub="before, after" /><For each={list()}>{k => <div class="cc"><span class="ccn"><Dot c={k.cause} /><span>{CAUSE_TEXT[k.cause]}</span></span><span class="num r sub">{ms(k.was)}</span><span class="num r">{ms(k.now)}</span><span class="num r strong">{signed(k.now - k.was)}</span><span class="ccb"><i style={{ width: `${k.was / top * 100}%`, background: P().busy }} /><i style={{ width: `${k.now / top * 100}%`, background: colorOf(k.cause) }} /></span></div>}</For>
    <Show when={x.causes.length > list().length || all()}><button class="btn quiet more" onClick={() => setAll(!all())}>{all() ? 'Show only what moved' : `Show ${x.causes.length - list().length} more that hardly moved`}</button></Show><Recordings /></>;
}
function LostInfo(p: { x: Lost }) {
  const x = p.x, here = isBefore() ? 0 : 1;
  const open = (i: 0 | 1) => i === here ? go({ v: undefined, f: x.found[i]!.id, s: undefined, r: undefined, c: undefined }) : switchTo(i ? 'after' : 'before', x.found[i]!.id);
  const Found = (q: { i: 0 | 1; t: string }) => <><Head t={q.t} /><Show when={x.found[q.i]} fallback={<p class="sub">No finding is about it. {x.cost[q.i] ? 'It still costs the time above.' : 'It costs no time.'}</p>}>{f => <><p class="wrap">{f().title}</p><div class="acts"><button class="btn" onClick={() => open(q.i)}>Open this finding</button></div></>}</Show></>;
  return <><Said v={x.ran ? sayLost(x).text : x.verdict} name={x.name} /><p>{x.ran ? 'The count is the reason, not the speed. ' : ''}{why(x)}</p>
    <dl class="kv2"><dt>{C().each ? 'For each' : 'In all'}</dt><dd class="num">{costOf(x, 0)} → {costOf(x, 1)}</dd><Show when={x.ran}>{r => <><dt>Count</dt><dd class="num">{count(r().count[0])} → {count(r().count[1])}</dd></>}</Show></dl>
    <Found i={0} t="Largest finding before" /><Found i={1} t="Largest finding after" /><Recordings /></>;
}
const Recordings = () => <><Head t="The recordings" /><dl class="kv2"><dt>Before</dt><dd class="wrap">{data.compare!.before}</dd><dt>After</dt><dd class="wrap">{data.compare!.after}</dd></dl></>;
