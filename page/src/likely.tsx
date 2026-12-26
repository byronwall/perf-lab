/** The events that were seen adding to a variable. */
import { For, Show } from 'solid-js';
import { count, data, noun, once } from './data.ts';
import { hasEvents, limitOf, seenAdding, type Adder } from '../../src/likely.ts';
import type { Holder } from '../../src/memory.ts';
import { go } from './state.ts';
import { hideTip, openRoot } from './ui.tsx';
import { Tag } from './memory.tsx';

const cache = new Map<Holder, Adder[]>();
const seen = (v: Holder) => { let l = cache.get(v); if (!l) cache.set(v, l = seenAdding(data.rec, v.pid, v)); return l; };
const tellsEvents = once(() => hasEvents(data.rec));
/** Shows the only event of a name, or all of them. */
export const show = ({ name, root }: Pick<Adder, 'name' | 'root'>) => { hideTip(); if (data.rec.roots.filter(r => r.name === name).length === 1) openRoot(root); else go({ k: name, m: 'events', s: undefined }); };
const WHY = 'How many CPU samples show that its run came to a line that adds: the sample is in a call from that line, or in a function that always comes to it. It counts time, not data.';

export function SeenAdding(p: { v: Holder }) {
  const l = seen(p.v), limit = limitOf(l, p.v);
  return <Show when={tellsEvents() && limit}><div class="head"><h2>Seen adding to it</h2><Show when={l.length}><Tag k="sampled" why={WHY} /></Show></div>
    <For each={l}>{x => <div class="line"><Show when={x.name} fallback={<span>Outside any {noun(1)}</span>}><button class="link cut" onClick={() => show(x)}>{x.name}</button></Show><span class="num sub">×{count(x.hits)}</span></div>}</For>
    <p class="sub">{limit}</p></Show>;
}
/** The same for an agent. */
export const seenText = (v: Holder) => { const l = seen(v), limit = limitOf(l, v); return !tellsEvents() || !limit ? [] : [`${l.length ? `Seen adding to it, by CPU samples: ${l.map(x => `${x.name || 'code outside any event'} ×${count(x.hits)}`).join(', ')}. ` : ''}${limit}`]; };
