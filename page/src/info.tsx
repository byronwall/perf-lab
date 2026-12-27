/** What the inspector shows for a part: a block of time in an event, a function, a run that made others wait, a lock or a pool. */
import { createMemo, For, Show, type JSX } from 'solid-js';
import { a, blamed, count, data, elapsed, fnName, isOwn, later, many, ms, noun, pct, placeOf, quantile, S, sum, threadName, type Totals } from './data.ts';
import { CAUSE_TEXT, fnsIn, spot, stackOf, type Cause, type Finding } from '../../src/engine/index.ts';
import { bareName, byRequest, frameOf, mixed, whoRan, type Event, type Part } from './events.ts';
import { colorOf, GROUP_OF, mix, P } from './look.ts';
import { at, go } from './state.ts';
import { hidden, loose, model, moments, sampled, whole } from './request.ts';
import { near } from './near.ts';
import { CAUSE_OF, doIt, toFix } from './fix.ts';
import { fnKey, functions, weigh } from './weights.ts';
import { CauseTable, Code, Dot, Head, hideTip, Place, RootLink, Some, tip } from './ui.tsx';
import { allocator, freed, madeIn, seesAllocs } from './memory.tsx';
import { size } from '../../src/memory.ts';
import type { Id } from '../../src/recording.ts';

