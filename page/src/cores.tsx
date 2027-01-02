/** The cores on the page: the lane in the timeline, and the list of why not more of them were busy. All sums and words come from `src/cores.ts`. */
import { For, Show } from 'solid-js';
import { a, data, ms, once } from './data.ts';
import { coreBins, coresUse, crewAt, crewParts, fewText, headText, othersText, readyText, speedText, unseenText } from '../../src/cores.ts';
import { onceText, sameText, steps, stepParts } from '../../src/children.ts';
import { at, go } from './state.ts';
import { Head, hideTip, Some } from './ui.tsx';
import { Tag, Title } from './memory.tsx';

export const cores = once(() => coresUse(a));
export const showCores = () => { hideTip(); go({ m: 'cores', s: undefined, f: undefined }, at('m') === 'cores' ? 'replace' : 'push'); };
/** The top of the lane: the most that the program had and wanted in one part of the time. */
export const mostCores = once(() => { const b = coreBins(data.rec, 0, data.rec.meta.end, 700); return Math.max(1, ...b.busy.map((x, i) => x + b.ready[i])); });
const few = (x: number) => x.toFixed(1);
export function CoresAt(p: { t: number; w: number }) {
  const b = coreBins(data.rec, p.t - p.w / 2, p.t + p.w / 2, 1);
  return <><b>At {ms(p.t)}</b><div class="kv"><span>Cores busy</span><span>{few(b.busy[0])}</span><Show when={b.ready[0] >= 0.05}><span>Ready, with no free core</span><span>{few(b.ready[0])}</span></Show><Show when={data.rec.meta.machineCpu}><span>Other programs</span><span>{few(b.others[0])}</span></Show></div></>;
}
/** One colour for each part of `crewParts`, in its order of kinds. */
const COLOR: Record<string, string> = { ran: 'var(--c-work)', core: 'var(--c-blocked)', wait: 'var(--c-outside)', empty: 'var(--strong)', start: 'var(--c-outside)', recorder: 'var(--strong)', imports: 'var(--c-blocked)', own: 'var(--c-work)' };
function Parts(p: { of: { kind: string; what: string; us: number }[]; all: number }) {
  return <><span class="crewbar"><For each={p.of}>{x => <i style={{ flex: `${x.us} 0 0`, background: COLOR[x.kind] }} />}</For></span>
    <For each={p.of}>{x => <span class="crewkey"><i class="dot" style={{ background: COLOR[x.kind] }} /><span>{x.what.startsWith('perfly') ? x.what : x.what[0].toUpperCase() + x.what.slice(1)}</span><span class="num r">{Math.round(x.us / p.all * 100)}%</span></span>}</For></>;
}
export function CoresList(p: { keep: string }) {
  const u = cores()!, more = [readyText(u), speedText(u), unseenText(u), othersText(u)].filter(Boolean), gap = fewText(a, u);
  return <div class="memlist">
    <div class="verdict"><h1>{few(u.mean)} cores busy on average</h1><p class="sub">{headText(u).replace(/^.*? and /, '')}. <Tag k="measured" why="The CPU time that the system counts for each process, with the recorder's own." /></p>
      <Show when={gap}><p>{gap}. <Tag k="sampled" why="The samples say what ran in that time." /></p></Show></div>
    <Show when={u.crews.length}><Title t="Processes of the same kind" tag="measured" why="As many places as were there at once, for as long as one of them was there." />
      <Some of={u.crews} most={6} keep={`${p.keep}|crew`}>{c => { const s = steps(a, c); return <div class="crew"><span class="cmd cut" title={c.name}>{c.roots.length} × {c.name}</span><span class="sub num">{crewAt(c)}</span>
        <Show when={!c.wide}><Parts of={crewParts(c)} all={c.most * c.span} /></Show>
        <Show when={s}>{s => <><span class="crewcpu"><b>CPU {ms(s().cpu)}</b><span class="sub">{ms(s().cpu / s().n)} each</span><Tag k="sampled" why="The system says how much CPU each process used. The samples say for what." /></span>
          <Parts of={stepParts(s())} all={s().cpu} />
          <Show when={onceText(s())}><p class="sub">{onceText(s())}. <Tag k="bound" why="When all that they import stays right after a fork." /></p></Show>
          <Show when={sameText(a, s())}><p class="sub">{sameText(a, s())}.</p></Show></>}</Show></div>; }}</Some></Show>
    <Show when={more.length}><Head t="The machine" /><For each={more}>{t => <p class="sub">{t}.</p>}</For></Show></div>;
}
