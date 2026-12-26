/** What is on the heap at the end: the list with its map, and the page of one variable. All of it is from the snapshot. */
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { count, data, many, ms, once, pct, threadName } from './data.ts';
import { keeps, placeOf, size, verdict, type Holder, type Keeps } from '../../src/memory.ts';
import { go } from './state.ts';
import { cap, Copy, Head, hideTip, Lines, Some, tip } from './ui.tsx';
import { Bar, mem, Tag, Title } from './memory.tsx';

export const snapshot = once(() => keeps(data.rec, mem()));
/** The variables of the processes that lived to the end, then those of the others. */
const holders = once(() => { const k = snapshot(); return k ? [...k.variables, ...k.earlier?.variables ?? []] : []; });
export const holder = (i: number): Holder | undefined => holders()[i];
const groupOf = (v: Holder) => snapshot()!.variables.includes(v) ? snapshot()! : snapshot()!.earlier!;
const when = (v: Holder) => `${ms(v.end)}, ${groupOf(v).ended ? 'when its process ended' : 'the end'}`;
export const showKept = () => { hideTip(); go({ l: 1, m: 'memory', q: 'kept', s: undefined }); };
const pick = (v: Holder) => { hideTip(); go({ s: `h:${holders().indexOf(v)}` }); };

/* ---------- words ---------- */
const KIND = { text: 'Text', objects: 'Objects, without what is in them', lists: 'The lists and tables around it', numbers: 'Numbers', buffers: 'Buffers' };
const NO_NAME = 'No variable with a name keeps it. A function that waits can, or the runtime.', CODE = 'Functions, compiled code and the text of the source, and what Node itself keeps.';
/** The file and line, how many there are, and the process when there are more. */
const where = (v: Holder) => [placeOf(v), v.times > 1 ? `×${count(v.times)}` : '', data.rec.kept.length > 1 ? `process ${v.pid}` : ''].filter(Boolean).join(' ');
const an = (w: string) => `${/^[AEIOU]/i.test(w) ? 'An' : 'A'} ${w}`;
/** What it is, and how many entries it has. */
const says = (v: Holder) => {
  const { what, bytes, entries: n, sure } = v.largest, much = n === undefined ? '' : ` with ${sure === 'least' ? 'at least ' : sure === 'most' ? 'up to ' : ''}${n === 1 ? '1 entry' : `${count(n)} entries`}`;
  return `${v.times > 1 ? `The largest is ${an(what).toLowerCase().slice(0, -what.length)}${what}` : an(what)}${much}${n && n > 1 && sure === 'exact' ? `, about ${size(bytes / n)} each` : ''}${v.times > 1 ? `, ${size(bytes)} in all` : ''}.`;
};
const all = (v: Holder) => v.times > 1 ? `all ${count(v.times)}` : v.also.length ? 'only this one' : 'it';
const goes = (v: Holder) => { const most = v.frees >= v.bytes * 0.95; return `Clear ${all(v)}, and ${size(v.frees)} goes.${v.frees > v.bytes * 1.05 ? ' That is more than its size: what serves only it goes too.' : ''}${most ? v.also.length ? v.frees >= v.bytes ? ' These see the same data, but only through it:' : ' These also see a part of the same data:' : '' : v.also.length ? ' The rest is also kept elsewhere:' : ' Something with no name keeps the rest too.'}`; };
const agentText = (v: Holder, k: Keeps) => [`\`${v.name}\` in ${v.file}${v.line ? `:${v.line}` : ''} ${k.ended ? 'kept' : 'keeps'} ${size(v.bytes)} at the end of ${k.ended ? 'its process, in' : ''} a recording of \`${data.rec.meta.command}\`: ${pct(v.bytes / k.total)} of the ${size(k.total)} that ${k.n > 1 ? `${k.n} processes keep` : 'the program keeps'}. This is exact, from a heap snapshot.`,
  '', `${v.times > 1 ? `There are ${count(v.times)} such variables, all made at this line. ` : ''}${says(v)} ${goes(v).replace(/:$/, '.')}`, ...v.also.map(a => `- ${a.name} in ${a.file}${a.line ? `:${a.line}` : ''} holds ${size(a.bytes)} of the same data`),
  `In it: ${v.inside.map(x => `${KIND[x.kind].toLowerCase()} ×${count(x.n)} ${size(x.bytes)}`).join('; ')}.`, ...(v.copies ? [`Copies of the same text take ${size(v.copies)}.`] : []), ...(v.adds.length ? [`Lines that put something in it: ${v.adds.join(', ')}.`] : []), `${verdict(k)}.`,
  '', 'Say if it must keep all of this. If not, give it a limit, or let go of what is not used.', 'After the change, record again and compare:', `  node src/cli.ts explain ${data.dir}`].join('\n');

