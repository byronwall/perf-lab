/** The right column. It shows what is selected: a finding, a request, a block of time, a kind, a function, a pair, a resource or a cause. */
import { createEffect, createMemo, createSignal, For, Match, on, Show, Switch } from 'solid-js';
import { a, blamed, count, data, elapsed, many, ms, noun, pct, placeOf, replay, S, slowest, stuck, sum, type Answer, type Totals } from './data.ts';
import { CAUSE_TEXT, spot, stackOf, type Cause, type Deep, type Finding } from '../../src/engine/index.ts';
import { finding as asText } from '../../src/text.ts';
import { colorOf, GROUP_OF } from './look.ts';
import { at, go, view } from './state.ts';
import { CauseBar, CauseTable, Code, Copy, Dot, Head, openRoot, Place, RootLink, RootRow, Some } from './ui.tsx';
import { hidden, loose, model, moments, sampled, whole } from './request.ts';
import { tenth, CAUSE_OF, openFinding, pickFinding, nearIn, placeIn, shown, Spread } from './views/Findings.tsx';
import { FrameInfo } from './views/Code.tsx';
import { EventInfo, PairInfo, ResourceInfo, WhoStart } from './views/Who.tsx';
import { CauseInfo, SlowStart } from './views/Slow.tsx';
import { first, WhatIfInfo } from './views/WhatIf.tsx';
import { RangeInfo } from './views/Threads.tsx';
import { CompareInfo } from './views/Compare.tsx';
import { eventOf } from './events.ts';
import { near } from './near.ts';
import { darkFrom } from './overview.tsx';
import type { Id } from '../../src/recording.ts';

export function Inspector() {
  const what = createMemo(() => { const s = at('s'); return s === undefined || s === 'f' ? undefined : [s.slice(0, 1), s.slice(2)] as const; });
  const is = (k: string) => what()?.[0] === k;
  let el!: HTMLElement;
  createEffect(on([() => at('s'), () => at('f'), () => at('r'), view], () => el.scrollTop = 0, { defer: true }));
  return <aside class="rail" ref={el} aria-label="Selection">
    <Switch fallback={<Switch>
      <Match keyed when={view() === 'findings' && shown()}>{f => <FindingInfo f={f} />}</Match>
      <Match when={view() === 'request' && S.root() >= 0}><RootInfo i={S.root()} /></Match>
      <Match when={view() === 'threads'}><RangeInfo /></Match>
      <Match when={view() === 'who'}><WhoStart /></Match>
      <Match when={view() === 'slow'}><SlowStart /></Match>
      <Match when={view() === 'whatif'}><WhatIfInfo /></Match>
      <Match when={view() === 'code'}><FrameInfo f={-1} /></Match>
      <Match when={view() === 'compare' && data.compare}><CompareInfo /></Match>
      <Match when={true}><Nothing /></Match>
    </Switch>}>
      <Match when={is('s') && view() === 'request' && S.root() >= 0}><BlockInfo i={S.root()} /></Match>
      <Match when={is('k')}><KindInfo name={what()![1]} /></Match>
      <Match when={is('n') && data.rec.frames[+what()![1]]}><FrameInfo f={+what()![1]} /></Match>
      <Match keyed when={is('b') && eventOf(at('s'))}>{e => <EventInfo e={e} />}</Match>
      <Match when={is('x') && a.resources[+what()![1]]}><ResourceInfo r={+what()![1]} /></Match>
      <Match when={is('c') && view() === 'slow'}><CauseInfo c={what()![1] as Cause} /></Match>
    </Switch>
  </aside>;
}

const Nothing = () => <Show when={!S.scope().all} fallback={<><h3>No finding.</h3><p class="sub">No wait and no code of this recording is long enough to report. Choose a {noun(1)} to see where its time went.</p></>}><h3>No finding in this selection.</h3><p class="sub">{many(S.scope().ids.length, noun(1))} of {count(data.rec.roots.length)} are in it.</p><div class="acts"><button class="btn" onClick={() => go({ t: undefined, k: undefined })}>Show the whole recording</button></div></Show>;

