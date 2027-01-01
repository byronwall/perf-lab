/** Memory on the page: the state of its lane in the timeline and in an event, the lane of an event, the list and the parts of the
 *  inspector, and the lines that it adds elsewhere. Each number carries a tag that says how it is known. */
import { createMemo, For, Show, type JSX } from 'solid-js';
import { brief, count, data, fnName, later, many, ms, noun, once, pct, S, threadName } from './data.ts';
import { allocators, memory, size, type Big, type Fact } from '../../src/memory.ts';
import { colorOf, P } from './look.ts';
import { fnKey } from './weights.ts';
import { evs, stepMode, type Ev } from './evs.ts';
import { at, go, range } from './state.ts';
import { card, Code, Head, hideTip, Place, RootCard, Seg, Some, threadOf, tip } from './ui.tsx';
import { holder, KeptList, showKept, snapshot, VariableInfo } from './kept.tsx';
import { onlyWalk, why as walkWhy } from './walk.tsx';
import { place, short } from './lane.ts';
import type { Id } from '../../src/recording.ts';

const END = () => data.rec.meta.end || 1;
export const mem = once(() => memory(data.rec));
export const tracked = once(() => mem().hasHeap || mem().hasRam);
/** The heap says the most. Python does not tell it, so there the lane shows the RAM of the process. */
export const heapLines = once(() => mem().hasHeap ? mem().heaps : [...mem().rams.values()]);
export const laneName = () => mem().hasHeap ? 'Heap' : 'RAM';
export const peakAll = once((): Fact => mem().hasHeap ? mem().peakHeap(0, END()) : mem().peakRam(0, END()));
const whole = once(() => mem().byRoot());

/* ---------- the open lane ---------- */
/** `l`: the lane of the timeline is open. `le`: the lane of an event. */
export const laneOpen = () => tracked() && at('l') === '1';
export const eventLaneOpen = () => tracked() && at('le') === '1';
/** The list on the right says what the open lane shows. */
export const openLaneNow = () => { hideTip(); go({ l: 1, m: 'memory', s: undefined }); };
export const closeLane = () => { hideTip(); go({ l: undefined, m: at('m') === 'memory' ? undefined : at('m'), s: /^[agh]:/.test(at('s') ?? '') ? undefined : at('s') }); };

/* ---------- how a number is known ---------- */
const KNOWN = { measured: ['Measured', 'Read from the running program.'], exact: ['Exact', 'Counted object by object, in a snapshot of the heap at the end of the process.'], sampled: ['Sampled', 'One of each 128 KB that the program made was looked at.'], likely: ['Likely', 'Worked out from what ran at the same time. It is a good place to look, not a proof.'], bound: ['At most', 'The real number can be lower, and is not higher.'] } as const;
export const Tag = (p: { k: keyof typeof KNOWN; why?: string }) => <span class={`tag ${p.k}`} onPointerMove={e => tip(e, () => <><b>{KNOWN[p.k][0]}</b><div>{p.why ?? (p.k === 'exact' && onlyWalk() ? walkWhy() : KNOWN[p.k][1])}</div></>, 260)} onPointerLeave={hideTip}>{KNOWN[p.k][0]}</span>;
export const WHY_BIG = 'The size and the time are measured. The function is likely: it is the one that was on the CPU the most in that time.';

/* ---------- large allocations ---------- */
export type BigAt = Big & { i: number };
export const bigs = once((): BigAt[] => mem().hasHeap ? mem().large().map((b, i) => ({ ...b, i })) : []);
export const bigsIn = (t0: number, t1: number, root?: Id) => bigs().filter(b => b.t1 >= t0 && b.t0 <= t1 && (root === undefined || b.root === root));
/** The first n to mark in a lane, of a list with the largest first. The one that is selected is always one of them. */
export const toMark = (l: BigAt[], n: number) => { const s = at('s'), had = l.find(b => s === `g:${b.i}`); return had ? [had, ...l.filter(b => b !== had).slice(0, n - 1)] : l.slice(0, n); };
/** The likely function. Where no sample shows one, that is what it says. */
export const bigName = (b: Big) => b.frame >= 0 ? brief(fnName(b.frame)).replace(/^callback of /, 'in ') : 'function not seen';
const eventName = (r: Id) => r >= 0 ? `${data.rec.roots[r].name} #${r}` : `Outside any ${noun(1)}`;

