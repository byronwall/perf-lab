/** The inspector. It shows the part that is selected, else the event or the fix that is open, else the fixes and the events of what is in view. */
import { createEffect, createMemo, For, Show, type JSX } from 'solid-js';
import { a, beside, blamed, count, data, fnName, later, many, ms, noun, pct, placeOf, S, type Totals } from './data.ts';
import { CAUSE_TEXT, hot, spot, stackOf, type Cause, type Finding, type Seg as Piece } from '../../src/engine/index.ts';
import { eventOf, events, frameOf, type Event } from './events.ts';
import { colorOf, P } from './look.ts';
import { at, go, range } from './state.ts';
import { whole } from './request.ts';
import { near } from './near.ts';
import { cap, card, CauseBar, Code, Copy, Dot, Head, Place, RootCard, RootLink, Seg, Some } from './ui.tsx';
import { BlockInfo, Certain, EventInfo, FrameInfo, ResourceInfo, RootLine } from './info.tsx';
import { agentText, CAUSE_OF, costAt, doIt, howTo, saved, savesAll, tenth, thenOf, toFix, usePrediction, whereIs, words } from './fix.ts';
import { evs, filtered, inView, ofFix, stepMode, chosen, type Ev } from './evs.ts';
import { open } from './timeline.tsx';
import { EventBigs, MemoryFacts, MemoryList, memoryMode, memoryPart, MemoryPart, tracked, WhatAllocates } from './memory.tsx';
import { DiskList, used } from './disk.tsx';
import { cores, CoresList } from './cores.tsx';
import { snapshot } from './kept.tsx';
import { CpuRows, hasTime, WhereTime } from './time.tsx';
import { callsOf, versus } from './facts.ts';
import type { Id } from '../../src/recording.ts';

/** A part of the level: a block of time, a function, a run that blocked, a lock or a pool. */
export const part = () => { const s = at('s'); if (memoryPart(s ?? '')) return s; const m = /^([snbx]):(.+)$/.exec(s ?? ''); if (!m) return undefined; const k = m[1]; return k === 's' ? chosen() && !/^\d+-\d+$/.test(m[2]) ? undefined : chosen() && s : k === 'n' ? data.rec.frames[+m[2]] && s : k === 'b' ? eventOf(s) && s : a.resources[+m[2]] && s; };
/** The list on the right and "next" in an event go through the same order. */
export const order = later(() => { const f = S.finding(), has = f && new Set(ofFix(f).map(e => e.i)); const l = inView().filter(e => !has || has.has(e.i)); return [...(stepMode() ? l.filter(e => e.step) : l)].sort((x, y) => y.us - x.us); });
type Fix = { f: Finding; n: number };
const fixes = later((): Fix[] => { const has = new Set(inView().map(e => e.i)), only = filtered(); return data.findings.map(f => ({ f, n: ofFix(f).filter(e => has.has(e.i)).length })).filter(x => !only || x.n).sort((x, y) => y.f.saving.us - x.f.saving.us); });
export function Side() {
  let el!: HTMLDivElement; const f = () => S.finding();
  createEffect(() => { at('s'); at('r'); at('x'); at('f'); queueMicrotask(() => el && (el.scrollTop = 0)); });
  const back = (): { text: string; to: () => void } | undefined => part() ? { text: chosen() ? `Whole ${chosen()!.step ? 'step' : noun(1)}` : f() ? `Fix: ${doIt(f()!)}` : at('m') === 'memory' ? 'Memory' : at('m') === 'disk' ? 'Disk' : at('m') === 'cores' ? 'Cores' : 'Fixes and events', to: () => go({ s: undefined }) }
    : chosen() ? f() ? { text: `Fix: ${doIt(f()!)}`, to: () => toFix(f()!) } : undefined : f() ? { text: 'All fixes', to: () => go({ f: undefined }) } : undefined;
  return <aside class="panel" aria-label="Inspector">
    <div class="nav"><Show when={back()} fallback={<b class="what">{chosen() ? `This ${chosen()!.step ? 'step' : noun(1)}` : filtered() ? 'In this selection' : 'The whole recording'}</b>}>{b => <Back to={b().to}>{b().text}</Back>}</Show><span class="grow" />
      <Show when={!part() && !chosen() && f()}><span class="sub num">{fixAt() + 1} of {fixes().length}</span><button class="icon" aria-label="Fix before this one" disabled={!nextFix(-1)} onClick={() => toFix(nextFix(-1)!)}><Arrow d="M3.5 8.5 7 5l3.5 3.5" /></button><button class="icon" aria-label="Next fix" disabled={!nextFix(1)} onClick={() => toFix(nextFix(1)!)}><Arrow d="M3.5 5.5 7 9l3.5-3.5" /></button></Show></div>
    <Show when={part()} fallback={<Show when={chosen()} fallback={<Show keyed when={f()} fallback={<List />}>{f => <div class="scroll pad" ref={el}><FixInfo f={f} /></div>}</Show>}><div class="scroll pad" ref={el}><EvInfo /></div></Show>}>
      {s => <div class="scroll pad" ref={el}><Part s={s()} /></div>}</Show>
  </aside>;
}
const fixAt = () => fixes().findIndex(x => x.f === S.finding());
/** The next or the previous fix. With none chosen, the first. */
export const nextFix = (d: number): Finding | undefined => { const k = fixAt(); return k < 0 ? d > 0 && !S.finding() ? fixes()[0]?.f : undefined : fixes()[k + d]?.f; };
const Part = (p: { s: string }) => { const k = () => p.s[0], id = () => +p.s.slice(2); return <>
  <Show when={k() === 's'}><BlockInfo i={chosen()!.root} /></Show>
  <Show when={k() === 'n'}><FrameInfo f={id()} /></Show>
  <Show keyed when={k() === 'b' && eventOf(p.s)}>{e => <><EventInfo e={e} /><div class="acts"><button class="btn" onClick={() => go({ r: undefined, x: undefined, z: undefined, t: range(Math.max(0, e.t0 - (e.t1 - e.t0) * 0.3), e.t1 + (e.t1 - e.t0) * 0.3) })}>Zoom the timeline to it</button></div></>}</Show>
  <Show when={k() === 'x'}><ResourceInfo r={id()} /></Show>
  <Show keyed when={(k() === 'g' || k() === 'a' || k() === 'h') && p.s}>{s => <MemoryPart s={s} open={open} />}</Show></>; };
