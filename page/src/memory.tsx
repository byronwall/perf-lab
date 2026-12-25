/** Memory on the page: a lane of the timeline, a lane of an event, a list, and the lines that the inspector adds. */
import { createMemo, For, Show } from 'solid-js';
import { count, data, isOwn, many, ms, noun, once, pct, S, threadName } from './data.ts';
import { allocators, memory, size, type Fact } from '../../src/memory.ts';
import { colorOf, P } from './look.ts';
import { fnKey } from './weights.ts';
import { stepMode, type Ev } from './evs.ts';
import { card, Head, hideTip, Place, RootCard, Some, threadOf, tip } from './ui.tsx';
import type { Id } from '../../src/recording.ts';

const END = () => data.rec.meta.end || 1;
export const mem = once(() => memory(data.rec));
export const tracked = once(() => mem().hasHeap || mem().hasRam);
/** The heap says the most. Python does not tell it, so there the lane shows the RAM of the process. */
export const heapLines = once(() => mem().hasHeap ? mem().heaps : [...mem().rams.values()]);
export const laneName = () => mem().hasHeap ? 'Heap' : 'RAM';
export const peakAll = once((): Fact => mem().hasHeap ? mem().peakHeap(0, END()) : mem().peakRam(0, END()));
const whole = once(() => mem().byRoot());

/* ---------- one line for the inspector and the cards ---------- */
export const allocated = (i: Id) => mem().hasHeap && whole()[i] >= 1000 ? ` · allocated about ${size(whole()[i])}` : '';
/** Less than 100 KB is not worth a line, and near what the recorder can tell. */
export const madeIn = (th: Id, t0: number, t1: number) => { const b = mem().made(th, t0, t1); return b >= 1e5 ? b : 0; };
export const freed = (th: Id, t0: number, t1: number) => mem().collections(t0, t1, th).reduce((s, g) => s + (g.before >= 0 ? Math.max(0, g.before - g.after) : 0), 0);
const collected = (t0: number, t1: number, th?: Id) => { const l = mem().collections(t0, t1, th); return { n: l.length, us: l.reduce((s, g) => s + Math.min(t1, g.t1) - Math.max(t0, g.t0), 0), most: l.reduce((s, g) => Math.max(s, g.t1 - g.t0), 0) }; };
/** For an event: what it allocated, what the heap was, and the collections while it was open. */
export function MemoryFacts(p: { i: Id }) {
  const r = data.rec.roots[p.i], t1 = r.t1 < 0 ? END() : r.t1, th = threadOf(p.i), h = th >= 0 && mem().heaps[th].t.length > 0, gc = th >= 0 ? collected(r.t0, t1, th) : { n: 0, us: 0 };
  return <><Show when={h}><dt>Allocated</dt><dd class="num">about {size(whole()[p.i])}</dd><dt>Heap</dt><dd class="num">{size(mem().heapAt(r.t0, th))} at its start, {size(mem().heapAt(t1, th))} at its end</dd></Show>
    <Show when={!h && th >= 0 && mem().hasRam}><dt>RAM</dt><dd class="num">{size(mem().ramAt(t1, data.rec.threads[th].pid))} at its end</dd></Show>
    <Show when={gc.n}><dt>Collected</dt><dd class="num">{many(gc.n, 'time')} while it was open, {ms(gc.us)}</dd></Show></>;
}

/* ---------- who allocates ---------- */
const makers = once(() => allocators(data.rec, f => isOwn(data.rec.frames[f])));
export const seesAllocs = () => makers().sum > 0;
export const allocator = (f: Id) => { const k = fnKey(f), bytes = makers().list.reduce((s, x) => s + (fnKey(x.f) === k ? x.bytes : 0), 0); return bytes ? { bytes, share: bytes / makers().sum } : undefined; };
export function WhatAllocates(p: { most: number }) {
  const { list, rest, sum } = makers();
  return <Show when={sum > 0}><Head t="What allocates" sub="sampled, whole recording" /><Some of={list.filter(x => x.bytes > sum * 0.002)} most={p.most}>{x => <div class="line"><Place f={x.f} /><span class="grow" /><span class="num sub share">{pct(x.bytes / sum)}</span><span class="num bytes">{size(x.bytes)}</span></div>}</Some>
    <Show when={rest > sum * 0.01}><div class="line sub"><span class="cut">Libraries and the runtime</span><span class="grow" /><span class="num share">{pct(rest / sum)}</span><span class="num bytes">{size(rest)}</span></div></Show></Show>;
}