/* ---------- the map ---------- */
type Box<T> = { v: T; x: number; y: number; w: number; h: number };
/** Boxes as large as their numbers, as square as they can be. The list has the largest first. */
function squares<T extends { bytes: number }>(list: T[], x: number, y: number, w: number, h: number): Box<T>[] {
  const out: Box<T>[] = []; let left = list.reduce((s, v) => s + v.bytes, 0);
  for (let i = 0; i < list.length && left > 0 && w > 0 && h > 0;) {
    // One row along the shorter side: it takes more boxes as long as the worst of them gets better.
    const short = Math.min(w, h), area = w * h / left, worst = (sum: number, least: number) => { const deep = sum * area / short, wide = least * area / deep; return Math.max(deep / wide, wide / deep); };
    let n = 1, sum = list[i].bytes; while (i + n < list.length && worst(sum + list[i + n].bytes, list[i + n].bytes) <= worst(sum, list[i + n - 1].bytes)) sum += list[i + n++].bytes;
    const deep = sum * area / short; let along = 0;
    for (const v of list.slice(i, i + n)) { const wide = v.bytes / sum * short; out.push(w >= h ? { v, x, y: y + along, w: deep, h: wide } : { v, x: x + along, y, w: wide, h: deep }); along += wide; }
    if (w >= h) { x += deep; w -= deep; } else { y += deep; h -= deep; }
    left -= sum; i += n;
  }
  return out;
}
type Cell = { t: string; note?: string; bytes: number; v?: Holder; kids: { t: string; bytes: number }[] };
const cells = (k: Keeps): Cell[] => { const shown = k.variables.map((v): Cell => ({ t: v.name, note: where(v), bytes: v.bytes, v, kids: v.inside.map(x => ({ t: cap(x.kind), bytes: x.bytes })) })), few = shown.filter(c => c.bytes < k.total * 0.002);
  return [...shown.filter(c => !few.includes(c)), { t: 'No variable found', note: NO_NAME, bytes: k.unnamed, kids: [] }, { t: 'Code and the like', note: CODE, bytes: k.code, kids: [] }, { t: 'Smaller variables', bytes: k.smaller.bytes + few.reduce((s, c) => s + c.bytes, 0), kids: [] }].filter(c => c.bytes > 0).sort((x, y) => y.bytes - x.bytes); };