/** A whole command line. It wraps, so nothing of it is cut. */
const Command = (p: { text: string }) => <pre class="lines cmd">{p.text}</pre>;

/* ---------- a finding ---------- */
/** How much of the time lost was timed, how much follows from other events, and how much is a bound. */
function Certain(p: { c: Finding['certain'] }) {
  const parts = () => ([['measured', p.c.measured, 'measured'], ['inferred', p.c.inferred, 'inferred'], ['bound', p.c.bound, 'at most']] as const).filter(x => x[1] >= 0.5);
  return <Show when={parts().length}><div class="sure"><For each={parts()}>{([k, us]) => <i class={k} style={{ 'flex-grow': us }} />}</For></div>
    <div class="certain"><For each={parts()}>{([k, us, t]) => <span><i class={`sure1 ${k}`} /><b class="num">{ms(us)}</b> {t}</span>}</For></div></Show>;
}
export function FindingInfo(p: { f: Finding }) {
  const f = () => p.f, place = createMemo(() => placeIn(f())), ex = () => f().exemplar;
  /** Whose time a fix is shown on. A wait before the server read the request is the caller's. */
  const pays = () => { const up = ex() >= 0 && f().kind === 'arrival' ? data.rec.roots[ex()].parent ?? -1 : -1; return up >= 0 ? up : ex(); };
  /** Of the requests whose code leaves the loop: the one that ran the most. The example waits; this one keeps its time. */
  const mover = createMemo(() => { let best: Id | undefined, most = 0; for (const c of f().change ?? []) if ('away' in c && c.away.root !== undefined && c.away.root !== pays()) { const us = a.ledger(c.away.root).totals.run ?? 0; if (us > most) { most = us; best = c.away.root; } } return best; });
  const [r, setR] = createSignal<Answer>(), sure = () => f().saving.replayed && f().saving.verdict === 'replay', with_ = () => data.pairs.flatMap(q => { const o = q.a === f().id ? q.b : q.b === f().id ? q.a : '', x = data.findings.find(x => x.id === o); return x?.saving.replayed && f().saving.replayed && q.alone[0] > 0 && q.alone[1] > 0 ? [{ id: o, both: q.both, sum: q.alone[0] + q.alone[1] }] : []; });
  createEffect(() => { const g = f(); setR(undefined); if (g.change && pays() >= 0) replay(g.change, { after: pays(), limits: [pays()], code: mover(), rank: 2 }).then(x => { if (f() === g) setR(x); }); });
  const span2 = () => Math.max(elapsed(mover()!), r()?.code?.total ?? 0);
  const prompt = () => [`A performance recording of \`${data.rec.meta.command}\` has this finding. Fix it, or say why it is not worth a fix.`, '', asText(a, f()), '', ...(place() >= 0 ? [`Code: ${data.rec.frames[place()].file}:${data.rec.frames[place()].line}`, ''] : []),
    'To see where the time of the example went:', `  node src/cli.ts root ${data.dir} ${ex()}`, 'After the change, record again and compare the finding:', `  node src/cli.ts explain ${data.dir}`].join('\n');
  return <>
    <div class="kick"><Dot c={CAUSE_OF[f().kind]} />Finding {f().id}</div><h3>{f().title}</h3>
    <dl class="kv2">
      <dt>Saving</dt><dd><Show when={f().saving.us > 0 && (f().saving.worst > 0 || !f().saving.replayed)} fallback={f().saving.text}>{sure() ? '' : 'Up to '}<b class="num">{ms(f().saving.us)}</b> over {many(f().roots.length, noun(1))}{tenth(f()) ? ', for 10% off' : ''}. <span class="sub">{sure() ? 'From a replay.' : f().saving.replayed ? 'The replay gives only a bound.' : 'Not replayed: the time in the ledgers.'}</span></Show></dd>
      <For each={with_()}>{w => <><dt>With {w.id}</dt><dd>{ms(w.both)} for both, over all {noun()}, not {ms(w.sum)}: {w.both < w.sum ? 'they save the same wait' : 'each alone only moves the wait'}.</dd></>}</For>
      <dt>Known</dt><dd>{f().how.replace(/ Of the [\d.,]+ \S+( in all)?: .*$/, '')}<Certain c={f().certain} /></dd>
      <Show when={f().limits}><dt>Limit</dt><dd>{f().limits}</dd></Show>
    </dl>
    <Show when={ex() >= 0 && f().change}>
      <Head t="If it is fixed" sub={<RootLink i={pays()} more={{ f: f().id }} />} />
      <div class="ba"><span>Now</span><CauseBar totals={a.ledger(pays()).totals} of={elapsed(pays())} h={16} /><span class="num">{ms(elapsed(pays()))}</span>
        <span>Then</span><Show when={r()?.after} fallback={<span class="sub wait">{stuck() ? 'This browser does not run the replay.' : !r() ? 'Replaying…' : `No prediction. ${r()!.invalid ?? r()!.whys[r()!.why[pays()]]}`}</span>}>{z => <CauseBar totals={scale(z().totals, r()!.now[pays()])} away={z().away} of={elapsed(pays())} h={16} />}</Show><span class="num">{r()?.after ? ms(r()!.now[pays()]) : ''}</span></div>
      <Show when={mover() !== undefined}><Head t="The code that moves" sub={<RootLink i={mover()!} more={{ f: f().id }} />} />
        <div class="ba"><span>Now</span><CauseBar totals={a.ledger(mover()!).totals} of={span2()} h={16} /><span class="num">{ms(elapsed(mover()!))}</span>
          <span>Then</span><Show when={r()?.code} fallback={<span class="sub wait">{!r() ? stuck() ? '' : 'Replaying…' : 'No prediction for this one.'}</span>}>{z => <CauseBar totals={z().totals} away={z().away} of={span2()} h={16} />}</Show><span class="num">{r()?.code ? ms(r()!.code!.total) : ''}</span></div>
        <p class="sub offkey"><i class="offloop" style={{ '--offloop': colorOf('run') }} />Its own code, off the thread: other code can run.</p></Show>
    </Show>
    <div class="acts"><Show when={ex() >= 0}><button class="btn primary" onClick={() => openFinding(f())}>Open the example</button></Show><Show when={f().change}><button class="btn" onClick={() => go({ v: 'whatif', w: `${f().id}:${first(f())}`, s: undefined })}>Try in What if</button></Show><Copy label="Copy for an agent" text={prompt} /></div>
    <Head t="Evidence" />
    <div class="ev"><For each={f().evidence.filter(e => e.text)}>{e => {
      const act = () => e.root !== undefined && e.root >= 0 ? () => openRoot(e.root!, { f: f().id, s: e.t0 !== undefined && e.t1 !== undefined && e.root === ex() ? `s:${e.t0 - data.rec.roots[e.root!].t0}-${e.t1 - data.rec.roots[e.root!].t0}` : undefined }) : e.resource !== undefined && e.resource >= 0 ? () => go({ v: 'who', s: `x:${e.resource}` }) : e.frame !== undefined && e.frame >= 0 ? () => go({ s: `n:${e.frame}` }) : undefined;
      const call = e.node !== undefined && e.node >= 0 && data.rec.nodes[e.node].io?.kind === 'child' ? data.rec.nodes[e.node].io!.detail : '';
      return <><Show when={act()} fallback={<p>{e.text}</p>}><button class="row evrow" onClick={() => act()!()}><span>{e.text}</span><span class="sub num">{e.root !== undefined && e.root >= 0 ? `#${e.root}` : e.resource !== undefined && e.resource >= 0 ? 'who' : 'code'}</span></button></Show><Show when={call && !e.text.includes(call)}><Command text={call} /></Show></>;
    }}</For></div>
    <Show when={place() >= 0}><Head t="Code" sub={<Place f={place()} />} /><Code f={place()} /><Show when={place() === nearIn(f()) && f().evidence.every(e => e.frame === undefined || e.frame < 0)}><p class="sub">The call has no stack of its own. A CPU sample shows this function just before it.</p></Show></Show>
    <Head t="Next" /><p class="next">{f().next}</p>
    <Show when={f().roots.length > 1}><Head t={`Affected ${noun()}`} n={f().roots.length} /><Some of={f().roots} most={6}>{i => <RootRow i={i} max={Math.max(...f().roots.slice(0, 200).map(elapsed))} more={{ f: f().id }} />}</Some></Show>
  </>;
}
/** The ledger of the changed timeline rounds to microseconds, and `now` cancels errors of the model. Fit one to the other. */
const scale = (t: Totals, to: number): Totals => { const k = to / (sum(t) || 1); return Object.fromEntries(Object.entries(t).map(([c, v]) => [c, v * k])); };

