/** Python: which event added the entries of a variable. They are counted, so nothing here is a guess. */
import { For, Show } from 'solid-js';
import { data, once } from './data.ts';
import { any, change, counted, countedLine, countedWords, hasEvents, OTHER, unknown, type Count } from '../../src/counted.ts';
import type { Holder } from '../../src/memory.ts';
import { go } from './state.ts';
import { hideTip, openRoot } from './ui.tsx';
import { Tag } from './memory.tsx';

/** Shows the only event of a name, or all of them. */
const show = ({ name, root }: Count) => { hideTip(); if (data.rec.roots.filter(r => r.name === name).length === 1) openRoot(root); else go({ k: name, m: 'events', s: undefined }); };
const tells = once(() => hasEvents(data.rec));
const WHY = 'perfly read the length where an event began and ended, and where a thread waited. An entry counts for an event when it came in while the event was open, in the task or thread in which the event began.';

/** For "Copy for an agent". */
export const countedAgent = (v: Holder) => { const c = tells() && counted(data.rec, v); return c ? [countedLine(v, c)] : []; };

export function CountedBy(p: { v: Holder }) {
  const c = counted(data.rec, p.v), Row = (q: { t: string; x: { added: number; removed: number } }) => <Show when={any(q.x)}><div class="line"><span class="sub wrap">{q.t}</span><span class="grow" /><span class="num">{change(q.x)}</span></div></Show>;
  return <Show when={tells()}><div class="head"><h2>Filled by</h2><Show when={c && (c.of.length || any(c.other))}><Tag k="measured" why={WHY} /></Show></div>
    <Show when={c} fallback={<p class="sub">Not known. perfly counts only the entries of a list, dict, set or deque that it saw before the end.</p>}>{c => <>
      <For each={c().of}>{x => <div class="line"><button class="link cut" onClick={() => show(x)}>{x.name}</button><span class="grow" /><span class="num">{change(x)}</span></div>}</For>
      <Row t={OTHER} x={c().other} /><Row t="Not known" x={unknown(c())} />
      <p class="sub">{countedWords(c())}</p></>}</Show></Show>;
}
