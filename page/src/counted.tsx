/** Python: which event added the entries of a variable, and what one event alone left behind. The entries are counted, so nothing here is a guess. */
import { For, Show } from 'solid-js';
import { count, data, noun, once } from './data.ts';
import { change, counted, countedLine, countedWords, leftByCount, unknown } from '../../src/counted.ts';
import { hasEvents } from '../../src/likely.ts';
import { size, type Holder } from '../../src/memory.ts';
import { Some } from './ui.tsx';
import { showVariable, snapshot } from './kept.tsx';
import { show } from './likely.tsx';
import { Tag, Title } from './memory.tsx';
import { allWalk } from './walk.tsx';
import type { Id } from '../../src/recording.ts';

const tells = once(() => hasEvents(data.rec));
const WHY = 'perfly read the length before and after each run of the code of an event. What changed in between, that event did. What came in and went out inside one run is not seen.';
const Event = (p: { name: string; root: Id }) => <Show when={p.name} fallback={<span>Outside any {noun(1)}</span>}><button class="link cut" onClick={() => show(p)}>{p.name}</button></Show>;

/** For "Copy for an agent". */
export const countedAgent = (v: Holder) => { const c = tells() && counted(data.rec, v.pid, v); return c ? [countedLine(v, c)] : []; };

export function CountedBy(p: { v: Holder }) {
  const c = counted(data.rec, p.v.pid, p.v);
  return <Show when={tells()}><div class="head"><h2>Filled by</h2><Show when={c?.of.length}><Tag k="measured" why={WHY} /></Show></div>
    <Show when={c} fallback={<p class="sub">Not known. perfly counts only the entries of a list, dict, set or deque.</p>}>{c => <>
      <For each={c().of}>{x => <div class="line"><Event name={x.name} root={x.root} /><Show when={x.all > 1 && !c().lost.length}><span class="sub num cut">in {count(x.in)} of {count(x.all)}</span></Show><span class="grow" /><span class="num">{change(c(), x)}</span></div>}</For>
      <Show when={c().of.length && c().lost.length}><div class="line"><span class="sub">Not known</span><span class="grow" /><span class="num">{change(c(), unknown(c()))}</span></div></Show>
      <p class="sub">{countedWords(c())}</p></>}</Show></Show>;
}

/** Only for a recording of Python alone: a Node process has other evidence. */
export function LeftByCount(p: { keep: string }) {
  const k = snapshot(); if (!k || !tells() || !allWalk(k) || !k.variables.some(v => v.counts)) return null;
  const rows = leftByCount(data.rec, k), rest = k.total - rows.reduce((s, r) => s + r.bytes, 0), none = k.variables.filter(v => !counted(data.rec, v.pid, v)?.one);
  const Row = (q: { name: string; bytes: number; dim?: boolean }) => <><span class="cut"><span class={q.dim ? 'sub' : 'strong'}>{q.name}</span></span><span class="num r">{size(q.bytes)}</span><i class="meterbar"><i style={{ width: `${q.bytes / (k.total || 1) * 100}%` }} /></i></>;
  return <><Title t="Left behind by" tag={rows.length ? 'measured' : undefined} why="A variable counts for an event only when that event alone added all its entries, no run made it shorter, and what they hold did not change later. The bytes of all other variables are not known." sub={k.ended ? 'what variables held when it ended' : 'what stays at the end'} />
    <Some of={rows} most={4} keep={`${p.keep}|leftcount`}>{r => <div class="left"><Show when={r.name} fallback={<div class="mrow plain"><Row name={`Outside any ${noun(1)}`} bytes={r.bytes} /></div>}><button class="row mrow" onClick={() => show(r)}><Row name={r.name} bytes={r.bytes} /></button></Show>
      <p class="sub">It alone filled <span class="mono">{r.variables.slice(0, 4).join(', ')}</span>{r.variables.length > 4 ? ` and ${count(r.variables.length - 4)} more` : ''}.</p></div>}</Some>
    <Show when={rest > 0}><div class="left"><div class="mrow still"><Row dim name="Not known" bytes={rest} /></div>
      <Show when={none.length}><p class="sub">In <For each={none.slice(0, 3)}>{(v, i) => <>{i() ? ', ' : ''}<button class="link mono" onClick={() => showVariable(v)}>{v.name}</button> {size(v.bytes)}</>}</For>{none.length > 3 || k.smaller.n ? ' and smaller ones' : ''}. A click shows its entries by {noun(1)}.</p></Show></div></Show></>;
}