/* ---------- a request ---------- */
const spent = (i: Id) => { const m = new Map<Id, Totals>(); for (const s of a.ledger(i).segs) { const b = blamed(s); if (b < 0 || b === i) continue; let t = m.get(b); if (!t) m.set(b, t = {}); t[s.cause] = (t[s.cause] ?? 0) + s.t1 - s.t0; } return [...m].map(([b, t]) => [b, { us: sum(t), c: (Object.keys(t) as Cause[]).sort((x, y) => t[y]! - t[x]!)[0] }] as const).sort((x, y) => y[1].us - x[1].us); };
function RootInfo(p: { i: Id }) {
  const L = createMemo(() => whole(p.i)), r = () => data.rec.roots[p.i], dark = () => darkFrom(p.i), who = createMemo(() => spent(p.i));
  const known = createMemo(() => { const k: Partial<Record<Cause, 'measured' | 'inferred' | 'bound' | 'none'>> = {}, rank = { measured: 0, inferred: 1, bound: 2, none: 3 }, us: Record<string, Record<string, number>> = {}; for (const s of L().segs) (us[s.cause] ??= {})[s.known] = (us[s.cause][s.known] ?? 0) + s.t1 - s.t0; for (const c in us) { const all = Object.values(us[c]).reduce((x, y) => x + y, 0); k[c as Cause] = (Object.keys(us[c]) as (keyof typeof rank)[]).filter(x => us[c][x] > all * 0.05).sort((x, y) => rank[y] - rank[x])[0]; } return k; });
  const why = createMemo(() => data.findings.filter(f => f.roots.includes(p.i)));
  const hit = createMemo(() => { const m = new Map<Id, number>(); for (const b of a.blame().rows) if (b.culprit === p.i && b.victim !== p.i) m.set(b.victim, (m.get(b.victim) ?? 0) + b.us); return [...m].sort((x, y) => y[1] - x[1]); });
  /** The time in each request that the path went through. */
  const passed = createMemo(() => { const m = new Map<Id, number>(); for (const s of L().segs as Deep[]) { const k = s.in.at(-1) ?? p.i; m.set(k, (m.get(k) ?? 0) + s.t1 - s.t0); } return [...m].sort((x, y) => y[1] - x[1]); });
  const top = () => (Object.keys(L().totals) as Cause[]).sort((x, y) => L().totals[y]! - L().totals[x]!)[0];
  const kids = createMemo(() => data.rec.roots.flatMap((x, i) => x.parent === p.i ? [i] : []));
  return <>
    <div class="kick">{noun(1)[0].toUpperCase() + noun(1).slice(1)} #{p.i}</div>
    <h3>{{ measured: '', none: '', inferred: 'About ', bound: 'Up to ' }[known()[top()] ?? 'measured']}{pct((L().totals[top()] ?? 0) / (L().t1 - L().t0 || 1))} of it was {top() === 'unknown' && dark() !== undefined ? 'not recorded' : CAUSE_TEXT[top()]}.</h3>
    <Show when={dark() !== undefined}><p class="flagged">Not recorded from {ms(dark()! - L().t0)} on: the log of the recorder was full. What the server did after that is not known.</p></Show>
    <CauseTable totals={L().totals} known={known()} />
    <Show when={passed().length > 1}><Head t="In which request" n={passed().length} sub="its calls are opened" /><For each={passed()}>{([k, us]) => <div class="line"><Show when={k !== p.i} fallback={<span>This one, and the way there and back</span>}><RootLink i={k} /></Show><span class="grow" /><span class="num">{ms(us)}</span></div>}</For></Show>
    <Show when={who().length}><Head t="It waited for" n={who().length} /><Some of={who()} most={5}>{([w, x]) => <RootLine i={w} us={x.us} c={x.c} />}</Some></Show>
    <Show when={hit().length}><Head t="It delayed" n={hit().length} sub={`${ms(hit().reduce((s, x) => s + x[1], 0))} in all`} /><Some of={hit()} most={5}>{([w, us]) => <RootLine i={w} us={us} />}</Some></Show>
    <Show when={why().length}><Head t="Findings here" n={why().length} /><For each={why()}>{f => <button class="row fline" onClick={() => { pickFinding(f); go({ v: 'findings' }, 'replace'); }}><span class="num sub">{f.id}</span><Dot c={CAUSE_OF[f.kind]} /><span>{f.title}</span></button>}</For></Show>
    <Show when={kids().length}><Head t="It asked another process" n={kids().length} /><Some of={kids()} most={5}>{i => <RootLine i={i} us={elapsed(i)} />}</Some></Show>
    <Head t="Facts" /><dl class="kv2"><dt>Started</dt><dd class="num">{ms(r().t0)} into the recording</dd><For each={Object.entries(r().attrs)}>{([k, v]) => <><dt>{k}</dt><dd class="wrap">{String(v)}</dd></>}</For></dl>
  </>;
}
export function RootLine(p: { i: Id; us: number; c?: Cause; sub?: string }) { return <div class="line"><Show when={p.c}><Dot c={p.c} /></Show><RootLink i={p.i} /><Show when={p.sub}><span class="sub">{p.sub}</span></Show><span class="grow" /><span class="num">{ms(p.us)}</span></div>; }

