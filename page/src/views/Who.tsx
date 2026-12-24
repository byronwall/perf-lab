import { createMemo, createRoot, For, Show } from 'solid-js';
import { a, count, threadName, data, fnName, many, ms, noun, once, pct, quantile, S, sum } from '../data.ts';
import { CAUSE_TEXT, fnsIn, type BlameRow, type Cause } from '../../../src/engine/index.ts';
import { colorOf, inkOn, mix, P } from '../look.ts';
import { at, go, range, view } from '../state.ts';
import { bareName, byRequest, eventOf, events, extra, frameOf, mixed, whoRan, type Event, type Part } from '../events.ts';
import { EventPicture } from '../picture.tsx';
import { EventTip } from '../overview.tsx';
import { Flame, weigh } from '../flame.tsx';
import { useWidth } from './Code.tsx';
import { CAUSE_OF } from './Findings.tsx';
import { Canvas, Cross, Dot, Head, hideTip, Place, RootLink, Some, tip } from '../ui.tsx';
import { drawSteps, loopQueue, queue, usedThreads, type Steps } from './Threads.tsx';
import type { Id } from '../../../src/recording.ts';
import { placeOf } from '../data.ts';
import { Code as Lines } from '../ui.tsx';

const NONE = 'Code of no request';
type Line = { key: string; how: BlameRow['how']; res: Id; culprit: string; us: number; cells: Map<string, number>; rows: BlameRow[] };
const CAUSE: Record<BlameRow['how'], Cause> = { loop: 'queued', lock: 'lock', pool: 'pool', threadpool: 'threadpool', shared: 'shared', request: 'request', process: 'process' };
const nameOf = (r: Id) => r < 0 ? NONE : data.rec.roots[r].name;
const M = (() => { let m: (() => { groups: { name: string; how: BlameRow['how']; res: Id; us: number; lines: Line[] }[]; victims: string[]; max: number; total: number }) | undefined; return () => (m ??= createRoot(() => createMemo(() => {
  const by = new Map<string, Line>(), vs = new Map<string, number>(); let total = 0;
  for (const r of a.blame().rows) { if (r.culprit === r.victim || !S.scope().has[r.victim]) continue; const c = nameOf(r.culprit), v = nameOf(r.victim), key = `${r.how}|${r.resource}|${c}`; let l = by.get(key); if (!l) by.set(key, l = { key, how: r.how, res: r.resource, culprit: c, us: 0, cells: new Map(), rows: [] }); l.us += r.us; total += r.us; l.cells.set(v, (l.cells.get(v) ?? 0) + r.us); l.rows.push(r); vs.set(v, (vs.get(v) ?? 0) + r.us); }
  const groups = new Map<string, { name: string; how: BlameRow['how']; res: Id; us: number; lines: Line[] }>();
  for (const l of by.values()) { const k = `${l.how}|${l.res}`; let g = groups.get(k); if (!g) groups.set(k, g = { name: l.res >= 0 ? a.resources[l.res].name : l.how === 'loop' ? 'Event loop' : l.how === 'shared' ? 'Shared promise' : l.how === 'process' ? 'Another process' : 'Another request', how: l.how, res: l.res, us: 0, lines: [] }); g.us += l.us; g.lines.push(l); }
  const list = [...groups.values()].sort((x, y) => y.us - x.us); for (const g of list) g.lines.sort((x, y) => y.us - x.us);
  return { groups: list, victims: [...vs].sort((x, y) => y[1] - x[1]).map(x => x[0]), max: Math.max(0, ...[...by.values()].flatMap(l => [...l.cells.values()])), total };
})))(); })();
/** A cell of the index filters the events: [how, resource, culprit, victim or null]. */
type Pair = [BlameRow['how'], Id, string, string | null];
export const pairOf = (t?: string): Pair | undefined => { try { return t ? JSON.parse(t) as Pair : undefined; } catch { return undefined; } };
const pairKey = (l: Line, v?: string) => JSON.stringify([l.how, l.res, l.culprit, v ?? null]);
/** The events in scope, and in the pair that filters them. */
export const listed = (() => { let m: (() => Event[]) | undefined; return () => (m ??= createRoot(() => createMemo(() => { const k = pairOf(at('p')), has = S.scope().has; return events().filter(e => e.victims.some(v => has[v.root] && (!k || k[3] === null || nameOf(v.root) === k[3])) && (!k || (e.resource >= 0 ? e.resource === k[1] : k[0] === 'loop' && nameOf(e.root) === k[2]))); })))(); })();
/** The event on show: the chosen one, else the first of the list. */
export const eventShown = () => eventOf(at('s')) ?? listed()[0];