/* ---------- what each event made ---------- */
/** The bytes that an event made on the heap, or, where only RAM is known, how far it rose: in a time, or in all. */
const amounts = (r?: readonly [number, number]): ((e: Ev) => number) => {
  if (mem().hasHeap) { const v = r ? mem().byRoot(...r) : whole(); return e => v[e.root]; }
  const v = evs().map(e => { const th = threadOf(e.root), t0 = Math.max(e.t0, r?.[0] ?? 0), t1 = Math.min(e.t1, r?.[1] ?? Infinity); return th < 0 || t1 < t0 ? 0 : mem().ramRise(t0, t1, data.rec.threads[th].pid); });
  return e => v[e.i];
};
/** In the time that is shown. */
export const madeBy = later(() => amounts(S.scope().range ?? undefined));
const madeInAll = later(() => amounts());

/* ---------- one line for the inspector and the cards ---------- */
export const allocated = (i: Id) => mem().hasHeap && whole()[i] >= 1000 ? ` · allocated about ${size(whole()[i])}` : '';
/** Less than 100 KB is not worth a line, and near what the recorder can tell. */
export const madeIn = (th: Id, t0: number, t1: number) => { const b = mem().made(th, t0, t1); return b >= 1e5 ? b : 0; };
export const freed = (th: Id, t0: number, t1: number) => mem().freed(t0, t1, th);
const collected = (t0: number, t1: number, th?: Id) => { const l = mem().collections(t0, t1, th); return { n: l.length, us: l.reduce((s, g) => s + Math.min(t1, g.t1) - Math.max(t0, g.t0), 0), most: l.reduce((s, g) => Math.max(s, g.t1 - g.t0), 0) }; };
/** For an event: what it allocated, what the heap was, and the collections while it was open. */
export function MemoryFacts(p: { i: Id }) {
  const r = data.rec.roots[p.i], t1 = r.t1 < 0 ? END() : r.t1, th = threadOf(p.i), h = th >= 0 && mem().heaps[th].t.length > 0, gc = th >= 0 ? collected(r.t0, t1, th) : { n: 0, us: 0 };
  return <><Show when={h}><dt>Allocated</dt><dd class="num">about {size(whole()[p.i])}</dd><dt>Heap</dt><dd class="num">{size(mem().heapAt(r.t0, th))} at its start, {size(mem().heapAt(t1, th))} at its end</dd></Show>
    <Show when={!h && th >= 0 && mem().hasRam}><dt>RAM</dt><dd class="num">{size(mem().ramAt(t1, data.rec.threads[th].pid))} at its end</dd></Show>
    <Show when={gc.n}><dt>Collected</dt><dd class="num">{many(gc.n, 'time')} while it was open, {ms(gc.us)}</dd></Show></>;
}