/** The list "Memory" of the inspector. The facts follow the time that is shown. */
export function MemoryList(p: { of: Ev[]; open: (e: Ev) => void; keep: string }) {
  const [t0, t1] = S.scope().range ?? [0, END()], m = mem(), ram = m.peakRam(t0, t1), heap = m.peakHeap(t0, t1), gc = collected(t0, t1), made = m.madeAll(t0, t1);
  // What a full collection leaves is what the program keeps. The process with the largest heap says the most.
  const main = m.heaps.reduce((b, h, i) => Math.max(0, ...h.v) > Math.max(0, ...m.heaps[b].v) ? i : b, 0), full = m.collections(t0, t1, main).filter(g => g.detail === 'major' && g.after >= 0), out = Math.max(0, ...data.rec.memory.filter(x => x.t >= t0 && x.t <= t1).map(x => x.buffers));
  const most = createMemo(() => stepMode() || !m.hasHeap ? [] : p.of.filter(e => whole()[e.root] >= 1e5).sort((x, y) => whole()[y.root] - whole()[x.root])), top = () => whole()[most()[0]?.root] || 1;
  return <div class="memlist"><dl class="kv2 wide">
    <Show when={m.hasHeap}><dt>Most on the heap</dt><dd class="num">{size(heap.v)} <span class="sub">at {ms(heap.t)}</span></dd>
      <Show when={full.length > 1}><dt>Kept after a full collection</dt><dd class="num">{size(full[0].after)} <span class="sub">at {ms(full[0].t1)}</span><br />{size(full.at(-1)!.after)} <span class="sub">at {ms(full.at(-1)!.t1)}</span></dd></Show>
      <dt>Allocated</dt><dd class="num">{size(made)} <span class="sub">{size(made / ((t1 - t0) / 1e6 || 1))} each second</span></dd></Show>
    <dt>Collections</dt><dd class="num">{gc.n ? <>{count(gc.n)} <span class="sub">{ms(gc.us)} in all, longest {ms(gc.most)}</span></> : 'none'}</dd>
    <Show when={out >= 5e6}><dt>Buffers outside</dt><dd class="num">{size(out)} <span class="sub">at most</span></dd></Show>
    <Show when={m.hasRam}><dt>Most RAM</dt><dd class="num">{size(ram.v)} <span class="sub">at {ms(ram.t)}, with the recorder{m.rams.size > 1 ? `, ${m.rams.size} processes` : ''}</span></dd></Show></dl>
    <Show when={seesAllocs()} fallback={<p class="sub">This recorder does not see which function makes objects.</p>}><div class="pad0"><WhatAllocates most={8} /></div></Show>
    <Show when={most().length}><Head t={`${noun()[0].toUpperCase()}${noun().slice(1)} that allocated most`} sub="about" /><Some of={most()} most={8} keep={`${p.keep}|m`}>{e => <button class="row evrow1" {...card(() => <RootCard i={e.root} />)} onClick={() => p.open(e)}><span class="cut">{e.name} <span class="sub num">#{e.root}</span></span><i class="meterbar"><i style={{ width: `${whole()[e.root] / top() * 100}%` }} /></i><span class="num r">{size(whole()[e.root])}</span></button>}</Some></Show></div>;
}

/* ---------- lanes ---------- */
/** What each thread held at a time, for a tip. */
export function MemoryAt(p: { t: number; th?: Id; /** Times count from here. */ zero?: number }) {
  const m = mem(), g = () => m.collections(p.t - END() / 2000, p.t + END() / 2000, p.th).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0))[0];
  const list = () => data.rec.threads.map((_, i) => ({ i, v: m.heapAt(p.t, i) })).filter(x => x.v > 0 && (p.th === undefined || x.i === p.th)).sort((x, y) => y.v - x.v).slice(0, 5);
  return <><b>At {ms(p.t - (p.zero ?? 0))}</b><div class="kv"><Show when={m.hasHeap}><Show when={list().length > 1}><span>Heap, all</span><span>{size(m.heapAt(p.t))}</span></Show><For each={list()}>{x => <><span>Heap of {threadName(x.i)}</span><span>{size(x.v)}</span></>}</For></Show><Show when={m.hasRam}><span>RAM, with the recorder</span><span>{size(m.ramAt(p.t, p.th === undefined ? undefined : data.rec.threads[p.th].pid))}</span></Show></div>
    <Show when={g()}>{g => <div>A collection took {ms(g().t1 - g().t0)}{g().before > g().after ? ` and freed ${size(g().before - g().after)}` : ''}.</div>}</Show></>;
}
export const MEM = 34;
/** The heap of the thread of an event, from its lowest to its highest in the time that is shown. */
export function MemoryLane(p: { i: Id; y: number; left: number; w: number; win: [number, number]; x: (t: number) => number; t: (x: number) => number; busy: boolean }) {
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
  const y = (v: number) => p.y + MEM - 3 - (v - ends().from) / (ends().to - ends().from || 1) * (MEM - 6);
  const path = () => pts().map(([t, v], i) => `${i ? 'L' : 'M'}${p.x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const move = (e: PointerEvent) => { if (p.busy) return; const box = (e.currentTarget as SVGElement).getBoundingClientRect(), t = p.t(Math.max(0, Math.min(p.w, e.clientX - box.left))); tip(e, () => <MemoryAt t={t} th={th()} zero={data.rec.roots[p.i].t0} />, 260); };
  return <><text x="12" y={p.y + MEM / 2 + 1} class="lab" dominant-baseline="middle">{heap() ? 'Heap' : 'RAM'}<Show when={pts().length}><tspan class="dim num" dx="6">{size(ends().lo)} to {size(ends().hi)}</tspan></Show></text>
    <g transform={`translate(${p.left} 0)`} clip-path="url(#plot)"><rect x="0" y={p.y} width={p.w} height={MEM} fill={P().grid} fill-opacity=".6" onPointerMove={move} onPointerLeave={hideTip} />
      <Show when={pts().length}><g pointer-events="none"><path d={`${path()}V${p.y + MEM}H${p.x(pts()[0][0]).toFixed(1)}Z`} fill={P().memory} fill-opacity=".35" /><path d={path()} fill="none" stroke={P().memory} stroke-width="1.5" stroke-linejoin="round" />
        <For each={mem().collections(p.win[0], p.win[1], th())}>{g => <rect x={p.x(Math.max(p.win[0], g.t0))} width={Math.max(1.5, p.x(Math.min(p.win[1], g.t1)) - p.x(Math.max(p.win[0], g.t0)))} y={p.y + MEM - 4} height="4" fill={colorOf('gc')} />}</For></g></Show></g></>;
}