/** How much of the time lost was timed, how much follows from other events, and how much is a bound. */
export function Certain(p: { c: Finding['certain'] }) {
  const parts = () => ([['measured', p.c.measured, 'measured'], ['inferred', p.c.inferred, 'inferred'], ['bound', p.c.bound, 'at most']] as const).filter(x => x[1] >= 0.5);
  return <Show when={parts().length}><div class="sure"><For each={parts()}>{([k, us]) => <i class={k} style={{ 'flex-grow': us }} />}</For></div>
    <div class="certain"><For each={parts()}>{([k, us, t]) => <span><i class={`sure1 ${k}`} /><b class="num">{ms(us)}</b> {t}</span>}</For></div></Show>;
}
export function RootLine(p: { i: Id; us: number; c?: Cause; sub?: string }) { return <div class="line"><Show when={p.c}><Dot c={p.c} /></Show><RootLink i={p.i} /><Show when={p.sub}><span class="sub">{p.sub}</span></Show><span class="grow" /><span class="num">{ms(p.us)}</span></div>; }
export function BlockInfo(p: { i: Id; /** A step of a command: its time, absolute, and its place. */ step?: { t0: number; t1: number; f: Id; head: () => JSX.Element } }) {
  const L = () => whole(p.i), span = createMemo(() => { if (p.step) return [p.step.t0, p.step.t1] as const; const m = /^s:(\d+)-(\d+)$/.exec(at('s') ?? ''); return m ? [L().t0 + +m[1], L().t0 + +m[2]] as const : [L().t0, L().t1] as const; });
  const segs = createMemo(() => L().segs.filter(s => s.t1 > span()[0] && s.t0 < span()[1]).map(s => ({ s, us: Math.min(s.t1, span()[1]) - Math.max(s.t0, span()[0]) })));
  const totals = createMemo(() => { const t: Totals = {}; for (const { s, us } of segs()) t[s.cause] = (t[s.cause] ?? 0) + us; return t; });
  const cause = () => (Object.keys(totals()) as Cause[]).sort((x, y) => totals()[y]! - totals()[x]!)[0] ?? 'unknown', all = () => span()[1] - span()[0];
  const best = createMemo(() => segs().filter(x => x.s.cause === cause()).sort((x, y) => y.us - x.us)[0]?.s);
  const who = createMemo(() => { const m = new Map<Id, number>(); for (const { s, us } of segs()) { const b = blamed(s); if (b >= 0 && b !== p.i) m.set(b, (m.get(b) ?? 0) + us); } return [...m].sort((x, y) => y[1] - x[1]); });
  const thread = () => segs().find(x => x.s.thread >= 0)?.s.thread ?? -1, fns = createMemo(() => GROUP_OF[cause()] === 'blocked' || cause() === 'run' ? sampled(best()?.thread ?? thread(), span()[0], span()[1]).slice(0, 5) : []);
  const node = () => { const b = best(); return b && b.node >= 0 ? data.rec.nodes[b.node] : undefined; };
  const place = () => p.step && p.step.f >= 0 ? p.step.f : fns()[0]?.f ?? (best()?.via ? placeOf(best()!.via!.stack) : node() ? spot(a.graph, stackOf(a.graph, best()!.node))?.frame ?? near(a, best()!.node) : -1);
  const row = createMemo(() => { const b = best(); return b ? model(p.i).rowOf(b) : undefined; });
  const inside = () => (best() as { in?: Id[] } | undefined)?.in?.at(-1) ?? p.i, when = () => { const b = best(); return b && b.node >= 0 && b.cause !== 'run' && b.cause !== 'gc' ? moments(b.node) : undefined; };
  const known = () => { const k = best()?.known ?? 'none'; return { measured: 'Measured.', inferred: 'Inferred: the recording proves who, not each instant.', bound: `The end is known only as an interval${best()?.stall ? `: up to ${ms(best()!.stall)} may be time in a queue` : ''}.`, none: 'No recorded event says what ended this wait.' }[k]; };
  /** A timer or a shared call can be older than the event that waits for it. */
  const since = (t: number) => t < L().t0 ? `${ms(L().t0 - t)} before the ${noun(1)}` : ms(t - L().t0);
  const say = () => { const c = cause(), g = GROUP_OF[c], x = who()[0], n = x ? data.rec.roots[x[0]].name : ''; return g === 'blocked' ? c === 'self' ? 'It was ready, but its own other code ran.' : x ? `It was ready, but ${n} ran.` : 'It was ready, but the thread did something else.' : g === 'held' ? x ? `It waited for something that ${n} had.` : 'It waited for something another had.' : c === 'run' ? 'Its own code ran.' : c === 'gc' ? 'The runtime collected garbage.' : c === 'recorder' ? 'perfly itself worked. The program does not do this without the recorder.' : g === 'outside' ? `It waited for ${CAUSE_TEXT[c] === 'timer' ? 'a timer' : `the ${CAUSE_TEXT[c]}`}.` : 'Nothing recorded says what it waited for.'; };
  const f = createMemo(() => data.findings.filter(f => f.roots.includes(p.i) && (GROUP_OF[CAUSE_OF[f.kind]] === GROUP_OF[cause()])));
  return <>
    <Show when={!p.step} fallback={p.step!.head()}><div class="kick"><Dot c={cause()} />{CAUSE_TEXT[cause()]}</div></Show>
    <h3><span class="num">{ms(all())}</span>. {(totals()[cause()] ?? 0) < all() * 0.75 ? `Many short pieces. The most is ${CAUSE_TEXT[cause()]}: ${ms(totals()[cause()] ?? 0)}.` : say()}</h3>
    <dl class="kv2"><dt>When</dt><dd class="num">{ms(span()[0] - L().t0)} to {ms(span()[1] - L().t0)}, {pct(all() / (L().t1 - L().t0 || 1))} of the time<Show when={best() && loose(best()!)}><span class="sub">. Short waits added up: they lay between {ms(best()!.span![0] - L().t0)} and {ms(best()!.span![1] - L().t0)}</span></Show></dd><Show when={inside() !== p.i}><dt>In</dt><dd><RootLink i={inside()} /></dd></Show><Show when={when()}>{m => <><dt>Started</dt><dd class="num">{since(m().start)}</dd><dt>Ready</dt><dd class="num">{m().est || m().hi - m().lo > 500 ? 'about ' : ''}{since(m().hi)}</dd><dt>Ran</dt><dd class="num">{since(m().ran)}<Show when={m().ran - m().hi > 500}>, {m().est || m().hi - m().lo > 500 ? 'about ' : ''}{ms(m().ran - m().hi)} later</Show></dd></>}</Show><Show when={row()}><dt>Step</dt><dd class="mono wrap">{row()!.label || row()!.sub}</dd></Show>
      <Show when={node()?.io?.detail && node()!.io!.detail !== row()?.label}><dt>Call</dt><dd class="mono wrap">{node()!.io!.detail}</dd></Show><Show when={best() && best()!.by.resource >= 0}><dt>For</dt><dd><button class="link" onClick={() => go({ s: `x:${best()!.by.resource}` })}>{a.resources[best()!.by.resource].name}</button></dd></Show><Show when={cause() === 'run' && madeIn(best()?.thread ?? thread(), span()[0], span()[1])}>{b => <><dt>Allocated</dt><dd class="num">about {size(b())}</dd></>}</Show><Show when={cause() === 'gc' && freed(best()?.thread ?? thread(), span()[0], span()[1])}>{b => <><dt>Freed</dt><dd class="num">{size(b())}</dd></>}</Show><Show when={best()?.doing}><dt>It did</dt><dd>{CAUSE_TEXT[best()!.doing!]}</dd></Show><dt>Known</dt><dd>{known()}</dd></dl>
    <Show when={best()?.inside !== undefined && [best()!.inside!]}>{k => { const kid = () => k()[0], way = () => best()!.t1 - best()!.t0 - elapsed(kid()); return <><Head t="Inside the call" sub={<RootLink i={kid()} />} /><CauseTable totals={a.ledger(kid()).totals} /><p class="sub">The other process took <span class="num">{ms(elapsed(kid()))}</span> of the <span class="num">{ms(best()!.t1 - best()!.t0)}</span>.<Show when={way() > 0}> The way there and back took <span class="num">{ms(way())}</span>.</Show></p></>; }}</Show>
    <Show when={Object.keys(totals()).length > 1}><CauseTable totals={totals()} /></Show>
    <Show when={best() && hidden(best()!)}>{h => <><Head t="The thread was busy" /><p>Up to <b class="num">{ms(h().stall)}</b> of this wait can be a queue: the answer may have been there while this ran.</p><RootLine i={h().root} us={h().us} c="queued" /></>}</Show>
    <Show when={who().length}><Head t={GROUP_OF[cause()] === 'held' ? 'Who had it' : 'What ran instead'} n={who().length} /><Some of={who()} most={6}>{([w, us]) => <RootLine i={w} us={us} />}</Some></Show>
    <Show when={fns().length}><Head t="Functions on the thread" sub="from samples" /><For each={fns()}>{x => <div class="line"><Place f={x.f} /><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</For></Show>
    <Show when={place() >= 0}><Head t="Code" sub={<Place f={place()} />} /><Code f={place()} around={4} /></Show>
    <Show when={f().length}><Head t="What would fix it" /><For each={f().slice(0, 4)}>{f => <button class="row fline" onClick={() => toFix(f)}><Dot c={CAUSE_OF[f.kind]} /><span>{doIt(f)}</span></button>}</For></Show>
  </>;
}
const weights = () => weigh(S.scope().range);
/** The user's functions, by what they cost others. The table, the inspector and the overview use these same numbers. */
const table = later(() => functions(weights()));
const itself = (f: Id) => { const k = fnKey(f); return table().find(x => fnKey(x.f) === k); };
/** Objects are sampled over the whole recording, with no times. */
const Made = (p: { f: Id }) => <Show when={seesAllocs() && isOwn(data.rec.frames[p.f]) && allocator(p.f)}>{x => <p><b class="num">{size(x().bytes)}</b> of new objects over the whole recording, {pct(x().share)} of all.</p>}</Show>;
/** The inspector for a function. */
export function FrameInfo(p: { f: Id }) {
  const ws = createMemo(weights), fr = () => data.rec.frames[p.f];
  const mine = createMemo(() => { if (p.f < 0) return undefined; const k = fnKey(p.f); let all = 0, own = 0, dark = 0, cost = 0, self = 0; const up = new Map<Id, number>(), down = new Map<Id, number>(); for (const [s, w] of ws()) { const st = data.rec.stacks[s] ?? [], i = st.findIndex(f => fnKey(f) === k); if (i < 0) continue; all += w.all; own += w.own; dark += w.dark; cost += w.cost; if (fnKey(st[st.length - 1]) === k) self += w.all; if (i > 0) up.set(st[i - 1], (up.get(st[i - 1]) ?? 0) + w.all); if (i < st.length - 1) down.set(st[i + 1], (down.get(st[i + 1]) ?? 0) + w.all); } const sort = (m: Map<Id, number>) => [...m].sort((x, y) => y[1] - x[1]); return { all, own, dark, cost, self, me: itself(p.f), up: sort(up), down: sort(down) }; });
  const steps = createMemo(() => { if (p.f < 0) return 0; const k = fnKey(p.f), has = data.rec.stacks.map(s => s.some(f => fnKey(f) === k)); let n = 0; for (const x of data.rec.nodes) if (x.stack >= 0 && has[x.stack] && x.root >= 0) n++; return n; });
  const why = createMemo(() => p.f < 0 ? [] : data.findings.filter(f => f.evidence.some(e => e.frame !== undefined && e.frame >= 0 && fnKey(e.frame) === fnKey(p.f))));
  return <Show when={p.f >= 0 && mine()}>{m => <>
    <div class="kick">{isOwn(fr()) ? 'Your function' : 'Library or runtime function'}</div><h3 class="mono wrap">{fnName(p.f)}</h3><p class="sub mono wrap">{fr().file}{fr().line > 0 ? `:${fr().line}` : ''}</p>
    <Show when={m().all > 0} fallback={<p class="sub">No CPU sample has it on the stack.{steps() ? ` It started ${many(steps(), 'async step')}.` : ''}</p>}>
      <div class="mini3 num"><span class="sub">CPU</span><span class="sub">Own path</span><span class="sub">Made others wait</span><Show when={m().me}>{x => <><b>{ms(x().all)}</b><b>{ms(x().own)}</b><b>{ms(x().cost)}</b></>}</Show></div>
      <Show when={Math.abs(m().all - (m().me?.all ?? 0)) > 100}><p class="sub">With {isOwn(fr()) ? 'your other functions' : 'everything'} that it calls: {ms(m().all)} of CPU, {ms(m().own)} on its own request's path, {ms(m().cost)} of waiting by others.</p></Show>
      <p class="next">{m().own + m().cost < m().all * 0.05 ? m().dark > m().all * 0.02 ? 'It can be on the path, but the recording does not know it. Nothing says if a faster version saves time.' : 'A faster version saves nobody any time.' : m().cost > m().own ? 'It costs others more than its own request. Move it off the loop, or cut it into pieces.' : 'It is on the path of the request that runs it. A faster version shows directly.'}</p></Show>
    <Made f={p.f} />
    <Head t="Code" /><Code f={p.f} />
    <Show when={why().length}><Head t="What would fix it" n={why().length} /><For each={why()}>{f => <button class="row fline" onClick={() => toFix(f)}><Dot c={CAUSE_OF[f.kind]} /><span>{doIt(f)}</span></button>}</For></Show>
    <Show when={m().up.length}><Head t="Called by" /><Some of={m().up} most={5}>{([f, us]) => <div class="line"><Place f={f} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
    <Show when={m().down.length}><Head t="Calls" /><Some of={m().down} most={5}>{([f, us]) => <div class="line"><Place f={f} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
  </>}</Show>;
}
const nameOf = (r: Id) => r < 0 ? `Code of no ${noun(1)}` : data.rec.roots[r].name;
export function ResourceInfo(p: { r: Id }) {
  const r = () => a.resources[p.r], holds = createMemo(() => a.holds.map((h, i) => ({ h, i })).filter(x => x.h.resource === p.r && x.h.grant >= 0 && (x.h.root < 0 || S.scope().has[x.h.root])));
  const times = createMemo(() => holds().filter(x => x.h.release >= 0).map(x => x.h.release - x.h.grant).sort((x, y) => x - y)), waits = createMemo(() => holds().filter(x => x.h.grant - x.h.request > 50).map(x => x.h.grant - x.h.request).sort((x, y) => x - y));
  const span = () => { const s = S.scope().range; return s ? s[1] - s[0] : data.rec.meta.end; };
  const who = createMemo(() => { const m = new Map<Id, number>(); for (const b of a.blame().rows) if (b.resource === p.r && b.culprit !== b.victim && S.scope().has[b.victim]) m.set(b.culprit, (m.get(b.culprit) ?? 0) + b.us); return [...m].sort((x, y) => y[1] - x[1]); });
  return <><div class="kick">{r().kind === 'lock' ? 'Lock' : r().kind === 'pool' ? 'Pool' : 'Threads'}, size {r().capacity}{r().inferred ? ', inferred' : ''}</div><h3 class="mono wrap">{r().name}</h3>
    <Show when={times().length} fallback={<p class="sub">The recorder did not see each take and release of this one. The engine found it because {noun()} handed it to each other. Name it with <span class="mono">resource()</span> from the SDK to see how long each holds it.</p>}>
      <dl class="kv2"><dt>Taken</dt><dd class="num">{count(holds().length)} times</dd><dt>In use</dt><dd class="num">{Math.round(sum({ run: times().reduce((x, y) => x + y, 0) }) / (span() * r().capacity) * 100)}% of its size</dd><dt>Held</dt><dd class="num">p50 {ms(quantile(times(), 0.5))}, p95 {ms(quantile(times(), 0.95))}, longest {ms(times()[times().length - 1])}</dd><dt>Waited</dt><dd class="num">{waits().length ? `${count(waits().length)} times, longest ${ms(waits()[waits().length - 1])}` : 'never'}</dd></dl>
      <Head t="Longest holds" /><Some of={[...holds()].filter(x => x.h.release >= 0).sort((x, y) => y.h.release - y.h.grant - (x.h.release - x.h.grant))} most={6}>{x => <div class="line"><RootLink i={x.h.root} /><span class="grow" /><span class="num">{ms(x.h.release - x.h.grant)}</span></div>}</Some></Show>
    <Show when={r().site >= 0}><Head t="Code" sub={<Place f={r().site} />} /><Code f={r().site} /></Show>
    <Show when={who().length}><Head t="Kept others waiting" n={who().length} /><Some of={who()} most={6}>{([i, us]) => <div class="line"><RootLink i={i} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show></>;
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
    <dl class="kv2"><Show when={th()}><dt>Ran for</dt><dd><RootLink i={e().root} /><Show when={mixed(e())}> <span class="sub">had {pct(e().share)} of it</span></Show></dd></Show><Show when={th() && madeIn(e().thread, e().t0, e().t1)}>{b => <><dt>Allocated</dt><dd class="num">about {size(b())}</dd></>}</Show><dt>Longest</dt><dd><RootLink i={e().victims[0].root} /> <span class="num">{ms(e().victims[0].us)}</span></dd>
      <Show when={e().drained >= 0 && th()}><dt>Then</dt><dd class="num">{e().drained - e().t1 < 100 ? 'The queue was empty when it ended.' : `The thread was busy for ${ms(e().drained - e().t1)} more.`}{e().after > 1000 ? ` That added about ${ms(e().after)} of waiting (an estimate).` : ''}</dd></Show></dl>
    <div class="acts"><Show when={!th()}><button class="btn" onClick={() => go({ s: `x:${e().resource}` })}>About this {a.resources[e().resource].kind}</button></Show></div>
    <Head t="Who paid" n={paid().length} sub="by kind" /><Some of={paid()} most={6}>{([k, x]) => <div class="line"><span class="cut">{k}</span><span class="sub num">{count(x.n)}</span><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</Some>
    <Show when={e().parts.length > 1} fallback={<Show when={!e().parts.length && fns().length > 1}><Head t="Functions in it" sub="from samples" /><For each={fns()}>{x => <div class="line"><Place f={x.frame} /><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</For></Show>}><Head t="What the time was" sub="from samples" /><div class="cbar partbar"><For each={e().parts}>{x => <span style={{ width: `${x.us / e().parts.reduce((s, q) => s + q.us, 0) * 100}%`, background: partColor(e().parts, x) }} onPointerMove={v => tip(v, () => <><b>{x.text} <span class="right">{ms(x.us)}</span></b></>)} onPointerLeave={hideTip} />}</For></div><Some of={e().parts} most={6}>{x => <div class="line"><Dot color={partColor(e().parts, x)} /><Show when={x.frame !== undefined && x.frame >= 0} fallback={<span class="sub cut">{x.text}</span>}><Place f={x.frame!} /></Show><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</Some></Show>
    <Show when={f() >= 0}><Head t="Code" sub={<Place f={f()} />} /><Code f={f()} /></Show>
    <Show when={why().length}><Head t="What would fix it" n={why().length} /><Some of={why()} most={4}>{x => <button class="row fline" onClick={() => toFix(x)}><Dot c={CAUSE_OF[x.kind]} /><span>{doIt(x)}</span></button>}</Some></Show></>;
}