/** Wait segments of each resource, as a queue over time. */
const resQueue = once(() => a.resources.map((_, r) => queue(s => s.by.resource === r && (s.cause === 'lock' || s.cause === 'pool' || s.cause === 'threadpool'))));

export default function Who() {
  const m = M, X = useWidth(), shownV = createMemo(() => m().victims.slice(0, Math.max(3, Math.min(12, Math.floor((X.w() - 330) / 118))))), W = useWidth(), most = () => listed()[0]?.waited || 1, pair = () => pairOf(at('p')), total = createMemo(() => listed().reduce((s, e) => s + e.waited, 0));
  const fill = (how: BlameRow['how'], us: number) => mix(P().panel, colorOf(CAUSE[how]), 0.1 + 0.85 * Math.sqrt(us / (m().max || 1))), filter = (k: string) => go({ p: at('p') === k ? undefined : k, s: undefined });
  const few = createMemo(() => { let s = 0, n = 0; for (const e of listed()) { if (s >= total() * 0.5) break; s += e.waited; n++; } return n; });
  return <div class="who">
    <p class="lead"><Show when={listed().length} fallback={`No ${noun(1)} in this selection waited for another.`}><Show when={listed().length > 1} fallback="One event made others wait.">{count(few())} of {count(listed().length)} events {few() === 1 ? 'makes' : 'make'} half of the waiting{pair() ? ' here' : ''}: <b class="num">{ms(total())}</b> in all.</Show> {listed()[0].resource < 0 ? 'First' : 'The first is'} <b classList={{ mono: !byRequest(listed()[0]) }}>{bareName(listed()[0])}</b>{listed()[0].resource < 0 ? <> {mixed(listed()[0]) ? 'and other code' : ''} kept thread {threadName(listed()[0].thread)} for <span class="num">{ms(listed()[0].t1 - listed()[0].t0)}</span></> : ''}, and <span class="num">{many(listed()[0].victims.length, noun(1))}</span> waited <b class="num">{ms(listed()[0].waited)}</b>.</Show></p>
    <Show when={listed().length}><div class="events"><section>
      <div class="kh evh"><span>What others waited behind</span><span class="r">It took</span><span class="r">Others waited</span><span class="r">{noun()[0].toUpperCase() + noun().slice(1)}</span></div>
      <Some of={listed()} most={9} word="events">{e => <button class="row evt" classList={{ on: eventShown() === e }} aria-pressed={eventShown() === e} onPointerMove={x => tip(x, () => <EventTip e={e} />, 320)} onPointerLeave={hideTip} onClick={() => { hideTip(); go({ s: `b:${e.i}` }); }} onDblClick={() => e.resource < 0 ? onThread(e) : go({ s: `x:${e.resource}` })}>
        <span class="evn"><span class="cut" classList={{ mono: !byRequest(e) }}>{bareName(e)}</span><span class="sub cut">at {ms(e.t0)}{(w => w && ` · ${w}`)(byRequest(e) && !mixed(e) ? e.root >= 0 ? `#${e.root}` : '' : whoRan(e))}</span></span><span class="num r">{ms(e.t1 - e.t0)}</span><span class="fcost"><span class="num">{ms(e.waited)}</span><i class="meter"><i style={{ width: `${e.waited / most() * 100}%`, background: e.resource < 0 ? colorOf('queued') : colorOf('pool') }} /></i></span><span class="num r">{count(e.victims.length)}</span></button>}</Some>
    </section><section ref={W.ref} class="evp"><Show when={eventShown()} keyed>{e => <><Head t={bareName(e)} sub={`${ms(e.t1 - e.t0)}${e.resource < 0 ? ' on the thread' : ', from the first wait to the last'}; ${many(e.victims.length, noun(1))} waited ${ms(e.waited)} in all`}><span class="grow" /><Show when={e.resource < 0}><button class="btn" onClick={() => onThread(e)}>See it on the thread</button></Show></Head>
      <EventPicture e={e} width={Math.min(1100, W.w())} keep={11} />
      <Show when={e.resource < 0}><Head t="What ran in it" sub={seen(e)} /><Flame ws={weigh([e.t0, e.t1], e.thread)} mode="all" width={Math.min(1100, W.w())} /></Show></>}</Show></section></div></Show>
    <Show when={m().groups.length}><section class="index" ref={X.ref}><Head t="Who made whom wait" sub="time in all; a cell filters the events above"><Show when={pair()}><button class="chip" onClick={() => go({ p: undefined })}><span class="cut">{pair()![2]}{pair()![3] ? ` → ${pair()![3]}` : ''}</span><Cross /></button></Show></Head>
      <div class="scrollx"><table class="matrix"><thead><tr><th class="l">Who made others wait</th><For each={shownV()}>{v => <th><span class="cut">{v}</span></th>}</For><th>All</th></tr></thead>
        <For each={m().groups}>{g => <tbody><tr class="grp"><td colspan={shownV().length + 2}><Dot c={CAUSE[g.how]} /><Show when={g.res >= 0} fallback={<b>{g.name}</b>}><button class="link" onClick={() => go({ s: `x:${g.res}` })}>{g.name}</button> <span class="sub">{a.resources[g.res].kind}, size {a.resources[g.res].capacity}</span></Show> <span class="sub num">{ms(g.us)}</span></td></tr>
          <Some of={g.lines} most={5}>{l => <tr><td class="l"><button class="cellname" classList={{ on: at('p') === pairKey(l) }} aria-pressed={at('p') === pairKey(l)} onClick={() => filter(pairKey(l))}><span class="cut">{l.culprit}</span></button></td><For each={shownV()}>{v => { const us = () => l.cells.get(v) ?? 0; return <td><Show when={us() > 0} fallback={<span class="nil">·</span>}><button class="cell num" classList={{ on: at('p') === pairKey(l, v) }} aria-pressed={at('p') === pairKey(l, v)} style={{ background: fill(l.how, us()), color: inkOn(fill(l.how, us())) }} onPointerMove={e => tip(e, () => <><b>{l.culprit} delayed {v}</b><div class="kv"><span>In all</span><span>{ms(us())}</span><span>Pairs of {noun()}</span><span>{count(l.rows.filter(r => nameOf(r.victim) === v).length)}</span></div></>, 280)} onPointerLeave={hideTip} onClick={() => filter(pairKey(l, v))}>{ms(us())}</button></Show></td>; }}</For><td class="num tot">{ms(l.us)}</td></tr>}</Some></tbody>}</For></table></div>
        <Show when={m().victims.length > shownV().length}><p class="sub pnote">{many(m().victims.length - shownV().length, 'more kind')} waited less. The column All counts them.</p></Show>
    </section></Show>
    <section class="res"><Head t="Queues" n={usedThreads().length + a.resources.length} sub="how many waited, over the whole recording" />
      <For each={usedThreads()}>{th => <QueueRow name={`Loop of ${threadName(th)}`} q={loopQueue(th)} cause="queued" note="One thing runs at a time." />}</For>
      <For each={a.resources}>{(r, i) => <QueueRow name={r.name} q={resQueue()[i()]} cause={r.kind === 'lock' ? 'lock' : r.kind === 'pool' ? 'pool' : 'threadpool'} note={`${r.kind}, size ${r.capacity}${r.inferred ? ', inferred' : ''}`} pick={() => go({ s: `x:${i()}` })} on={at('s') === `x:${i()}`} />}</For>
    </section></div>;
}
const onThread = (e: Event) => go({ v: 'threads', z: range(Math.max(0, e.t0 - (e.t1 - e.t0) * 0.3), e.t1 + (e.t1 - e.t0) * 0.6), q: range(e.t0, e.t1), s: undefined });
/** How much of an event the samples cover: a process start or a native call can hold the thread with no sample. */
const seen = (e: Event) => { let s = 0; for (const w of weigh([e.t0, e.t1], e.thread).values()) s += w.all; return s > (e.t1 - e.t0) * 0.7 ? 'from samples' : `samples cover only ${ms(s)} of ${ms(e.t1 - e.t0)}: the rest held the thread off the CPU, or in a native call`; };
function QueueRow(p: { name: string; q: Steps; cause: Cause; note: string; pick?: () => void; on?: boolean }) {
  const total = createMemo(() => { let s = 0; for (let i = 0; i + 1 < p.q.t.length; i++) s += p.q.n[i] * (p.q.t[i + 1] - p.q.t[i]); return s; });
  const body = <><span class="qn"><span class="cut mono">{p.name}</span><span class="sub cut">{p.note}</span></span><Canvas h={36} label={`Queue of ${p.name}`} draw={(c, w, h) => { const r = S.scope().range, end = data.rec.meta.end; c.fillStyle = P().grid; c.fillRect(0, h - 1, w, 1); drawSteps(c, p.q, 0, end, 0, 0, w, h - 1, colorOf(p.cause)); if (r) { c.fillStyle = P().panel; c.globalAlpha = 0.7; c.fillRect(0, 0, r[0] / end * w, h); c.fillRect(r[1] / end * w, 0, w, h); } }} /><Show when={p.q.max} fallback={<span class="sub r two-col">nobody waited</span>}><span class="num r">up to {p.q.max}</span><span class="num r">{ms(total())}</span></Show></>;
  return p.pick ? <button class="row qrow" classList={{ on: p.on }} onClick={p.pick}>{body}</button> : <div class="qrow">{body}</div>;
}

