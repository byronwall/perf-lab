import { createMemo, For, Match, Show, Switch } from 'solid-js';
import { count, data, many, ms, noun, program, S } from './data.ts';
import { flipTheme, theme } from './look.ts';
import { go, view, VIEWS, type View } from './state.ts';
import { Cross, FloatLayer, hideTip, Seg, tip } from './ui.tsx';
import { Overview } from './overview.tsx';
import { Inspector } from './inspector.tsx';
import { events } from './events.ts';
import { Keys, showKeys } from './keys.tsx';
import { Marks } from './picture.tsx';
import Findings, { slowness } from './views/Findings.tsx';
import Request from './views/Request.tsx';
import Threads, { usedThreads } from './views/Threads.tsx';
import Who, { listed } from './views/Who.tsx';
import Slow, { comparable } from './views/Slow.tsx';
import WhatIf, { fixes } from './views/WhatIf.tsx';
import Code from './views/Code.tsx';
import Compare, { isBefore, switchTo } from './views/Compare.tsx';

export default function App() {
  const { meta } = data.rec, one = noun(1), line = program(meta.command ?? '').replace(/(^|\s)\/(?:[^\s/]+\/)*?([^\s/]+\/[^\s/]+)(?=\s|$)/g, '$1$2');
  /** `most` is the largest count a tab can show. Its width is kept, so that a filter does not move the tabs. */
  const tabs: Record<View, { text: string; n: () => number | undefined; most?: number }> = {
    findings: { text: 'Findings', n: () => S.rows().length, most: data.findings.length },
    request: { text: one[0].toUpperCase() + one.slice(1), n: () => S.scope().ids.length, most: data.rec.roots.length },
    threads: { text: 'Threads', n: () => usedThreads().length },
    who: { text: 'Who delays whom', n: () => listed().length, most: events().length },
    slow: { text: 'Slow against normal', n: () => comparable().length },
    whatif: { text: 'What if', n: () => fixes().length, most: data.findings.length },
    code: { text: 'Code', n: () => undefined }, compare: { text: 'What changed', n: () => undefined },
  };
  const sc = S.scope;
  const digits = createMemo(() => count(data.rec.roots.length).length);
  return <div class="app">
    <header class="top">
      <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3" fill="var(--ink)" /><rect x="3" y="4" width="4" height="2" fill="var(--c-work)" /><rect x="6" y="7" width="6" height="2" fill="var(--c-blocked)" /><rect x="10" y="10" width="3" height="2" fill="var(--c-outside)" /></svg>
      <strong class="title">{meta.title}</strong>
      <Show when={meta.command && meta.command !== meta.title}><span class="mono sub cut" onPointerMove={e => tip(e, () => <div class="mono wrap">{meta.command}</div>, 520)} onPointerLeave={hideTip}>{line}</span></Show>
      <span class="sub">{many(data.rec.roots.length, noun(1))} in {ms(meta.end)}<Show when={meta.date}> · {new Date(meta.date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</Show><Show when={meta.machine}> · {meta.machine}</Show></span>
      <Show when={slowness() > 1.25}><span class="flag" onPointerMove={e => tip(e, () => <>A fixed piece of work took {slowness().toFixed(2)} times as long as on the quiet machine. Shares hold, but times are too long.</>, 280)} onPointerLeave={hideTip}>Machine busy: {slowness().toFixed(1)}×</span></Show>
      <span class="grow" />
      <Show when={data.compare}><Seg of={[['before', 'Before'], ['after', 'After']]} on={isBefore() ? 'before' : 'after'} pick={w => switchTo(w as 'before' | 'after')} /></Show>
      <Show when={!sc().all || sc().range || sc().kind !== undefined} fallback={<span class="sub">No filter</span>}>
        <span class="sub">Showing <b class="num" style={{ 'min-width': `${digits()}ch`, display: 'inline-block', 'text-align': 'right' }}>{count(sc().ids.length)}</b> of {count(data.rec.roots.length)}</span>
        <Show when={sc().kind !== undefined}><button class="chip" onClick={() => go({ k: undefined })}><span class="cut">{sc().kind}</span><Cross /></button></Show>
        <Show when={sc().range}>{r => <button class="chip num" onClick={() => go({ t: undefined })}>{ms(r()[0])} to {ms(r()[1])}<Cross /></button>}</Show>
      </Show>
      <button class="icon" aria-label="Keys" onClick={showKeys} onPointerMove={e => tip(e, () => <>Keys: press ?</>, 110)} onPointerLeave={hideTip}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="1.5" y="3.5" width="13" height="9" rx="1.5" /><path d="M4 6.3h.01M6.7 6.3h.01M9.4 6.3h.01M12 6.3h.01M5 9.7h6" /></svg></button>
      <button class="icon" aria-label={theme() === 'dark' ? 'Use light colors' : 'Use dark colors'} onClick={flipTheme}><svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" /></svg></button>
    </header>
    <Overview />
    <nav class="tabs" role="tablist"><For each={VIEWS.filter(v => v !== 'compare' || data.compare)}>{v => <button class="tab" role="tab" aria-selected={view() === v} classList={{ on: view() === v }} onClick={() => go({ v, s: undefined, z: undefined })}>{tabs[v].text}<Show when={tabs[v].n() !== undefined}><span class="n num" data-most={count(tabs[v].most ?? 0)}>{count(tabs[v].n()!)}</span></Show></button>}</For></nav>
    <main class="body"><div class="main" classList={{ [`v-${view()}`]: true }}>
      <Switch>
        <Match when={view() === 'findings'}><Findings /></Match><Match when={view() === 'request'}><Request /></Match><Match when={view() === 'threads'}><Threads /></Match>
        <Match when={view() === 'who'}><Who /></Match><Match when={view() === 'slow'}><Slow /></Match><Match when={view() === 'whatif'}><WhatIf /></Match><Match when={view() === 'code'}><Code /></Match><Match when={view() === 'compare' && data.compare}><Compare /></Match>
      </Switch></div><Inspector /></main>
    <FloatLayer /><Keys /><Marks />
  </div>;
}