/* ---------- a block of time in a request ---------- */
function BlockInfo(p: { i: Id }) {
  const L = () => whole(p.i), span = createMemo(() => { const m = /^s:(\d+)-(\d+)$/.exec(at('s')!); return m ? [L().t0 + +m[1], L().t0 + +m[2]] as const : [L().t0, L().t1] as const; });
  const segs = createMemo(() => L().segs.filter(s => s.t1 > span()[0] && s.t0 < span()[1]).map(s => ({ s, us: Math.min(s.t1, span()[1]) - Math.max(s.t0, span()[0]) })));
  const totals = createMemo(() => { const t: Totals = {}; for (const { s, us } of segs()) t[s.cause] = (t[s.cause] ?? 0) + us; return t; });
  const cause = () => (Object.keys(totals()) as Cause[]).sort((x, y) => totals()[y]! - totals()[x]!)[0] ?? 'unknown', all = () => span()[1] - span()[0];
  const best = createMemo(() => segs().filter(x => x.s.cause === cause()).sort((x, y) => y.us - x.us)[0]?.s);
  const who = createMemo(() => { const m = new Map<Id, number>(); for (const { s, us } of segs()) { const b = blamed(s); if (b >= 0 && b !== p.i) m.set(b, (m.get(b) ?? 0) + us); } return [...m].sort((x, y) => y[1] - x[1]); });
  const thread = () => segs().find(x => x.s.thread >= 0)?.s.thread ?? -1, fns = createMemo(() => GROUP_OF[cause()] === 'blocked' || cause() === 'run' ? sampled(best()?.thread ?? thread(), span()[0], span()[1]).slice(0, 5) : []);
  const node = () => { const b = best(); return b && b.node >= 0 ? data.rec.nodes[b.node] : undefined; };
  const place = () => fns()[0]?.f ?? (best()?.via ? placeOf(best()!.via!.stack) : node() ? spot(a.graph, stackOf(a.graph, best()!.node))?.frame ?? near(a, best()!.node) : -1);
  const row = createMemo(() => { const b = best(); return b ? model(p.i).rowOf(b) : undefined; });
  const inside = () => (best() as { in?: Id[] } | undefined)?.in?.at(-1) ?? p.i, when = () => { const b = best(); return b && b.node >= 0 && b.cause !== 'run' && b.cause !== 'gc' ? moments(b.node) : undefined; };
  const known = () => { const k = best()?.known ?? 'none'; return { measured: 'Measured.', inferred: 'Inferred: the recording proves who, not each instant.', bound: `The end is known only as an interval${best()?.stall ? `: up to ${ms(best()!.stall)} may be time in a queue` : ''}.`, none: 'No recorded event says what ended this wait.' }[k]; };
  const say = () => { const c = cause(), g = GROUP_OF[c], x = who()[0], n = x ? data.rec.roots[x[0]].name : ''; return g === 'blocked' ? c === 'self' ? 'It was ready, but its own other code ran.' : x ? `It was ready, but ${n} ran.` : 'It was ready, but the thread did something else.' : g === 'held' ? x ? `It waited for something that ${n} had.` : 'It waited for something another had.' : c === 'run' ? 'Its own code ran.' : c === 'gc' ? 'The runtime collected garbage.' : g === 'outside' ? `It waited for ${CAUSE_TEXT[c] === 'timer' ? 'a timer' : `the ${CAUSE_TEXT[c]}`}.` : 'Nothing recorded says what it waited for.'; };
  const f = createMemo(() => data.findings.filter(f => f.roots.includes(p.i) && (GROUP_OF[CAUSE_OF[f.kind]] === GROUP_OF[cause()])));
  return <>
    <div class="kick"><Dot c={cause()} />{CAUSE_TEXT[cause()]}<span class="grow" /><button class="btn quiet" onClick={() => go({ s: undefined })}>Whole {noun(1)}</button></div>
    <h3><span class="num">{ms(all())}</span>. {(totals()[cause()] ?? 0) < all() * 0.75 ? `Many short pieces. The most is ${CAUSE_TEXT[cause()]}: ${ms(totals()[cause()] ?? 0)}.` : say()}</h3>
    <dl class="kv2"><dt>When</dt><dd class="num">{ms(span()[0] - L().t0)} to {ms(span()[1] - L().t0)}, {pct(all() / (L().t1 - L().t0 || 1))} of the time<Show when={best() && loose(best()!)}><span class="sub">. Short waits added up: they lay between {ms(best()!.span![0] - L().t0)} and {ms(best()!.span![1] - L().t0)}</span></Show></dd><Show when={inside() !== p.i}><dt>In</dt><dd><RootLink i={inside()} /></dd></Show><Show when={when()}>{m => <><dt>Started</dt><dd class="num">{ms(m().start - L().t0)}</dd><dt>Ready</dt><dd class="num">{m().est || m().hi - m().lo > 500 ? 'about ' : ''}{ms(m().hi - L().t0)}</dd><dt>Ran</dt><dd class="num">{ms(m().ran - L().t0)}<Show when={m().ran - m().hi > 500}>, {m().est || m().hi - m().lo > 500 ? 'about ' : ''}{ms(m().ran - m().hi)} later</Show></dd></>}</Show><Show when={row()}><dt>Step</dt><dd class="mono wrap">{row()!.label || row()!.sub}</dd></Show>
      <Show when={node()?.io?.detail && node()!.io!.detail !== row()?.label}><dt>Call</dt><dd class="mono wrap">{node()!.io!.detail}</dd></Show><Show when={best() && best()!.by.resource >= 0}><dt>For</dt><dd><button class="link" onClick={() => go({ v: 'who', s: `x:${best()!.by.resource}` })}>{a.resources[best()!.by.resource].name}</button></dd></Show><Show when={best()?.doing}><dt>It did</dt><dd>{CAUSE_TEXT[best()!.doing!]}</dd></Show><dt>Known</dt><dd>{known()}</dd></dl>
    <Show when={best()?.inside !== undefined && [best()!.inside!]}>{k => { const kid = () => k()[0], way = () => best()!.t1 - best()!.t0 - elapsed(kid()); return <><Head t="Inside the call" sub={<RootLink i={kid()} />} /><CauseTable totals={a.ledger(kid()).totals} /><p class="sub">The other process took <span class="num">{ms(elapsed(kid()))}</span> of the <span class="num">{ms(best()!.t1 - best()!.t0)}</span>.<Show when={way() > 0}> The way there and back took <span class="num">{ms(way())}</span>.</Show></p></>; }}</Show>
    <Show when={Object.keys(totals()).length > 1}><CauseTable totals={totals()} /></Show>
    <Show when={best() && hidden(best()!)}>{h => <><Head t="The thread was busy" /><p>Up to <b class="num">{ms(h().stall)}</b> of this wait can be a queue: the answer may have been there while this ran.</p><RootLine i={h().root} us={h().us} c="queued" /></>}</Show>
    <Show when={who().length}><Head t={GROUP_OF[cause()] === 'held' ? 'Who had it' : 'What ran instead'} n={who().length} /><Some of={who()} most={6}>{([w, us]) => <RootLine i={w} us={us} />}</Some></Show>
    <Show when={fns().length}><Head t="Functions on the thread" sub="from samples" /><For each={fns()}>{x => <div class="line"><Place f={x.f} /><span class="grow" /><span class="num">{ms(x.us)}</span></div>}</For></Show>
    <Show when={place() >= 0}><Head t="Code" sub={<Place f={place()} />} /><Code f={place()} around={4} /></Show>
    <Show when={f().length}><Head t="Findings here" /><For each={f().slice(0, 4)}>{f => <button class="row fline" onClick={() => { pickFinding(f); go({ v: 'findings' }, 'replace'); }}><span class="num sub">{f.id}</span><Dot c={CAUSE_OF[f.kind]} /><span>{f.title}</span></button>}</For></Show>
  </>;
}