/** Which list it is. The way back from an event finds the same list at the same place. */
const listOf = () => `${at('m')}|${at('t')}|${at('k')}|${at('c')}`;
let kept = { of: '', top: 0 };
const keepScroll = (el: HTMLDivElement) => { const { of, top } = kept; if (of === listOf()) queueMicrotask(() => { el.scrollTop = top; }); };
/** Nothing is selected: the fixes, or the events. Both follow the filters. */
function List() {
  const mode = () => at('m') === 'events' ? 'events' : at('m') === 'memory' && tracked() ? 'memory' : at('m') === 'disk' && used() ? 'disk' : at('m') === 'cores' && cores() ? 'cores' : 'fixes', top = Math.max(1, ...data.findings.map(f => f.saving.most?.us ?? f.saving.us)), max = () => Math.max(1, ...order().slice(0, 200).map(e => e.us));
  return <><header class="listhead"><Seg of={[['fixes', `Fixes ${count(fixes().length)}`], ['events', `${cap(noun())} ${count(order().length)}`], ...(tracked() ? [['memory', 'Memory'] as ['memory', string]] : []), ...(used() ? [['disk', 'Disk'] as ['disk', string]] : []), ...(cores() ? [['cores', 'Cores'] as ['cores', string]] : [])]} on={mode()} pick={v => go({ m: v === 'fixes' ? undefined : v, ...v === 'memory' ? { l: 1 } : {} }, 'replace')} />
    <div class="listcols sub"><span>{mode() === 'fixes' ? hasTime() ? 'Where the time went' : 'What to change' : mode() === 'disk' || mode() === 'cores' ? 'Over the whole recording' : mode() === 'memory' ? memoryMode() === 'kept' ? snapshot()!.ended ? 'At the end of each process' : 'At the end of the recording' : at('t') ? 'In the time that is shown' : 'Over the whole recording' : 'Slowest first'}</span><span>{mode() !== 'fixes' ? '' : !hasTime() ? `Saves, over all ${noun()}` : at('t') ? 'In the time that is shown' : 'Over the whole recording'}</span></div></header>
    <div class="scroll" ref={keepScroll} onScroll={e => { kept = { of: listOf(), top: e.currentTarget.scrollTop }; }}><Show keyed when={listOf()}>{of => <Show when={mode() !== 'disk' && mode() !== 'cores'} fallback={mode() === 'disk' ? <DiskList keep={of} /> : <CoresList keep={of} />}><Show when={mode() !== 'memory'} fallback={<MemoryList of={order()} open={open} keep={of} />}><Show when={mode() === 'fixes'} fallback={<Some of={order()} most={24} word={noun()} keep={of}>{e => <button class="row evrow1" {...e.step ? {} : card(() => <RootCard i={e.root} />)} onClick={() => open(e)}>
      <span class="cut">{e.name} <span class="sub num">{e.step ? e.n > 1 ? `×${count(e.n)}` : '' : `#${e.root}`}</span></span><Show when={e.step} fallback={<CauseBar totals={a.ledger(e.root).totals} of={max()} h={10} />}><i class="meterbar"><i style={{ width: `${e.us / max() * 100}%`, background: e.cause ? colorOf(e.cause) : P()[e.g] }} /></i></Show><span class="num r">{ms(e.us)}</span></button>}</Some>}>
      <Show when={hasTime()}><WhereTime /><div class="listcols sub"><span>What to change</span><span>Saves, over all {noun()}</span></div></Show>
      <Show when={fixes().length} fallback={<p class="none">No fix is known for what is in view.</p>}><Some of={fixes()} most={10} word="fixes" keep={of}>{x => <button class="row fixrow" onClick={() => toFix(x.f)}>
        <span class="cmd clamp2">{doIt(x.f)}</span><span class="sub num">{x.n ? `Helps ${many(x.n, noun(1))}${filtered() ? ' in view' : ''}` : 'The recording as a whole'}</span><span class="num r">{savesAll(x.f) || <span class="sub">not known</span>}</span>
        <i class="meterbar"><i style={{ width: `${(x.f.saving.most?.us ?? x.f.saving.us) / top * 100}%`, background: meter(x.f) }} /></i></button>}</Some></Show><Show when={data.rec.meta.gaps.length}><div class="gaps"><Head t="Not seen by the recorder" /><For each={data.rec.meta.gaps}>{g => <p class="sub">{g}</p>}</For></div></Show></Show></Show></Show>}</Show></div></>;
}
function FixInfo(p: { f: Finding }) {
  const f = p.f, w = whereIs(f), pred = usePrediction(() => f), cost = (e: Ev) => e.step ? e.us : costAt(f, e.root), list = createMemo(() => ofFix(f).sort((x, y) => cost(y) - cost(x)));
  const example = () => { const e = stepMode() ? list()[0] : evs()[f.exemplar]; if (!e) return; open(e); if (!e.step && f.at[1] > f.at[0]) go({ s: `s:${Math.round(f.at[0] - e.t0)}-${Math.round(f.at[1] - e.t0)}` }, 'replace'); };
  return <>
    <div class="fixhead"><span class="kick"><Dot c={CAUSE_OF[f.kind]} />{cap(CAUSE_TEXT[CAUSE_OF[f.kind]])}</span><h1>{doIt(f)}</h1><Saving f={f} />
      <div class="acts"><Show when={list().length}><button class="btn primary" onClick={example}>Open the example</button></Show><Copy label="Copy for an agent" text={() => agentText(f)} /></div></div>
    <p class="why">{words(f.title)}</p><Show when={howTo(f)}><p class="why">{howTo(f)}</p></Show>
    <Show when={!stepMode() && pred()}>{v => <><Head t="The example, now and with the fix" /><div class="ba"><span>Now</span><CauseBar totals={v().totals} of={v().now} h={20} /><b class="num r">{ms(v().now)}</b><span>Then</span><Show when={v().then !== undefined} fallback={<span class="sub">{v().wait}</span>}><CauseBar totals={v().after!} away={v().away} of={v().now} h={20} /></Show><b class="num r">{v().then !== undefined ? thenOf(f, v().now, v().then!) : ''}</b></div></>}</Show>
    <Show when={f.cpu}>{c => <><Head t="Where the CPU time is" sub={c() === 'whole' ? 'over the whole recording' : data.rec.roots[f.exemplar]?.kind === 'command' ? 'of this command' : 'in the longest stretch of the example'} /><CpuRows h={c() === 'whole' ? a.hot() : hot(a.graph, c() as Exclude<Finding['cpu'], 'whole'>)} keep={`cpu ${f.id}`} /></>}</Show>
    <Show when={w || !f.cpu}><Head t="The code" sub={w && <Place f={w.frame} />} /><Show when={w} fallback={<p class="sub">No place in your code is known for this.</p>}><Code f={w!.frame} around={4} /></Show></Show>
    <Show when={f.kind === 'gc'}><WhatAllocates most={5} /></Show>
    <Show when={list().length}><Head t={`${cap(noun())} it helps`} n={list().length} sub="most time lost first" /><Some of={list()} most={6}>{e => <button class="row two" {...e.step ? {} : card(() => <RootCard i={e.root} />)} onClick={() => open(e)}><span class="cut">{e.name} <span class="sub num">{e.step ? '' : `#${e.root}`}</span></span><span class="num">{ms(cost(e))}</span></button>}</Some></Show>
    <Head t="How it is known" /><p>{words(f.how)}</p><Certain c={f.certain} /><Show when={f.limits}><p class="sub">{words(f.limits)}</p></Show>
  </>;
}
/** An event, with nothing selected in it: what took its time, and where to go from here. */
function EvInfo() {
  const e = () => chosen()!;
  return <Show when={!e().step} fallback={<BlockInfo i={e().root} step={{ t0: e().t0, t1: e().t1, f: e().f, head: () => <div class="kick"><i class="dot" style={{ background: e().cause ? colorOf(e().cause!) : P()[e().g] }} />{e().name}</div> }} />}><Show keyed when={`${e().root}`}>{_ => <RootParts i={e().root} />}</Show></Show>;
}
function RootParts(p: { i: number }) {
  const L = whole(p.i), r = data.rec.roots[p.i], items = itemsOf(p.i).sort((x, y) => y.us - x.us), max = Math.max(1, ...items.map(x => x.us));
  const mine = data.findings.filter(f => f.roots.includes(p.i)).sort((x, y) => costAt(y, p.i) - costAt(x, p.i)), hit = new Map<number, number>(); for (const b of a.blame().rows) if (b.culprit === p.i && b.victim !== p.i) hit.set(b.victim, (hit.get(b.victim) ?? 0) + b.us);
  const delayed = [...hit].sort((x, y) => y[1] - x[1]);
  return <>
    <Head t="What took its time" n={items.length} /><Some of={items} most={6}>{x => { const fix = fixForItem(x, p.i); return <div class="item"><button class="row pick" onClick={() => go({ s: `s:${Math.round(x.seg.t0 - L.t0)}-${Math.round(x.seg.t1 - L.t0)}` })}>
      <span class="cut name">{itemName(x)}</span><b class="num r">{ms(x.us)}</b><span class="sub cut">{itemNote(x)}</span><span class="num sub r">{pct(x.us / (L.t1 - L.t0 || 1))}</span><span class="full"><CauseBar totals={x.totals} of={max} h={6} /></span></button>
      <Show when={fix}>{g => <button class="link fixlink cut" onClick={() => toFix(g())}>Fix: {doIt(g())}</button>}</Show></div>; }}</Some>
    <EventBigs i={p.i} />
    <Show when={mine.length}><Head t="What would fix it" n={mine.length} /><Some of={mine} most={5}>{f => <button class="row two" onClick={() => toFix(f)}><span class="wrapped"><Dot c={CAUSE_OF[f.kind]} />{doIt(f)}</span><span class="num">{costAt(f, p.i) > 0 ? ms(costAt(f, p.i)) : ''}</span></button>}</Some></Show>
    <Show when={delayed.length}><Head t="It delayed" n={delayed.length} sub={`${ms(delayed.reduce((s, x) => s + x[1], 0))} in all`} /><Some of={delayed} most={5}>{([w, us]) => <RootLine i={w} us={us} />}</Some></Show>
    <Head t="Facts" /><dl class="kv2"><dt>Started</dt><dd class="num">{ms(r.t0)} into the recording</dd><Show when={versus(p.i)}>{v => <><dt>Compared</dt><dd class="num">{v()}</dd></>}</Show><dt>CPU</dt><dd class="num">{ms(L.cpu)}</dd><MemoryFacts i={p.i} /><Show when={callsOf(p.i)}>{c => <><dt>Calls</dt><dd class="num">{c()}</dd></>}</Show><Show when={r.parent >= 0}><dt>Asked by</dt><dd><RootLink i={r.parent} /></dd></Show><For each={Object.entries(r.attrs)}>{([k, v]) => <><dt>{k}</dt><dd class="wrap">{String(v)}</dd></>}</For></dl>
    <Show when={!at('k') && evs().filter(e => e.name === r.name).length > 1}><div class="acts"><button class="btn" onClick={() => go({ k: r.name, r: undefined, z: undefined, s: undefined })}>Show all {r.name} on the timeline</button></div></Show>
  </>;
}

