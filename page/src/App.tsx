/** The page has two levels: the whole recording as a timeline, and one event. The inspector on the right shows what is selected inside the
 *  level, or, with nothing selected, the fixes and the events. */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { count, data, elapsed, later, many, ms, noun, pct, S, type Totals } from './data.ts';
import { CAUSE_TEXT, type Cause } from '../../src/engine/index.ts';
import { busyText } from '../../src/text.ts';
import { colorOf, flipTheme, GROUP_TEXT, GROUPS, P, theme } from './look.ts';
import { at, go, toTimeline } from './state.ts';
import { whole } from './request.ts';
import { cap, Cross, FloatLayer, hideTip, Seg, tip } from './ui.tsx';
import { chosen, evs, group, named, stepMode } from './evs.ts';
import { moving, open, shown, Strip, Timeline } from './timeline.tsx';
import { Arrow, nextFix, order, part, Side } from './side.tsx';
import { slowness, toFix } from './fix.ts';
import { Keys, keysOpen, showKeys } from './keys.tsx';
import RequestView, { Marks } from './views/Request.tsx';
import Compare, { CompareInfo, isBefore, switchTo } from './views/Compare.tsx';
import { closeLane, eventLaneOpen, laneOpen } from './memory.tsx';

const isOpen = () => at('y') !== 'off';
const zoomed = () => moving() || !!at('t');
const comparing = () => at('v') === 'compare' && !!data.compare;

export default function App() {
  /* Escape goes back one step. Down and up go through the events, or the fixes. */
  const key = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || keysOpen()) return;
    if (e.key === 'Escape') { if (part()) go({ s: undefined }); else if (chosen()) { if (eventLaneOpen()) go({ le: undefined }); else toTimeline(); } else if (S.finding()) go({ f: undefined }); else if (zoomed()) go({ t: undefined }); else if (laneOpen()) closeLane(); else return; return e.preventDefault(); }
    const d = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0; if (!d || comparing()) return; e.preventDefault();
    if (chosen()) return stepTo(d); const n = nextFix(d); if (n) toFix(n);
  };
  onMount(() => { addEventListener('keydown', key); onCleanup(() => removeEventListener('keydown', key)); });
  return <div class="app">
    <Bar />
    <div class="body" classList={{ closed: !isOpen() }}>
      <main class="main"><Show when={!comparing()} fallback={<div class="scroll"><Compare /></div>}><Show when={chosen()} fallback={<Whole />}><Strip /><One /></Show></Show></main>
      <Show when={isOpen()}><Show when={!comparing()} fallback={<aside class="panel" aria-label="Inspector"><div class="scroll pad"><CompareInfo /></div></aside>}><Side /></Show></Show>
    </div>
    <FloatLayer /><Keys /><Marks />
  </div>;
}

function Bar() {
  /* What changed reads the whole recordings, so it shows no filter. */
  const r = () => zoomed() && !comparing() ? shown() : undefined;
  return <header class="bar">
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3" fill="var(--ink)" /><rect x="3" y="4" width="4" height="2" fill="var(--c-work)" /><rect x="6" y="7" width="6" height="2" fill="var(--c-blocked)" /><rect x="10" y="10" width="3" height="2" fill="var(--c-outside)" /></svg>
    <strong class="title cut">{data.rec.meta.title}</strong>
    <span class="sub num">{many(evs().filter(e => !stepMode() || e.step).length, noun(1))} in {ms(data.rec.meta.end)}</span>
    <Show when={slowness() > 1.25}><span class="flag" onPointerMove={e => tip(e, () => <>A fixed piece of work took {slowness().toFixed(2)} times as long as on the quiet machine. {busyText(data.rec)}</>, 280)} onPointerLeave={hideTip}>Machine busy: {slowness().toFixed(1)}×</span></Show>
    <span class="grow" />
    <Show when={!comparing() && at('k')}>{k => <button class="chip" aria-label={`Remove ${k()}`} onClick={() => go({ k: undefined })}><span class="cut">Only {k()}</span><Cross /></button>}</Show>
    <Show when={!comparing() && group()}>{g => <button class="chip" aria-label="Remove the color" onClick={() => go({ c: undefined })}><i class="dot" style={{ background: P()[g()] }} /><span class="cut">Only {GROUP_TEXT[g()].split(':')[0].toLowerCase()}</span><Cross /></button>}</Show>
    <Show when={r()}>{r => <button class="chip num when" aria-label="Show the whole time" onClick={() => go({ t: undefined })}><span>{ms(r()[0])} to {ms(r()[1])}</span><Cross /></button>}</Show>
    <Show when={data.compare}><Seg of={[['before', 'Before'], ['after', 'After']]} on={isBefore() ? 'before' : 'after'} pick={w => switchTo(w as 'before' | 'after')} /><button class="btn" classList={{ on: at('v') === 'compare' }} aria-pressed={at('v') === 'compare'} onClick={() => go({ v: at('v') === 'compare' ? undefined : 'compare', r: undefined, x: undefined, s: undefined, z: undefined })}>What changed</button></Show>
    <button class="btn" classList={{ on: isOpen() }} aria-pressed={isOpen()} onClick={() => go({ y: isOpen() ? 'off' : undefined }, 'replace')}>Inspector</button>
    <button class="icon" aria-label="Keys" onClick={showKeys} onPointerMove={e => tip(e, () => <>Keys: press ?</>, 110)} onPointerLeave={hideTip}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="1.5" y="3.5" width="13" height="9" rx="1.5" /><path d="M4 6.3h.01M6.7 6.3h.01M9.4 6.3h.01M12 6.3h.01M5 9.7h6" /></svg></button>
    <button class="icon" aria-label={theme() === 'dark' ? 'Use light colors' : 'Use dark colors'} onClick={flipTheme}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" /></svg></button>
  </header>;
}