/* ---------- a kind ---------- */
function KindInfo(p: { name: string }) {
  const k = () => S.kinds().find(k => k.name === p.name), on = () => at('k') === p.name;
  const mine = createMemo(() => S.rows().filter(r => r.ids.some(i => data.rec.roots[i].name === p.name)));
  const d = () => [Math.log10(Math.max(10, Math.min(...k()!.ids.map(elapsed)))), Math.log10(Math.max(...k()!.ids.map(elapsed)) * 1.02)] as [number, number];
  return <Show when={k()} fallback={<p class="sub">No {p.name} in this time range.</p>}>{k => <>
    <div class="kick">Kind of {noun(1)}</div><h3>{p.name}</h3>
    <dl class="kv2"><dt>Count</dt><dd class="num">{count(k().ids.length)}{k().failed ? `, ${count(k().failed)} failed` : ''}{k().open ? `, ${count(k().open)} not finished` : ''}</dd><dt>Elapsed</dt><dd class="num">p50 {ms(k().p50)}, p95 {ms(k().p95)}, slowest {ms(k().max)}</dd></dl>
    <Show when={k().ids.length > 1}><Spread k={k()} span={d()} w={340} /></Show>
    <div class="acts"><button class="btn" classList={{ on: on() }} aria-pressed={on()} onClick={() => go({ k: on() ? undefined : p.name })}>{on() ? 'Remove the filter' : 'Show only these'}</button><button class="btn" onClick={() => go({ v: 'slow', c: p.name, s: undefined })}>Slow against normal</button></div>
    <Head t="Where its time went" /><CauseTable totals={k().totals} />
    <Show when={mine().length}><Head t="Findings" n={mine().length} /><Some of={mine()} most={5}>{r => <button class="row fline" onClick={() => { pickFinding(r.f); go({ v: 'findings' }, 'replace'); }}><span class="num sub">{r.f.id}</span><Dot c={CAUSE_OF[r.f.kind]} /><span>{r.f.title}</span></button>}</Some></Show>
    <Head t="Slowest" /><Some of={slowest(k().ids)} most={6}>{i => <RootRow i={i} max={k().max || elapsed(i)} more={{ f: undefined }} />}</Some>
  </>}</Show>;
}
