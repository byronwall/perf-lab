import { createMemo, createRoot, createSignal, For, onCleanup, Show } from 'solid-js';
import { count, data, fileOf, fnName, fnText, linesAt, isOwn, many, ms, noun, S, tidy } from '../data.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { events, extra, frameOf } from '../events.ts';
import { Code as Lines, Head, hideTip, tip, Place, Seg, Some } from '../ui.tsx';
import { delayOf, Flame, FlameFrames, FlameKey, fnKey, functions, payers, weigh, type Weight } from '../flame.tsx';
import type { Id } from '../../../src/recording.ts';

export const weights = () => weigh(S.scope().range);
export function useWidth() { const [w, set] = createSignal(900); const o = new ResizeObserver(l => set(l[l.length - 1].contentRect.width)); onCleanup(() => o.disconnect()); return { w, ref: (x: HTMLElement) => { o.disconnect(); o.observe(x); } }; }

type Col = 'all' | 'own' | 'cost';
const COLS: [Col, string, string][] = [['all', 'CPU', 'All its CPU time, with the library code that it calls'], ['own', 'Own path', 'The part of that CPU that its own request had to wait for'], ['cost', 'Made others wait', 'How long other requests waited while it ran, all of them added up. It can be more than its CPU.']];
const [sort, setSort] = createSignal<Col>('cost');
/** The user's functions, by what they cost others. The table, the inspector and the overview use these same numbers. */
const table = (() => { let m: (() => (Weight & { f: Id })[]) | undefined; return () => (m ??= createRoot(() => createMemo(() => functions(weights()).filter(f => f.all > 0))))(); })();
const itself = (f: Id) => { const k = fnKey(f); return table().find(x => fnKey(x.f) === k); };
const chosenFn = () => { const m = /^n:(\d+)$/.exec(at('s') ?? ''); return m && data.rec.frames[+m[1]] ? +m[1] : undefined; };
extra.push(s => { const f = at('v') === 'code' && s.startsWith('n:') ? chosenFn() : undefined; if (f === undefined) return; const p = payers(f); return p.size ? { ids: p.keys(), what: `${many(p.size, noun(1))} that waited for ${fnName(f)}` } : undefined; });

