/** Where the time went: the rows that `perfly why` prints, from the same engine functions. */
import { createMemo, For, Show } from 'solid-js';
import { hot, kinds, shows, start, tags, type Hot, type HotRow } from '../../src/engine/index.ts';
import { aside, callText, large, restText } from '../../src/text.ts';
import { a, ms, pct, S } from './data.ts';
import { at, go } from './state.ts';
import { card, Code, Some } from './ui.tsx';

/** The CPU time in the time that is shown. The other filters choose events, and a sample belongs to a thread, so they do not change it. */
const seen = (): Hot => { const r = S.scope().range; return r ? hot(a.graph, { t0: r[0], t1: r[1] }) : a.hot(); };
export const hasTime = () => shows(a.hot()) || large(a.whole().files).length + large(a.whole().commands).length > 0;

export function CpuRows(p: { h: Hot; keep: string }) {
  const first = () => start(p.h), by = () => tags(p.h);
  const Row = (q: { r: HotRow; tag: string }) => <><span class="cut" style={{ 'padding-left': `${q.r.depth * 12}px` }}>{q.r.where.replace(/ \([^()]*\)$/, '')}<span class="sub">{/ \([^()]*\)$/.exec(q.r.where)?.[0]}</span><Show when={q.tag}> <span class="sub">· {q.tag}</span></Show></span>
    <span class="here">{q.r === first() ? 'start here' : ''}</span><span class="num r">{pct(q.r.share)}</span><span class="num r sub">{ms(q.r.us)}</span></>;
  const about = (r: HotRow) => () => <><div class="sub mono wrap">{r.file}:{r.line}</div><b class="mono wrap">{r.where}</b><div class="kv"><span>With all that it calls</span><span>{ms(r.us)}</span><span>In the function alone</span><span>{ms(r.self)}</span></div><Show when={r.kind === 'own'}><Code f={r.frame} around={3} /></Show></>;
  return <Show when={shows(p.h)} fallback={<p class="none sub">No CPU samples in this time.</p>}>
    <Some of={p.h.rows} most={8} word="rows" keep={p.keep}>{(r, i) => r.frame < 0 ? <div class="row hotrow still"><Row r={r} tag={by()[i()]} /></div> : <button class="row hotrow" {...card(about(r), 520)} onClick={() => go({ s: `n:${r.frame}` })}><Row r={r} tag={by()[i()]} /></button>}</Some>
    <p class="hotsum sub">By the code that ran: {kinds(p.h).map(k => `${k.text} ${pct(k.share)}`).join(', ')}. {aside(p.h)}</p>
  </Show>;
}
/** Above the fixes. Files and commands are known for the whole recording only. */
export function WhereTime() {
  const h = createMemo(seen), w = a.whole(), calls = () => at('t') ? [] : [...large(w.files), ...large(w.commands)], rest = [restText(w.files), restText(w.commands)].filter(Boolean);
  return <section class="where" aria-label="Where the time went"><CpuRows h={h()} keep="where" />
    <Show when={calls().length}><For each={calls()}>{x => <div class="row callrow still" ><span class="wrapped">{callText(x)}</span><span class="num r">{pct(x.share)}</span><span class="num r sub">{ms(x.us)}</span></div>}</For>
      <For each={rest}>{t => <p class="hotsum sub">{t}</p>}</For>
      <p class="hotsum sub">Files and commands: the part of the recording in which one was open. They can overlap with CPU time.</p></Show></section>;
}