/* ---------- who allocates ---------- */
const makers = once(() => allocators(data.rec));
export const seesAllocs = () => makers().sum > 0;
export const allocator = (f: Id) => { const k = fnKey(f), bytes = makers().list.reduce((s, x) => s + (fnKey(x.f) === k ? x.bytes : 0), 0); return bytes ? { bytes, share: bytes / makers().sum } : undefined; };
/** With a range, each slice of the sampler that has a part in it counts whole. */
export function WhatAllocates(p: { most: number; t?: string; range?: [number, number] }) {
  const { list, rest, sum, from, to } = p.range ? allocators(data.rec, undefined, p.range) : makers(), more = p.range && sum > 0 && (from < p.range[0] || to > p.range[1]) ? [Math.min(from, p.range[0]), Math.max(to, p.range[1])] : undefined;
  return <Show when={sum > 0} fallback={p.range && <p class="sub">No sample shows which function made objects in this time.</p>}><Head t={p.t ?? 'What allocates'} sub={p.range ? undefined : 'whole recording'}><Tag k="sampled" /></Head><Show when={more}>{m => <p class="sub">From {ms(m()[0])} to {ms(m()[1])}, more than is selected: the samples are kept in slices of time.</p>}</Show><Some of={list.filter(x => x.bytes > sum * 0.002)} most={p.most}>{x => <div class="line"><Place f={x.f} /><span class="grow" /><span class="num sub share">{pct(x.bytes / sum)}</span><span class="num bytes">{size(x.bytes)}</span></div>}</Some>
    <Show when={rest > sum * 0.01}><div class="line sub"><span class="cut">Libraries and the runtime</span><span class="grow" /><span class="num share">{pct(rest / sum)}</span><span class="num bytes">{size(rest)}</span></div></Show></Show>;
}

/* ---------- the list "Memory" ---------- */
export const Title = (p: { t: string; tag: keyof typeof KNOWN; why?: string; sub?: string }) => <div class="head"><h2>{p.t}</h2><Tag k={p.tag} why={p.why} /><Show when={p.sub}><span class="sub cut">{p.sub}</span></Show></div>;
export const Bar = (p: { name: string; /** The name is one of the code. */ mono?: boolean; note?: string; bytes: number; top: number; plus?: boolean; pick: () => void; why?: string; card?: () => JSX.Element }) => <button class="row mrow" title={p.why} {...p.card ? card(p.card) : {}} onClick={() => p.pick()}>
  <span class="cut"><span class={p.mono ? 'mono' : 'strong'}>{p.name}</span> <span class="sub num">{p.note}</span></span><span class="num r">{p.plus ? '+' : ''}{size(p.bytes)}</span><i class="meterbar"><i style={{ width: `${p.bytes / p.top * 100}%` }} /></i></button>;