export default function Code() {
  const mode = () => at('m') === 'delay' ? 'delay' : 'all', ws = createMemo(weights), W = useWidth();
  const all = createMemo(() => { let n = 0; for (const w of ws().values()) n += w.all; return n; });
  const list = createMemo(() => [...table()].sort((x, y) => y[sort()] - x[sort()] || y.all - x.all)), most = createMemo(() => ({ all: Math.max(1, ...list().map(f => f.all)), own: Math.max(1, ...list().map(f => f.own)), cost: Math.max(1, ...list().map(f => f.cost)) }));
  const worst = createMemo(() => [...table()].sort((x, y) => y.cost - x.cost)[0]), idle = createMemo(() => [...table()].filter(f => f.all > all() * 0.03 && delayOf(f) < f.all * 0.05).sort((x, y) => y.all - x.all)[0]);
  const about = () => chosenFn() ?? worst()?.f;
  return <div class="codeview"><div class="cl">
    <p class="lead"><Show when={all()} fallback="The recording has no CPU samples here."><Show when={worst()?.cost > 1000} fallback={worst()?.cost > 0 ? `No function made another ${noun(1)} wait for 1 ms or more.` : `No function made another ${noun(1)} wait.`}><span class="mono">{fnName(worst().f)}</span> ran for <b class="num">{ms(worst().all)}</b> and made others wait <b class="num">{ms(worst().cost)}</b>.</Show><Show when={idle()}>{i => <> Leave <span class="mono">{fnName(i().f)}</span> alone: <span class="num">{ms(i().all)}</span> of CPU, and nobody waited for it.</>}</Show></Show></p>
    <Head t="Your functions" n={list().length} sub="each with the library code it calls" />
    <div class="fns"><div class="kh"><span>Function</span><For each={COLS}>{([k, t, tipText]) => <button class="sort r" classList={{ on: sort() === k }} aria-pressed={sort() === k} onClick={() => setSort(k)} onPointerMove={e => tip(e, () => <>{tipText}</>, 250)} onPointerLeave={hideTip}>{t}</button>}</For></div>
      <Some of={list()} most={18}>{f => <button class="row fn" classList={{ on: at('s') === `n:${f.f}` }} aria-pressed={at('s') === `n:${f.f}`} onClick={() => go({ s: `n:${f.f}` })} onDblClick={() => { const e = runsOf(f.f)[0]; if (e) go({ v: 'who', s: `b:${e.i}`, p: undefined }); }}><span class="name"><span class="mono cut">{fnName(f.f)}</span><span class="sub mono cut">{fileOf(data.rec.frames[f.f])}:{data.rec.frames[f.f].line}</span></span>
        <For each={COLS}>{([k]) => <span class="num r mtr">{ms(f[k])}<i style={{ width: `${f[k] / most()[k] * 100}%`, background: k === 'cost' ? colorOf('queued') : k === 'own' ? colorOf('run') : P().busy }} /></span>}</For></button>}</Some></div>
  </div><div class="cr" ref={W.ref}>
    <Head t="Flame graph" sub={mode() === 'all' ? 'width is all CPU; gray code delayed nobody' : 'width is only the CPU that somebody waited for'}><span class="grow" /><FlameFrames /><Seg of={[['all', 'All CPU'], ['delay', 'Only CPU that delayed someone']]} on={mode()} pick={m => go({ m: m === 'all' ? undefined : m }, 'replace')} /></Head>
    <Flame ws={ws()} mode={mode()} width={W.w()} /><FlameKey /><Show when={about() !== undefined}><Paid f={about()!} /></Show>
  </div></div>;
}
/** The events in which a function ran the most, longest waits first. */
const runsOf = (f: Id) => { const k = fnKey(f), r = S.scope().range; return events().filter(e => { const x = frameOf(e); return x >= 0 && fnKey(x) === k && (!r || (e.t1 > r[0] && e.t0 < r[1])); }); };
/** Who paid for a function: the kinds that waited for it, and its worst single runs. */
function Paid(p: { f: Id }) {
  const by = createMemo(() => { const m = new Map<string, { us: number; n: number }>(); for (const [i, us] of payers(p.f)) { const k = data.rec.roots[i].name, x = m.get(k) ?? { us: 0, n: 0 }; x.us += us; x.n++; m.set(k, x); } return [...m].sort((x, y) => y[1].us - x[1].us); });
  const ev = createMemo(() => runsOf(p.f));
  return <div class="paid"><div class="two"><section><Head t={`Who waited for ${fnName(p.f)}`} n={by().length} sub={by().length ? 'kinds, their waiting added up' : ''} /><Show when={by().length} fallback={<p class="sub">Nobody waited for its own code.{(itself(p.f)?.own ?? 0) > 0 ? ' It costs only the request that runs it.' : ''}</p>}><Some of={by()} most={6} word="kinds">{([name, x]) => <button class="row payer" onClick={() => go({ v: 'who', s: undefined, p: undefined })}><span class="cut">{name}</span><span class="sub num r">{count(x.n)}</span><span class="gainbar"><i style={{ width: `${x.us / by()[0][1].us * 100}%`, background: colorOf('queued') }} /></span><span class="num r">{ms(x.us)}</span></button>}</Some></Show></section>
    <section><Head t="Its worst runs" n={ev().length} /><Show when={ev().length} fallback={<p class="sub">No single run of it made others wait long.</p>}><Some of={ev()} most={6} word="runs">{e => <button class="row payer" onClick={() => go({ v: 'who', s: `b:${e.i}`, p: undefined })}><span class="cut">At <span class="num">{ms(e.t0)}</span></span><span class="sub num r">{ms(e.t1 - e.t0)}</span><span class="gainbar"><i style={{ width: `${e.waited / ev()[0].waited * 100}%`, background: colorOf('queued') }} /></span><span class="num r">{ms(e.waited)}</span></button>}</Some></Show></section></div></div>;
}