const Back = (p: { to: () => void; children: JSX.Element }) => <button class="btn quiet back" onClick={() => p.to()}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 3.5 5 7l3.5 3.5" /></svg><span class="cut">{p.children}</span></button>;
export const Arrow = (p: { d: string }) => <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={p.d} /></svg>;
/** The bar of a saving: full color to its low end, and paler to its high end. */
const meter = (f: Finding) => { const c = colorOf(CAUSE_OF[f.kind]), { us, most } = f.saving, at = most && `${us / most.us * 100}%`; return at ? `linear-gradient(to right, ${c} ${at}, color-mix(in srgb, ${c} 35%, transparent) ${at})` : c; };
const Saving = (p: { f: Finding }) => <Show when={saved(p.f)} fallback={<div class="save"><strong class="none">Not known</strong><span class="sub">what it saves</span></div>}>
  <div class="save"><div><Show when={saved(p.f).startsWith('up to')}><span class="pre">up to </span></Show><strong class="num">{saved(p.f).replace('up to ', '')}</strong></div>
    <span class="sub">saved over {many(p.f.roots.length, noun(1))}, all added up{tenth(p.f) ? ', for each 10% off' : ''}</span></div></Show>;
const nameOf = (i: Id) => data.rec.roots[i].name;
const top = (t: Totals) => (Object.keys(t) as Cause[]).sort((x, y) => t[y]! - t[x]!)[0] ?? 'unknown';
type Item = { key: string; root: Id; res: Id; cause: Cause; totals: Totals; us: number; seg: Piece; most: number };
function itemsOf(r: Id): Item[] {
  const m = new Map<string, Item>();
  for (const s of whole(r).segs) {
    const b = blamed(s), res = s.by.resource, other = b >= 0 && b !== r, held = res >= 0 && (s.cause === 'lock' || s.cause === 'pool' || s.cause === 'threadpool');
    const key = held ? `x${res}` : other ? `r${b}` : `c.${s.cause}`, us = s.t1 - s.t0;
    let x = m.get(key); if (!x) m.set(key, x = { key, root: other && !held ? b : -1, res: held ? res : -1, cause: s.cause, totals: {}, us: 0, seg: s, most: 0 });
    x.us += us; x.totals[s.cause] = (x.totals[s.cause] ?? 0) + us; if (us > x.most) { x.most = us; x.seg = s; if (held) x.res = res; }
  }
  return [...m.values()].map(x => ({ ...x, cause: top(x.totals) }));
}
function fixForItem(x: Item, r: Id): Finding | undefined {
  const l = data.findings.filter(f => costAt(f, r) > 0 || f.roots.includes(r));
  const paid = (e: Event) => e.victims.find(v => v.root === r)?.us ?? 0, best = (es: Event[]) => es.filter(e => paid(e) > 0).sort((p, q) => paid(q) - paid(p))[0];
  const e = (x.res >= 0 ? best(events().filter(e => e.resource === x.res)) : undefined) ?? (x.root >= 0 ? best(events().filter(e => e.resource < 0 && e.root === x.root)) : undefined);
  if (e) { const fr = frameOf(e); return e.resource >= 0 ? l.find(f => f.evidence.some(v => v.resource === e.resource)) : l.find(f => f.kind === 'loop-blocked' && fr >= 0 && f.evidence.some(v => v.frame === fr)); }
  if (x.root >= 0) return undefined;
  return l.find(f => CAUSE_OF[f.kind] === x.cause && f.kind !== 'loop-blocked' && f.kind !== 'arrival');
}
const placeOfItem = (x: Item): Id => { const n = x.seg.node, p = x.seg.via ? placeOf(x.seg.via.stack) : n >= 0 ? placeOf(data.rec.nodes[n].stack) : -1; return p >= 0 ? p : n >= 0 ? spot(a.graph, stackOf(a.graph, n))?.frame ?? near(a, n) : -1; };
const HOW: Partial<Record<Cause, string>> = { queued: 'it kept the thread', pool: 'it had the pool', lock: 'it had the lock', shared: 'it did a shared call', request: 'it was asked and answered', process: 'it ran in another process' };
const itemName = (x: Item) => x.root >= 0 ? `${nameOf(x.root)} #${x.root}` : x.res >= 0 ? a.resources[x.res].name : cap(CAUSE_TEXT[x.cause]);
const itemNote = (x: Item) => { if (x.root >= 0) return `${CAUSE_TEXT[x.cause]}: ${HOW[x.cause] ?? 'it was waited for'}`; if (x.res >= 0) return CAUSE_TEXT[x.cause]; const p = placeOfItem(x); return p >= 0 ? `${fnName(p)} ${beside(p)}` : 'no code place'; };