function MapOf(p: { k: Keeps }) {
  let el!: HTMLDivElement; const [s, set] = createSignal([0, 0]);
  onMount(() => { const o = new ResizeObserver(() => set([el.clientWidth, el.clientHeight])); o.observe(el); onCleanup(() => o.disconnect()); });
  const at = (b: Box<unknown>) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${Math.max(0, b.w - 1)}px`, height: `${Math.max(0, b.h - 1)}px` });
  const over = (c: Cell) => ({ onPointerMove: (e: PointerEvent) => tip(e, () => <><b>{c.t} <span class="right">{size(c.bytes)}</span></b><div class="sub">{c.note}</div><div>{pct(c.bytes / p.k.total)} of what it keeps.</div></>, 270), onPointerLeave: hideTip });
  const Inner = (q: { b: Box<Cell> }) => <><Show when={q.b.w > 46 && q.b.h > 32}><span class="cut"><b>{q.b.v.t}</b></span><span class="cut num">{size(q.b.v.bytes)}</span></Show>
    <Show when={q.b.w > 110 && q.b.h > 84}><For each={squares(q.b.v.kids.filter(x => x.bytes > q.b.v.bytes * 0.004), 5, 38, q.b.w - 11, q.b.h - 44)}>{x => <i class="kind" style={at(x)}><Show when={x.w > 52 && x.h > 34}><span class="cut">{x.v.t}</span><span class="cut num">{size(x.v.bytes)}</span></Show></i>}</For></Show></>;
  // The keys go through the list below, which has the same variables.
  return <div class="map" ref={el}><For each={squares(cells(p.k), 0, 0, s()[0], s()[1])}>{b => !b.v.v ? <div class="cell pale" style={at(b)} {...over(b.v)}><Inner b={b} /></div> : <button class="cell" tabIndex={-1} aria-label={`${b.v.t}, ${size(b.v.bytes)}`} style={at(b)} {...over(b.v)} onClick={() => pick(b.v.v!)}><Inner b={b} /></button>}</For></div>;
}

/* ---------- the list ---------- */
const Still = (p: { t: string; bytes: number; top: number; why?: string }) => <Show when={p.bytes > 0}><div class="mrow still" title={p.why}><span class="cut sub">{p.t}</span><span class="num r">{size(p.bytes)}</span><i class="meterbar"><i style={{ width: `${Math.min(100, p.bytes / p.top * 100)}%` }} /></i></div></Show>;
/** Threads with a heap of their own that the snapshot does not see. */
const unseen = once(() => data.rec.threads.flatMap((t, i) => mem().heaps[i].t.length > 0 && !(t.name === 'main' && data.rec.kept.some(k => k.pid === t.pid)) ? [threadName(i)] : []));
export function KeptList(p: { k: Keeps; keep: string }) {
  const k = p.k, top = Math.max(k.variables[0]?.bytes ?? 0, k.unnamed, k.code, 1);
  return <div class="memlist"><div class="verdict"><h1>{verdict(k)}</h1><p class="sub">{size(k.total - k.outside)} on the heap, {size(k.outside)} outside it. {k.ended ? '' : k.change === undefined ? 'Too few full collections ran to say if it grows.' : Math.abs(k.change) < 1e5 ? 'The heap stayed the same over the last half.' : `The heap ${k.change > 0 ? 'grew' : 'shrank'} by ${size(Math.abs(k.change))} over the last half.`}{unseen().length ? ` Not in it: ${unseen().slice(0, 3).join(', ')}${unseen().length > 3 ? ` and ${count(unseen().length - 3)} more` : ''}.` : ''}</p></div>
    <Title t="Snapshot" tag="exact" why={`Counted object by object, in ${k.n > 1 ? 'a snapshot of each process' : 'one snapshot of the heap'} at the end. ${size(k.recorder)} that only perf-lab kept is left out.`} sub={k.ended && k.n > 1 ? 'one of each process, at its end' : `only at ${ms(k.ended ? data.rec.kept[0].end : data.rec.meta.end)}, ${k.ended ? 'when it ended' : 'the end'}`} />
    <MapOf k={k} />
    <Some of={k.variables} most={5} keep={`${p.keep}|kept`}>{v => <Bar mono name={v.name} note={where(v)} bytes={v.bytes} top={top} pick={() => pick(v)} />}</Some>
    <Still t={many(k.smaller.n, 'smaller variable')} bytes={k.smaller.bytes} top={top} /><Still t="No variable found" why={NO_NAME} bytes={k.unnamed} top={top} /><Still t="Code and the like" why={CODE} bytes={k.code} top={top} />
    <Show when={k.earlier}>{e => <><Title t="Ended earlier" tag="exact" sub={e().n === 1 ? '1 process' : `${count(e().n)} processes`} /><p class="sub">Kept {size(e().total)}, {e().n === 1 ? 'at its own end' : 'each at its own end'}. That is not in the numbers above.</p><Some of={e().variables} most={3} keep={`${p.keep}|gone`}>{v => <Bar mono name={v.name} note={where(v)} bytes={v.bytes} top={e().variables[0].bytes} pick={() => pick(v)} />}</Some></>}</Show></div>;
}

/* ---------- one variable ---------- */
export function VariableInfo(p: { v: Holder }) {
  const v = p.v, k = groupOf(v), grows = v.adds.filter(n => Math.abs(n - v.line) > 2);
  return <><div class="fixhead"><span class="kick gap"><Tag k="exact" />at {when(v)}</span><h1 class="mono wrap">{v.name} <span class="sub">{placeOf(v)}</span></h1>
      <div class="save"><div><strong class="num">{size(v.bytes)}</strong></div><span class="sub">{pct(v.bytes / k.total)} of what {k.n > 1 ? `${k.n} processes ${k.ended ? 'kept' : 'keep'}` : k.ended ? 'it kept' : 'it keeps'}{v.times > 1 ? `, in ${count(v.times)} variables made at this line` : ''}</span></div><div class="acts"><Copy label="Copy for an agent" text={() => agentText(v, k)} /></div></div>
    <p class="why">{says(v)} {goes(v)}</p>
    <For each={v.also}>{a => { const o = k.variables.find(x => x.pid === v.pid && x.name === a.name && x.file === a.file && x.line === a.line), body = <><b class="mono">{a.name}</b> <span class="sub">{placeOf(a)}</span></>; return <Show when={o} fallback={<div class="line"><span class="cut">{body}</span><span class="grow" /><span class="num bytes">{size(a.bytes)}</span></div>}><button class="row two" onClick={() => pick(o!)}><span class="cut">{body}</span><span class="num">{size(a.bytes)}</span></button></Show>; }}</For>
    <Head t="What is in it" sub={v.times > 1 ? `in all ${count(v.times)}` : undefined} /><For each={v.inside}>{x => <div class="line"><span class="cut">{KIND[x.kind]}</span><span class="sub num times">×{count(x.n)}</span><span class="grow" /><span class="num bytes">{size(x.bytes)}</span></div>}</For>
    <Show when={v.copies >= v.bytes * 0.01}><p class="sub">The same text is there more than once. The copies take {size(v.copies)}.</p></Show>
    <Show when={v.alike >= v.bytes * 0.01}><p class="sub"><Tag k="likely" why="Their size and their first 1,024 letters are equal. The snapshot does not show the rest." /> Copies of long texts take {size(v.alike)} more.</p></Show>
    <Show when={v.line} fallback={<p class="sub">{v.file ? 'Its line is not known. The code that ran can differ from the file, or the name is not in it.' : v.name.startsWith('globalThis') ? 'It is on the global object. Its line is not known.' : 'Its file is not known: a tool made this code while the program ran.'}</p>}><Head t="The code" sub={grows.length ? 'where it is made, and where it is filled' : 'where it is made'} /><Lines of={v} around={2} /><For each={grows.slice(0, 3)}>{line => <Lines of={{ file: v.file, line }} around={2} />}</For>
      <Show when={grows.length > 3}><p class="sub">It is also filled at line {grows.slice(3).join(', ')}.</p></Show></Show></>;
}
