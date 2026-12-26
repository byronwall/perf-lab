/** Which event likely fills a variable, and what each event left behind at the end. All of it is likely, and "not known" is an answer. */
import { For, Show } from 'solid-js';
import { count, data, noun, once, pct } from './data.ts';
import { filledBy, hasEvents, leftBehind, restsOn, rises, type Filled } from '../../src/likely.ts';
import { size, type Holder } from '../../src/memory.ts';
import { go } from './state.ts';
import { hideTip, openRoot, Some } from './ui.tsx';
import { showVariable, snapshot } from './kept.tsx';
import { Tag, Title } from './memory.tsx';
import type { Id } from '../../src/recording.ts';

const cache = new Map<Holder, Filled>();
export const filled = (v: Holder) => { let f = cache.get(v); if (!f) cache.set(v, f = filledBy(data.rec, v.pid, v)); return f; };
export const tellsEvents = once(() => hasEvents(data.rec));
const numberOf = once(() => { const n = new Map<string, number>(); for (const r of data.rec.roots) n.set(r.name, (n.get(r.name) ?? 0) + 1); return n; });
/** Shows the only event of a name, or all of them. */
const show = (name: string, root: Id) => { hideTip(); if (numberOf().get(name) === 1) openRoot(root); else go({ k: name, m: 'events', s: undefined }); };
const WHY = 'The event that ran the code that adds to it. That code was seen in the CPU samples, or where async work began. It is a good place to look, not a proof.';

export function FilledBy(p: { v: Holder }) {
  const f = filled(p.v);
  return <Show when={tellsEvents()}><div class="head"><h2>Filled by</h2><Show when={f.of.length}><Tag k="likely" why={WHY} /></Show></div>
    <For each={f.of}>{x => <div class="line"><Show when={x.name} fallback={<span>Outside any {noun(1)}</span>}><button class="link cut" onClick={() => show(x.name, x.root)}>{x.name}</button><Show when={x.all > 1}><span class="sub num cut">seen in {count(x.in)} of {count(x.all)}</span></Show></Show><span class="grow" /><span class="num">{x.share === undefined ? `×${count(x.hits)}` : pct(x.share)}</span></div>}</For>
    <p class="sub">{restsOn(f, p.v)}</p></Show>;
}

/** Of the processes that lived to the end. Nothing here when no variable has code to look at, such as in Python. */
export function LeftBehind(p: { keep: string }) {
  const k = snapshot(); if (!k || !tellsEvents() || !k.variables.some(v => v.code)) return null;
  const of = k.variables.map(filled), l = leftBehind(k, of), rose = k.n === 1 ? rises(data.rec, k.pids[0]) : [], none = k.variables.filter((_, i) => !of[i].of.some(x => x.share !== undefined));
  /** Only extra evidence: it says something when it ran in some of the times and not in others. */
  const beside = (name: string) => { const r = rose.find(r => r.name === name); return r?.ran && r.idle ? ` What stays rose ${count(r.rose)} of ${count(r.ran)} times that it ran, and ${count(r.idleRose)} of ${count(r.idle)} without it.` : ''; };
  const Row = (q: { name: string; note: string; bytes: number; dim?: boolean }) => <><span class="cut"><span class={q.dim ? 'sub' : 'strong'}>{q.name}</span> <span class="sub num">{q.note}</span></span><span class="num r">{q.dim ? '' : 'about '}{size(q.bytes)}</span><i class="meterbar"><i style={{ width: `${q.bytes / (l.total || 1) * 100}%` }} /></i></>;
  return <><Title t="Left behind by" tag={l.rows.length ? 'likely' : undefined} why="What stays in a variable counts for the events that ran the code that adds to it, by their share. A variable with no such share is not known." sub={k.ended ? 'what variables held when it ended' : 'what stays in variables at the end'} />
    <Some of={l.rows} most={4} keep={`${p.keep}|left`}>{r => <div class="left"><Show when={r.name} fallback={<div class="mrow plain"><Row name={`Outside any ${noun(1)}`} note="such as the start" bytes={r.bytes} /></div>}><button class="row mrow" onClick={() => show(r.name, r.root)}><Row name={r.name} note={numberOf().get(r.name)! > 1 ? `×${count(numberOf().get(r.name)!)}` : `#${r.root}`} bytes={r.bytes} /></button></Show>
      <p class="sub">It fills <span class="mono">{r.variables.slice(0, 4).join(', ')}</span>{r.variables.length > 4 ? ` and ${count(r.variables.length - 4)} more` : ''}.{beside(r.name)}</p></div>}</Some>
    <Show when={l.unknown > 0}><div class="left"><div class="mrow still"><Row dim name="Not known" note="" bytes={l.unknown} /></div>
      <Show when={none.length}><p class="sub">In <For each={none.slice(0, 3)}>{(v, i) => <>{i() ? ', ' : ''}<button class="link mono" onClick={() => showVariable(v)}>{v.name}</button> {size(v.bytes)}</>}</For>{none.length > 3 || k.smaller.n ? ' and smaller ones' : ''}. A click shows what was seen of each.</p></Show></div></Show>
    <p class="sub">These add up to the {size(l.total)} that variables hold. Not in it: {size(k.unnamed)} that no variable keeps, and {size(k.code)} of code and the like.</p></>;
}