/* ---------- level 1: the whole recording ---------- */
function Whole() {
  const [h, setH] = createSignal(0);
  const box = (el: HTMLDivElement) => { const o = new ResizeObserver(() => setH(Math.floor(el.clientHeight))); o.observe(el); onCleanup(() => o.disconnect()); };
  const per = createMemo(() => { const n = new Map(GROUPS.map(g => [g, 0])); for (const e of named()) if (!stepMode() || e.step) n.set(e.g, n.get(e.g)! + 1); return n; });
  const ever = new Set(evs().map(e => e.g));
  return <>
    <Show when={zoomed()}><Strip /></Show>
    <div class="time" ref={box}><Show when={h() > 0}><Timeline h={h()} /></Show></div>
    <div class="legend"><span class="sub">Higher took longer. The color says what took the most time.</span><span class="grow" />
      <For each={GROUPS.filter(g => ever.has(g))}>{g => <button class="btn quiet" classList={{ on: group() === g, off: !!group() && group() !== g }} aria-pressed={group() === g} onClick={() => go({ c: group() === g ? undefined : g })}><i class="dot" style={{ background: P()[g] }} />{GROUP_TEXT[g].split(':')[0]} <span class="num sub keep" style={{ width: `${count(evs().filter(e => e.g === g).length).length * 0.62}em` }}>{count(per().get(g)!)}</span></button>}</For></div>
  </>;
}

/* ---------- level 2: one event ---------- */
const topOf = (t: Totals) => (Object.keys(t) as Cause[]).sort((x, y) => t[y]! - t[x]!)[0] ?? 'unknown';
const placeInOrder = later(() => order().findIndex(x => x.i === chosen()?.i));
/** The next or the previous event, in the order of the list. */
const stepTo = (d: number) => { const k = placeInOrder(), n = k < 0 ? undefined : order()[k + d]; if (n) open(n); };
function One() {
  const e = () => chosen()!, k = placeInOrder;
  const say = () => { if (e().step) return `${e().cause ? cap(CAUSE_TEXT[e().cause!]) : 'A span'}${e().n > 1 ? `, ${count(e().n)} calls` : ''}, ${pct(e().us / elapsed(e().root))} of ${data.rec.roots[e().root].name}`; const t = whole(e().root).totals, c = topOf(t); return `${pct(t[c]! / e().us)} of it was ${CAUSE_TEXT[c]}`; };
  return <section class="one">
    <div class="onetitle"><i class="dot" style={{ background: e().cause ? colorOf(e().cause!) : P()[e().g] }} /><h1 class="cut">{e().name}<Show when={!e().step}> <span class="sub num">#{e().root}</span></Show></h1><b class="num big">{ms(e().us)}</b><span class="sub cut">{say()}</span><span class="grow" />
      <Show when={e().step}><button class="btn" onClick={() => go({ x: undefined, z: undefined, s: undefined })}>Whole command</button></Show>
      <span class="sub num pos">{stepMode() && !e().step ? 'the whole command' : k() < 0 ? 'not in the filter' : `${count(k() + 1)} of ${count(order().length)}, slowest first`}</span>
      <button class="icon" aria-label={`Slower ${noun(1)}`} disabled={k() <= 0} onClick={() => stepTo(-1)}><Arrow d="M3.5 8.5 7 5l3.5 3.5" /></button><button class="icon" aria-label={`Next ${noun(1)}`} disabled={k() < 0 || k() >= order().length - 1} onClick={() => stepTo(1)}><Arrow d="M3.5 5.5 7 9l3.5-3.5" /></button></div>
    <div class="deep"><RequestView i={e().root} mark={e().step ? [e().t0, e().t1] : undefined} /></div>
  </section>;
}