/** Large allocations of one function in the events of one name, as one line. The largest stands for them. */
const together = (l: BigAt[]) => { const by = new Map<string, { b: BigAt; n: number; bytes: number }>(); for (const b of l) { const k = `${b.frame >= 0 ? fnKey(b.frame) : ''}|${b.root < 0 ? '' : data.rec.roots[b.root].name}`, had = by.get(k); if (had) { had.n++; had.bytes += b.bytes; } else by.set(k, { b, n: 1, bytes: b.bytes }); } return [...by.values()].sort((x, y) => y.bytes - x.bytes); };
type ListOf = { of: Ev[]; open: (e: Ev) => void; keep: string };
export const memoryMode = () => !snapshot() || at('q') === 'made' || at('t') && at('q') !== 'kept' ? 'made' : 'kept';
/** With a snapshot there are two lists. A zoom asks what made it, because the snapshot knows only the end. */
export function MemoryList(p: ListOf) {
  return <Show when={snapshot()} fallback={<Made {...p} />}>{k => <><div class="modes"><Seg of={[['kept', 'What is in it'], ['made', 'What made it']]} on={memoryMode()} pick={q => go({ q }, 'replace')} /></div><Show when={memoryMode() === 'kept'} fallback={<Made {...p} />}><KeptList k={k()} keep={p.keep} /></Show></>}</Show>;
}
/** What made the memory, in the time that is shown. */
function Made(p: ListOf) {
  const [t0, t1] = S.scope().range ?? [0, END()], m = mem(), ram = m.peakRam(t0, t1), gc = collected(t0, t1), made = m.madeAll(t0, t1), of = madeBy();
  const out = Math.max(0, ...data.rec.memory.filter(x => x.t >= t0 && x.t <= t1).map(x => x.buffers));
  // In a zoom, a large allocation counts only what it made inside the zoom.
  const big = together(bigsIn(t0, t1).map(b => ({ ...b, bytes: m.madeOf(b, t0, t1) })).filter(b => b.bytes >= 1e6));
  const most = createMemo(() => stepMode() ? [] : p.of.filter(e => of(e) >= 1e5).sort((x, y) => of(y) - of(x))), top = () => most()[0] ? of(most()[0]) : 1;
  return <div class="memlist">
    <Show when={m.hasHeap} fallback={<div class="verdict"><h1>{m.hasRam ? `Up to ${size(ram.v)} of RAM` : 'No memory was read'}</h1><p class="sub">This program tells its RAM, not its heap. {gc.n ? `${many(gc.n, 'collection')} took ${ms(gc.us)}.` : ''}</p></div>}>
      <div class="verdict"><h1>It made {size(made)}</h1><p class="sub">Collections freed {size(m.freed(t0, t1))}{gc.n ? ` and stopped it for ${ms(gc.us)}, ${pct(gc.us / (t1 - t0 || 1))} of the time` : ''}.{m.freedByUs(t0, t1) >= 1e5 ? ` The collections that perfly ran freed ${size(m.freedByUs(t0, t1))} more.` : ''}</p>
        <Show when={!snapshot() && data.rec.threads.some(t => t.runtime === 'node')}><p class="sub">Which variables keep memory at the end is not recorded. Record again with <code>--heap</code> to see it.</p></Show></div></Show>
    <Show when={big.length}><Title t="Large allocations" tag="measured" why={WHY_BIG} sub="function is likely" />
      <Some of={big} most={4} keep={`${p.keep}|big`}>{g => <Bar name={bigName(g.b)} note={`${g.n > 1 ? `×${g.n} ` : ''}${g.b.root >= 0 ? data.rec.roots[g.b.root].name : `no ${noun(1)}`}`} why={g.n > 1 ? `${g.n} times. The largest is ${size(g.b.bytes)}, and a click shows it.` : undefined} bytes={g.bytes} top={big[0].bytes} pick={() => go({ s: `g:${g.b.i}` })} />}</Some></Show>
    <Show when={most().length}><Title t={m.hasHeap ? 'Made most' : 'Raised RAM most'} tag="measured" why={m.hasHeap ? 'The heap is read between the steps of the program. What it grew by counts for the event that ran.' : 'How far RAM rose above where it stood when the event began. Events that ran together share a rise.'} />
      <Some of={most()} most={5} keep={`${p.keep}|m`}>{e => <Bar name={e.name} note={`#${e.root}`} bytes={of(e)} top={top()} card={() => <RootCard i={e.root} />} pick={() => p.open(e)} />}</Some></Show>
    <Show when={seesAllocs()} fallback={<p class="sub">This recorder does not see which function makes objects.</p>}><div class="pad0"><WhatAllocates most={8} t="Functions that made it" range={S.scope().range ?? undefined} /></div></Show>
    <Show when={m.hasHeap && (m.hasRam || out >= 5e6)}><Head t="Outside the heap" /><dl class="kv2 wide">
      <Show when={out >= 5e6}><dt>Buffers</dt><dd class="num">{size(out)} <span class="sub">at most</span></dd></Show>
      <Show when={m.hasRam}><dt>Most RAM</dt><dd class="num">{size(ram.v)} <span class="sub">at {ms(ram.t)}, with the recorder{m.rams.size > 1 ? `, ${m.rams.size} processes` : ''}</span></dd></Show></dl></Show></div>;
}