export function PairInfo(p: { pair: string }) {
  const key = createMemo(() => pairOf(p.pair));
  const rows = createMemo(() => { const k = key(); if (!k) return []; const l = M().groups.flatMap(g => g.lines).find(l => l.how === k[0] && l.res === k[1] && l.culprit === k[2]); return (l?.rows ?? []).filter(r => k[3] === null || nameOf(r.victim) === k[3]).sort((x, y) => y.us - x.us); });
  const worst = createMemo(() => { const m = new Map<Id, number>(); for (const r of rows()) if (r.culprit >= 0) m.set(r.culprit, (m.get(r.culprit) ?? 0) + r.us); return [...m].sort((x, y) => y[1] - x[1]); }), all = () => rows().reduce((s, r) => s + r.us, 0);
  const place = createMemo(() => { const r = rows()[0]; if (!r || r.node < 0) return -1; const st = data.rec.nodes[r.node].stack; return st < 0 ? -1 : placeOf(st); });
  return <Show when={rows().length} fallback={<p class="sub">This pair has no waits in this selection.</p>}><div class="kick"><Dot c={CAUSE[key()![0] as BlameRow['how']]} />{key()![1] >= 0 ? a.resources[key()![1]].name : CAUSE_TEXT[CAUSE[key()![0] as BlameRow['how']]]}</div>
    <h3>{key()![2]} delayed {key()![3] ?? `other ${noun()}`} for {ms(all())}.</h3>
    <dl class="kv2"><dt>Waited</dt><dd>{many(new Set(rows().map(r => r.victim)).size, noun(1))}</dd><Show when={worst().length}><dt>Caused by</dt><dd>{many(worst().length, noun(1))}</dd></Show><Show when={place() >= 0}><dt>Code</dt><dd><Place f={place()} /></dd></Show></dl>
    <Head t="Worst waits" n={rows().length} /><Some of={rows()} most={8}>{r => <div class="line"><RootLink i={r.victim} /><span class="sub">for</span><RootLink i={r.culprit} short={r.culprit >= 0} /><span class="grow" /><span class="num">{ms(r.us)}</span></div>}</Some>
    <Show when={worst().length > 1}><Head t="Who caused the most" /><Some of={worst()} most={8}>{([i, us]) => <div class="line"><RootLink i={i} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show></Show>;
}
export function ResourceInfo(p: { r: Id }) {
  const r = () => a.resources[p.r], holds = createMemo(() => a.holds.map((h, i) => ({ h, i })).filter(x => x.h.resource === p.r && x.h.grant >= 0 && (x.h.root < 0 || S.scope().has[x.h.root])));
  const times = createMemo(() => holds().filter(x => x.h.release >= 0).map(x => x.h.release - x.h.grant).sort((x, y) => x - y)), waits = createMemo(() => holds().filter(x => x.h.grant - x.h.request > 50).map(x => x.h.grant - x.h.request).sort((x, y) => x - y));
  const span = () => { const s = S.scope().range; return s ? s[1] - s[0] : data.rec.meta.end; };
  const who = createMemo(() => { const m = new Map<Id, number>(); for (const b of a.blame().rows) if (b.resource === p.r && b.culprit !== b.victim && S.scope().has[b.victim]) m.set(b.culprit, (m.get(b.culprit) ?? 0) + b.us); return [...m].sort((x, y) => y[1] - x[1]); });
  return <><div class="kick">{r().kind === 'lock' ? 'Lock' : r().kind === 'pool' ? 'Pool' : 'Threads'}, size {r().capacity}{r().inferred ? ', inferred' : ''}</div><h3 class="mono wrap">{r().name}</h3>
    <Show when={times().length} fallback={<p class="sub">The recorder did not see each take and release of this one. The engine found it because {noun()} handed it to each other. Name it with <span class="mono">resource()</span> from the SDK to see how long each holds it.</p>}>
      <dl class="kv2"><dt>Taken</dt><dd class="num">{count(holds().length)} times</dd><dt>In use</dt><dd class="num">{Math.round(sum({ run: times().reduce((x, y) => x + y, 0) }) / (span() * r().capacity) * 100)}% of its size</dd><dt>Held</dt><dd class="num">p50 {ms(quantile(times(), 0.5))}, p95 {ms(quantile(times(), 0.95))}, longest {ms(times()[times().length - 1])}</dd><dt>Waited</dt><dd class="num">{waits().length ? `${count(waits().length)} times, longest ${ms(waits()[waits().length - 1])}` : 'never'}</dd></dl>
      <Head t="Longest holds" /><Some of={[...holds()].filter(x => x.h.release >= 0).sort((x, y) => y.h.release - y.h.grant - (x.h.release - x.h.grant))} most={6}>{x => <div class="line"><RootLink i={x.h.root} /><span class="grow" /><span class="num">{ms(x.h.release - x.h.grant)}</span></div>}</Some></Show>
    <Show when={r().site >= 0}><Head t="Code" sub={<Place f={r().site} />} /><Lines f={r().site} /></Show>
    <Show when={who().length}><Head t="Kept others waiting" n={who().length} /><Some of={who()} most={6}>{([i, us]) => <div class="line"><RootLink i={i} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
    <Show when={!r().inferred}><div class="acts"><button class="btn" onClick={() => go({ v: 'whatif', w: `res${p.r}:${r().capacity * 2}`, s: undefined })}>Try twice the size</button></div></Show></>;
}
/** Functions in shades of own code; collection, the runtime and what no sample covers each in their own color. */
const partColor = (all: Part[], x: Part) => x.text === 'garbage collection' ? colorOf('gc') : x.text === 'runtime and libraries' ? P().wait : x.text === 'no sample' ? P().grid : mix(P().panel, colorOf('run'), Math.max(0.35, 1 - 0.22 * all.filter(q => q.frame !== undefined && q.frame >= 0).indexOf(x)));
/** An event: who ran, who paid for it, and what ran in it. */
export function EventInfo(p: { e: Event }) {
  const e = () => p.e, th = () => e().resource < 0, f = createMemo(() => frameOf(e())), fns = createMemo(() => th() ? fnsIn(a.graph, e().thread, [[e().t0, e().t1]]).slice(0, 5) : []);
  const paid = createMemo(() => { const m = new Map<string, { us: number; n: number }>(); for (const v of e().victims) { const x = m.get(nameOf(v.root)) ?? m.set(nameOf(v.root), { us: 0, n: 0 }).get(nameOf(v.root))!; x.us += v.us; x.n++; } return [...m].sort((x, y) => y[1].us - x[1].us); });
  const why = createMemo(() => data.findings.filter(x => th() ? x.kind === 'loop-blocked' && f() >= 0 && x.evidence.some(v => v.frame === f()) : x.evidence.some(v => v.resource === e().resource)));
  return <><div class="kick"><Dot c={th() ? 'queued' : 'pool'} />{th() ? `Thread ${threadName(e().thread)}` : whoRan(e())}, at {ms(e().t0)}</div>
    <h3><span class="wrap" classList={{ mono: !byRequest(e()) }}>{bareName(e())}</span>{th() ? `${mixed(e()) ? ' and other short runs kept the thread' : ' ran'} for ${ms(e().t1 - e().t0)}. ` : ' had a queue. '}{many(e().victims.length, noun(1))} waited {ms(e().waited)} in all.</h3>
    <dl class="kv2"><Show when={th()}><dt>Ran for</dt><dd><RootLink i={e().root} /><Show when={mixed(e())}> <span class="sub">had {pct(e().share)} of it</span></Show></dd></Show><dt>Longest</dt><dd><RootLink i={e().victims[0].root} /> <span class="num">{ms(e().victims[0].us)}</span></dd>
      <Show when={e().drained >= 0 && th()}><dt>Then</dt><dd class="num">{e().drained - e().t1 < 100 ? 'The queue was empty when it ended.' : `The thread was busy for ${ms(e().drained - e().t1)} more.`}{e().after > 1000 ? ` That added about ${ms(e().after)} of waiting (an estimate).` : ''}</dd></Show></dl>
    <div class="acts"><Show when={th() && f() >= 0}><button class="btn" onClick={() => go({ v: 'whatif', w: `fn${f()}:50`, s: undefined, p: undefined })}>Try {fnName(f())} 2 times faster</button></Show><Show when={!th()}><button class="btn" onClick={() => go({ s: `x:${e().resource}` })}>About this {a.resources[e().resource].kind}</button></Show></div>
    <Head t="Who paid" n={paid().length} sub="by kind" /><Some of={paid()} most={6}>{([k, x]) => <div class="line"><span class="cut">{k}</span><span class="sub num">{count(x.n)}</span><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</Some>
    <Show when={e().parts.length > 1} fallback={<Show when={!e().parts.length && fns().length > 1}><Head t="Functions in it" sub="from samples" /><For each={fns()}>{x => <div class="line"><Place f={x.frame} /><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</For></Show>}><Head t="What the time was" sub="from samples" /><div class="cbar partbar"><For each={e().parts}>{x => <span style={{ width: `${x.us / e().parts.reduce((s, q) => s + q.us, 0) * 100}%`, background: partColor(e().parts, x) }} onPointerMove={v => tip(v, () => <><b>{x.text} <span class="right">{ms(x.us)}</span></b></>)} onPointerLeave={hideTip} />}</For></div><Some of={e().parts} most={6}>{x => <div class="line"><Dot color={partColor(e().parts, x)} /><Show when={x.frame !== undefined && x.frame >= 0} fallback={<span class="sub cut">{x.text}</span>}><Place f={x.frame!} /></Show><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</Some></Show>
    <Show when={f() >= 0}><Head t="Code" sub={<Place f={f()} />} /><Lines f={f()} /></Show>
    <Show when={why().length}><Head t="Findings" n={why().length} /><Some of={why()} most={4}>{x => <button class="row fline" onClick={() => go({ v: 'findings', f: x.id, s: 'f', r: undefined, p: undefined })}><span class="num sub">{x.id}</span><Dot c={CAUSE_OF[x.kind]} /><span>{x.title}</span></button>}</Some></Show></>;
}
export const WhoStart = () => <Show when={at('p')} fallback={<Show when={eventShown()} fallback={<p class="sub">Nobody waited for another here.</p>}>{e => <EventInfo e={e()} />}</Show>}>{k => <PairInfo pair={k()} />}</Show>;
extra.push(s => { const k = view() === 'who' && !s ? pairOf(at('p')) : undefined; if (!k) return undefined; const l = M().groups.flatMap(g => g.lines).find(l => l.how === k[0] && l.res === k[1] && l.culprit === k[2]); return l && { ids: l.rows.filter(r => k[3] === null || nameOf(r.victim) === k[3]).map(r => r.victim), what: `${k[3] ?? noun()} that waited for ${k[2]}` }; });