/** The inspector for a function. */
export function FrameInfo(p: { f: Id }) {
  const ws = createMemo(weights), fr = () => data.rec.frames[p.f];
  const mine = createMemo(() => { if (p.f < 0) return undefined; const k = fnKey(p.f); let all = 0, own = 0, cost = 0, self = 0; const up = new Map<Id, number>(), down = new Map<Id, number>(); for (const [s, w] of ws()) { const st = data.rec.stacks[s], i = st.findIndex(f => fnKey(f) === k); if (i < 0) continue; all += w.all; own += w.own; cost += w.cost; if (fnKey(st[st.length - 1]) === k) self += w.all; if (i > 0) up.set(st[i - 1], (up.get(st[i - 1]) ?? 0) + w.all); if (i < st.length - 1) down.set(st[i + 1], (down.get(st[i + 1]) ?? 0) + w.all); } const sort = (m: Map<Id, number>) => [...m].sort((x, y) => y[1] - x[1]); return { all, own, cost, self, me: itself(p.f), up: sort(up), down: sort(down) }; });
  const steps = createMemo(() => { if (p.f < 0) return 0; const k = fnKey(p.f), has = data.rec.stacks.map(s => s.some(f => fnKey(f) === k)); let n = 0; for (const x of data.rec.nodes) if (x.stack >= 0 && has[x.stack] && x.root >= 0) n++; return n; });
  const why = createMemo(() => p.f < 0 ? [] : data.findings.filter(f => f.evidence.some(e => e.frame !== undefined && e.frame >= 0 && fnKey(e.frame) === fnKey(p.f))));
  return <Show when={p.f >= 0 && mine()} fallback={<Start />}>{m => <>
    <div class="kick">{isOwn(fr()) ? 'Your function' : 'Library or runtime function'}</div><h3 class="mono wrap">{fnName(p.f)}</h3><p class="sub mono wrap">{fr().file}{fr().line > 0 ? `:${fr().line}` : ''}</p>
    <Show when={m().all > 0} fallback={<p class="sub">No CPU sample has it on the stack.{steps() ? ` It started ${many(steps(), 'async step')}.` : ''}</p>}>
      <div class="mini3 num"><span class="sub">CPU</span><span class="sub">Own path</span><span class="sub">Made others wait</span><Show when={m().me}>{x => <><b>{ms(x().all)}</b><b>{ms(x().own)}</b><b>{ms(x().cost)}</b></>}</Show></div>
      <Show when={Math.abs(m().all - (m().me?.all ?? 0)) > 100}><p class="sub">With {isOwn(fr()) ? 'your other functions' : 'everything'} that it calls: {ms(m().all)} of CPU, {ms(m().own)} on its own request's path, {ms(m().cost)} of waiting by others.</p></Show>
      <p class="next">{m().own + m().cost < m().all * 0.05 ? 'A faster version saves nobody any time.' : m().cost > m().own ? 'It costs others more than its own request. Move it off the loop, or cut it into pieces.' : 'It is on the path of the request that runs it. A faster version shows directly.'}</p>
      <div class="acts"><button class="btn" onClick={() => go({ v: 'whatif', w: `fn${p.f}:50`, s: undefined })}>Try it 2 times faster</button><Show when={at('v') !== 'code'}><button class="btn" onClick={() => go({ v: 'code', s: `n:${p.f}`, z: undefined })}>See it in the flame graph</button></Show></div></Show>
    <Head t="Code" /><Lines f={p.f} />
    <Show when={why().length}><Head t="Findings" n={why().length} /><For each={why()}>{f => <button class="row fline" onClick={() => go({ v: 'findings', f: f.id, s: 'f', r: undefined })}><span class="num sub">{f.id}</span><span>{tidy(f.title)}</span></button>}</For></Show>
    <Show when={m().up.length}><Head t="Called by" /><Some of={m().up} most={5}>{([f, us]) => <div class="line"><Place f={f} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
    <Show when={m().down.length}><Head t="Calls" /><Some of={m().down} most={5}>{([f, us]) => <div class="line"><Place f={f} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
  </>}</Show>;
}
/** With nothing chosen: the function that delayed others the most. */
function Start() {
  const best = createMemo(() => [...table()].sort((x, y) => y.cost - x.cost || delayOf(y) - delayOf(x)).slice(0, 5));
  return <><div class="kick">Start here</div><h3>{best()[0]?.cost > 1000 ? `${fnText(best()[0].f)} made other ${noun()} wait the longest.` : 'Choose a function.'}</h3>
    <For each={best()}>{f => <button class="row fline" onClick={() => go({ s: `n:${f.f}` })}><span class="mono">{fnText(f.f)}</span><span class="num sub">{ms(f.cost)}</span></button>}</For>
    <Show when={best()[0] && linesAt(data.rec.frames[best()[0].f])}><Head t="Code" sub={<Place f={best()[0].f} />} /><Lines f={best()[0].f} /></Show></>;
}