/* ---------- one large allocation, one moment ---------- */
/** A time in words, on the clock of what is shown: of the event that is open, else of the recording. */
const clock = (t: number) => { const r = at('r'), d = t - (r === undefined ? 0 : data.rec.roots[+r]?.t0 ?? 0); return d < 0 ? `${ms(-d)} before it began` : `at ${ms(d)}`; };
/** A part of the inspector that the lane selects: `g:` a large allocation, `a:` a time, `h:` a variable. */
export const memoryPart = (s: string) => { const m = /^([agh]):(\d+)$/.exec(s); return m && tracked() && (m[1] === 'a' || (m[1] === 'h' ? holder(+m[2]) : bigs()[+m[2]])) ? s : undefined; };
export const MemoryPart = (p: { s: string; open: (e: Ev) => void }) => <Show when={p.s[0] === 'g'} fallback={<Show when={p.s[0] === 'h' && holder(+p.s.slice(2))} fallback={<Moment t={+p.s.slice(2)} open={p.open} />}>{v => <VariableInfo v={v()} />}</Show>}><BigInfo b={bigs()[+p.s.slice(2)]} /></Show>;
function BigInfo(p: { b: BigAt }) {
  const b = p.b, r = b.root >= 0 ? data.rec.roots[b.root] : undefined, inEvent = () => data.rec.roots[+at('r')!] !== undefined, gap = Math.max(b.t1 - b.t0, 2000);
  const zoom = () => go(inEvent() ? { z: range(Math.max(0, b.t0 - gap - data.rec.roots[+at('r')!].t0), b.t1 + gap - data.rec.roots[+at('r')!].t0) } : { t: range(Math.max(0, b.t0 - gap), Math.min(END(), b.t1 + gap)) });
  return <><div class="fixhead"><span class="kick gap"><Tag k="measured" />{clock(b.t0)}, in {ms(b.t1 - b.t0)}</span><div class="save"><div><strong class="num">+{size(b.bytes)}</strong></div><span class="sub">made on the heap{r && whole()[b.root] >= b.bytes ? `, ${pct(b.bytes / whole()[b.root])} of what ${inEvent() && +at('r')! !== b.root ? `#${b.root}` : `this ${noun(1)}`} made` : ''}</span></div>
      <div class="acts"><Show when={r && !inEvent()}><button class="btn primary" onClick={() => go({ r: b.root, s: `g:${b.i}`, z: undefined, x: undefined, le: 1 })}>Open the {noun(1)}</button></Show><button class="btn" onClick={zoom}>Zoom to it</button></div></div>
    <p class="why">{r ? <>{r.name} <span class="sub num">#{b.root}</span> ran then.</> : `It ran outside any ${noun(1)}.`}</p>
    <Show when={b.frame >= 0} fallback={<p class="sub">No function of your code was seen then{b.of ? ` in ${many(b.of, 'sample')}` : ''}, so none is named.</p>}><div class="head"><h2>The code</h2><Tag k="likely" why="The function of your code that was on the CPU the most in that time." /><Place f={b.frame} /></div>
      <p class="sub">It was on the CPU in {count(b.hits)} of {many(b.of, 'sample')} during these {ms(b.t1 - b.t0)}.</p><Code f={b.frame} around={4} /></Show></>;
}
/** A click on the open lane. The total is known there. */
function Moment(p: { t: number; open: (e: Ev) => void }) {
  const m = mem(), heap = m.hasHeap, now = heap ? m.heapAt(p.t) : m.ramAt(p.t), known = m.knowsStays(p.t), stays = Math.min(now, m.staysAt(p.t)), unknown = m.unknownAt(p.t);
  const of = madeInAll(), open = evs().filter(e => !e.step && e.t0 <= p.t && e.t1 >= p.t).sort((x, y) => of(y) - of(x)), big = bigs().filter(b => b.t0 <= p.t && b.t1 >= p.t - 1e6).sort((x, y) => y.bytes - x.bytes);
  // With nothing there at all, the program was not running.
  const none = () => now === 0 ? p.t > Math.min(...data.rec.memory.map(x => x.t)) ? 'The program had ended.' : 'Nothing was read yet.' : undefined;
  return <><div class="fixhead"><span class="kick gap"><Tag k="measured" />{clock(p.t)}</span><div class="save"><div><strong class="num">{size(now)}</strong></div><span class="sub">{heap ? 'on the heap in all' : 'of RAM in all, with the recorder'}</span></div></div>
    <Show when={known && now > 0} fallback={<p class="sub">{none() ?? (m.fulls(0, p.t).length ? 'No full collection ran near this time, so what stays is not known.' : 'No full collection had run yet, so what stays is not known.')}</p>}><div class="cbar tall"><span style={{ width: `${stays / now * 100}%`, background: 'var(--c-memory)' }} /><span style={{ width: `${100 - stays / now * 100}%`, background: 'color-mix(in srgb, var(--c-memory) 38%, var(--panel))' }} /></div>
      <dl class="kv2 wide"><dt>Stays</dt><dd class="num">{size(stays)} <span class="sub">{heap ? 'after a full collection' : 'the lowest from here on'}</span></dd><dt>Can go</dt><dd class="num">{size(Math.max(0, now - stays - unknown))}</dd>
        <Show when={unknown >= 1e5}><dt>Not known</dt><dd class="num">{size(unknown)} <span class="sub">no full collection ran near it</span></dd></Show></dl></Show>
    <Show when={snapshot() && now > 0}><p class="sub">What was in it then is not known. {snapshot()!.ended ? 'Each snapshot is from the end of its process. ' : `The snapshot is at ${ms(END())}, the end. `}<button class="link" onClick={showKept}>Show the snapshot</button></p></Show>
    <Show when={big.length}><Title t="In the second before" tag="measured" why={WHY_BIG} sub="function is likely" /><Some of={big} most={4}>{b => <Bar name={bigName(b)} note={eventName(b.root)} plus bytes={b.bytes} top={big[0].bytes} pick={() => go({ s: `g:${b.i}` })} />}</Some></Show>
    <Show when={open.length} fallback={<p class="sub">No {noun(1)} was open.</p>}><Head t="Open at that moment" n={open.length} sub={heap ? 'and all that each made' : 'and how far RAM rose in each'} /><Some of={open} most={5}>{e => <button class="row two" {...card(() => <RootCard i={e.root} />)} onClick={() => p.open(e)}><span class="cut">{e.name} <span class="sub num">#{e.root}</span></span><span class="num">{size(of(e))}</span></button>}</Some></Show></>;
}
/** In an event: its large allocations. */
export function EventBigs(p: { i: Id }) {
  const l = () => bigsIn(-Infinity, Infinity, p.i).sort((x, y) => y.bytes - x.bytes), t0 = () => data.rec.roots[p.i].t0;
  return <Show when={l().length}><Title t="Large allocations" tag="measured" why={WHY_BIG} sub="function is likely" /><Some of={l()} most={3}>{b => <Bar name={bigName(b)} note={`at ${ms(Math.max(0, b.t0 - t0()))}`} plus bytes={b.bytes} top={l()[0].bytes} pick={() => go({ s: `g:${b.i}` })} />}</Some></Show>;
}

/* ---------- lanes ---------- */
/** What each thread held at a time, for a tip. */
export function MemoryAt(p: { t: number; th?: Id; /** Times count from here. */ zero?: number }) {
  const m = mem(), g = () => m.collections(p.t - END() / 2000, p.t + END() / 2000, p.th).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0))[0];
  const list = () => data.rec.threads.map((_, i) => ({ i, v: m.heapAt(p.t, i) })).filter(x => x.v > 0 && (p.th === undefined || x.i === p.th)).sort((x, y) => y.v - x.v).slice(0, 5);
  return <><b>At {ms(p.t - (p.zero ?? 0))}</b><div class="kv"><Show when={m.hasHeap}><Show when={list().length > 1}><span>Heap, all</span><span>{size(m.heapAt(p.t))}</span></Show><For each={list()}>{x => <><span>Heap of {threadName(x.i)}</span><span>{size(x.v)}</span></>}</For></Show><Show when={m.hasRam}><span>RAM, with the recorder</span><span>{size(m.ramAt(p.t, p.th === undefined ? undefined : data.rec.threads[p.th].pid))}</span></Show></div>
    <Show when={g()}>{g => <div>A collection took {ms(g().t1 - g().t0)}{g().before > g().after ? ` and freed ${size(g().before - g().after)}` : ''}.</div>}</Show></>;
}
export const MEM = 34, MEM_OPEN = 124;
/** Above the picture of the open lane: two rows of names. */
const NAMES = 36;
const measure = once(() => { const c = document.createElement('canvas').getContext('2d')!; c.font = '11px "Inter Variable", sans-serif'; return (t: string) => c.measureText(t).width; });
/** The heap of the thread of an event, from its lowest to its highest in the time that is shown. Open, it names the large allocations. */
export function MemoryLane(p: { i: Id; y: number; left: number; w: number; win: [number, number]; x: (t: number) => number; t: (x: number) => number; busy: boolean }) {
  const open = eventLaneOpen, H = () => open() ? MEM_OPEN : MEM;
  const th = createMemo(() => { const t = threadOf(p.i); return t < 0 ? 0 : t; }), heap = () => mem().heaps[th()].t.length > 0, line = () => heap() ? mem().heaps[th()] : mem().rams.get(data.rec.threads[th()].pid);
  const pts = createMemo(() => {
    const l = line(), [t0, t1] = p.win; if (!l) return []; const at = (t: number) => heap() ? mem().heapAt(t, th()) : mem().ramAt(t, data.rec.threads[th()].pid);
    let out: [number, number][] = []; for (let i = 0; i < l.t.length && l.t[i] <= t1; i++) if (l.t[i] >= t0) out.push([l.t[i], l.v[i]]);
    if (out.length > 1500) { const n = 500, b = mem().bins(t0, t1, n, [l]); out = Array.from({ length: n }, (_, k) => [[t0 + (k + 0.3) * (t1 - t0) / n, b.lo[k]], [t0 + (k + 0.7) * (t1 - t0) / n, b.hi[k]]] as [number, number][]).flat(); }
    // Before the first reading and after the last one nothing is known.
    for (const [t, put] of [[t0, 'unshift'], [t1, 'push']] as const) { const v = at(t); if (v) out[put]([t, v]); }
    return out;
  });
  /** A change of under 1 MB must not look like a mountain. */
  const ends = createMemo(() => { const v = pts().map(q => q[1]), lo = Math.min(...v), hi = Math.max(...v), room = Math.max(0, 1e6 - (hi - lo)) / 2; return { lo, hi, from: Math.max(0, lo - room), to: hi + room }; });
  const y = (v: number) => p.y + H() - 3 - (v - ends().from) / (ends().to - ends().from || 1) * (H() - (open() ? NAMES + 10 : 6));
  const path = () => pts().map(([t, v], i) => `${i ? 'L' : 'M'}${p.x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  /** The height of the line that is drawn, at a time. */
  const onLine = (t: number) => { const l = pts(), j = l.findIndex(q => q[0] >= t); if (j <= 0) return y(l[j < 0 ? l.length - 1 : 0]?.[1] ?? 0); const [a, b] = [l[j - 1], l[j]]; return y(a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0] || 1)); };
  const flags = createMemo(() => {
    if (!open() || !pts().length) return [];
    const of = toMark(bigsIn(p.win[0], p.win[1], p.i).filter(b => b.thread === th()).sort((a, b) => b.bytes - a.bytes), 14);
    return place(of.map(b => { const t = (b.t0 + b.t1) / 2, mx = Math.max(4, Math.min(p.w - 4, p.x(t))), name = `+${size(b.bytes)} ${short(bigName(b), 24)}`; return { i: b.i, mx, name, w: measure()(name), y: onLine(Math.max(p.win[0], Math.min(p.win[1], t))) }; }), 4, p.w - 4);
  });
  const timeAt = (e: MouseEvent) => p.t(Math.max(0, Math.min(p.w, e.clientX - (e.currentTarget as SVGElement).getBoundingClientRect().left)));
  const move = (e: PointerEvent) => { if (p.busy) return; const t = timeAt(e); tip(e, () => <MemoryAt t={t} th={th()} zero={data.rec.roots[p.i].t0} />, 260); };
  /** A closed lane opens. In an open one, a click shows that time. */
  const click = (e: MouseEvent) => { hideTip(); if (open()) go({ s: `a:${Math.round(timeAt(e))}` }); else go({ le: 1 }); };
  return <><foreignObject x="4" y={p.y} width={p.left - 8} height={H()}>
      <button class="evlane" classList={{ open: open() }} aria-expanded={open()} onClick={() => { hideTip(); go({ le: open() ? undefined : 1 }); }}><span class="name"><Chevron open={open()} />{heap() ? 'Heap' : 'RAM'}<Show when={pts().length}><span class="sub num">{size(ends().lo)} to {size(ends().hi)}</span></Show></span></button></foreignObject>
    <Show when={open() && flags().length}><foreignObject x="18" y={p.y + 30} width={p.left - 22} height="22"><div class="evkey"><span class="tri">▲</span>Size<Tag k="measured" />Function<Tag k="likely" why={WHY_BIG} /></div></foreignObject></Show>
    <g transform={`translate(${p.left} 0)`} clip-path="url(#plot)"><rect class="evplot" x="0" y={p.y} width={p.w} height={H()} fill={P().grid} fill-opacity=".6" onPointerMove={move} onPointerLeave={hideTip} onClick={click} />
      <Show when={pts().length}><g pointer-events="none"><path d={`${path()}V${p.y + H()}H${p.x(pts()[0][0]).toFixed(1)}Z`} fill={P().memory} fill-opacity=".35" /><path d={path()} fill="none" stroke={P().memory} stroke-width="1.5" stroke-linejoin="round" />
        <For each={mem().collections(p.win[0], p.win[1], th())}>{g => <rect x={p.x(Math.max(p.win[0], g.t0))} width={Math.max(1.5, p.x(Math.min(p.win[1], g.t1)) - p.x(Math.max(p.win[0], g.t0)))} y={p.y + H() - 4} height="4" fill={colorOf('gc')} />}</For></g></Show>
      <Show when={/^a:/.test(at('s') ?? '') && pts().length}><g pointer-events="none"><line x1={p.x(+at('s')!.slice(2))} x2={p.x(+at('s')!.slice(2))} y1={onLine(+at('s')!.slice(2))} y2={p.y + H()} stroke={P().accent} stroke-width="1.5" /><circle cx={p.x(+at('s')!.slice(2))} cy={onLine(+at('s')!.slice(2))} r="4" fill={P().accent} /></g></Show>
      <For each={flags()}>{f => <Show when={f.row >= 0}><line x1={f.mx} x2={f.mx} y1={p.y + 18 + f.row * 15} y2={f.y - 9} stroke={P().faint} pointer-events="none" /></Show>}</For>
      <For each={flags()}>{f => <g class="evflag" onClick={() => { hideTip(); go({ s: `g:${f.i}` }); }}>
        <Show when={f.row >= 0}><rect x={f.tx - 3} y={p.y + 3 + f.row * 15} width={f.w + 6} height="15" rx="3" /><text x={f.tx} y={p.y + 11 + f.row * 15} fill={at('s') === `g:${f.i}` ? P().accent : P().ink} dominant-baseline="middle">{f.name}</text></Show>
        <rect class="hitmark" x={f.mx - 7} y={f.y - 11} width="14" height="13" /><path d={`M${f.mx} ${f.y - 8}l4 7h-8z`} fill={at('s') === `g:${f.i}` ? P().accent : P().ink} /></g>}</For></g></>;
}
export const Chevron = (p: { open: boolean }) => <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={p.open ? 'M2 3.5 5 6.5l3-3' : 'M3.5 2l3 3-3 3'} /></svg>;
