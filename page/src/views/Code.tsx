import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { data, linesAt, isOwn, many, ms, noun, pct, S } from '../data.ts';
import { frameText } from '../../../src/engine/index.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { Code as Lines, Head, Place, Seg, Some } from '../ui.tsx';
import { delayOf, Flame, FlameFrames, FlameKey, fnKey, functions, weigh } from '../flame.tsx';
import type { Id } from '../../../src/recording.ts';

export const weights = () => weigh(S.scope().range);
export function useWidth() { const [w, set] = createSignal(900); let el!: HTMLElement; onMount(() => { const o = new ResizeObserver(() => set(el.clientWidth)); o.observe(el); onCleanup(() => o.disconnect()); }); return { w, ref: (x: HTMLElement) => { el = x; } }; }

export default function Code() {
  const mode = () => at('m') === 'delay' ? 'delay' : 'all', ws = createMemo(weights), W = useWidth();
  const total = createMemo(() => { let all = 0, delay = 0; for (const w of ws().values()) { all += w.all; delay += delayOf(w); } return { all, delay }; });
  const list = createMemo(() => functions(ws()).sort((x, y) => mode() === 'all' ? y.all - x.all : delayOf(y) - delayOf(x)).filter(f => f.all > 0));
  const idle = createMemo(() => list().filter(f => f.all > total().all * 0.03 && delayOf(f) < f.all * 0.05));
  return <div class="codeview"><div class="cl">
    <p class="lead"><Show when={total().all} fallback="The recording has no CPU samples here."><b class="num">{pct(total().delay / total().all)}</b> of <span class="num">{ms(total().all)}</span> of CPU delayed someone.<Show when={idle().length}> Leave <span class="mono">{frameText(data.rec, idle()[0].f)}</span> alone: <span class="num">{ms(idle()[0].all)}</span> of CPU, and nobody waited for it.</Show></Show></p>
    <Head t="Your functions" n={list().length} sub="each with the library code it calls" />
    <div class="fns"><div class="kh"><span>Function</span><span class="r">CPU</span><span class="r">Delayed someone</span><span /></div>
      <Some of={list()} most={18}>{f => <button class="row fn" classList={{ on: at('s') === `n:${f.f}` }} aria-pressed={at('s') === `n:${f.f}`} onClick={() => go({ s: `n:${f.f}` })}><span class="name mono">{data.rec.frames[f.f].name} <span class="sub">{data.rec.frames[f.f].file.split('/').pop()}:{data.rec.frames[f.f].line}</span></span><span class="num r">{ms(f.all)}</span><span class="num r">{ms(delayOf(f))}</span>
        <span class="twin"><i style={{ width: `${f.all / (list()[0] ? Math.max(...list().slice(0, 1).map(x => x.all), f.all) : 1) * 100}%`, background: P().wait }} /><i style={{ width: `${delayOf(f) / Math.max(list()[0].all, f.all) * 100}%`, background: f.other > f.own ? colorOf('queued') : colorOf('run') }} /></span></button>}</Some></div>
  </div><div class="cr" ref={W.ref}>
    <Head t="Flame graph" sub={mode() === 'all' ? 'width is all CPU; gray code delayed nobody' : 'width is only the CPU that somebody waited for'}><span class="grow" /><FlameFrames /><Seg of={[['all', 'All CPU'], ['delay', 'Only CPU that delayed someone']]} on={mode()} pick={m => go({ m: m === 'all' ? undefined : m }, 'replace')} /></Head>
    <Flame ws={ws()} mode={mode()} width={W.w()} /><FlameKey />
  </div></div>;
}

/** The inspector for a function. */
export function FrameInfo(p: { f: Id }) {
  const ws = createMemo(weights), fr = () => data.rec.frames[p.f];
  const mine = createMemo(() => { if (p.f < 0) return undefined; const k = fnKey(p.f); let all = 0, own = 0, other = 0, self = 0; const up = new Map<Id, number>(), down = new Map<Id, number>(); for (const [s, w] of ws()) { const st = data.rec.stacks[s], i = st.findIndex(f => fnKey(f) === k); if (i < 0) continue; all += w.all; own += w.own; other += w.other; if (fnKey(st[st.length - 1]) === k) self += w.all; if (i > 0) up.set(st[i - 1], (up.get(st[i - 1]) ?? 0) + w.all); if (i < st.length - 1) down.set(st[i + 1], (down.get(st[i + 1]) ?? 0) + w.all); } const sort = (m: Map<Id, number>) => [...m].sort((x, y) => y[1] - x[1]); return { all, own, other, self, up: sort(up), down: sort(down) }; });
  const steps = createMemo(() => { if (p.f < 0) return 0; const k = fnKey(p.f), has = data.rec.stacks.map(s => s.some(f => fnKey(f) === k)); let n = 0; for (const x of data.rec.nodes) if (x.stack >= 0 && has[x.stack] && x.root >= 0) n++; return n; });
  const why = createMemo(() => p.f < 0 ? [] : data.findings.filter(f => f.evidence.some(e => e.frame !== undefined && e.frame >= 0 && fnKey(e.frame) === fnKey(p.f))));
  return <Show when={p.f >= 0 && mine()} fallback={<Start />}>{m => <>
    <div class="kick">{isOwn(fr()) ? 'Your function' : 'Library or runtime function'}</div><h3 class="mono wrap">{fr().name}</h3><p class="sub mono wrap">{fr().file}{fr().line > 0 ? `:${fr().line}` : ''}</p>
    <Show when={m().all > 0} fallback={<p class="sub">No CPU sample has it on the stack.{steps() ? ` It started ${many(steps(), 'async step')}.` : ''}</p>}>
      <dl class="kv2"><dt>CPU</dt><dd class="num">{ms(m().all)}, {ms(m().self)} in itself</dd><dt>On a path</dt><dd class="num">{ms(m().own)}</dd><dt>Delayed</dt><dd class="num">{ms(m().other)} while another {noun(1)} waited</dd></dl>
      <p class="next">{m().own + m().other < m().all * 0.05 ? 'A faster version saves nobody any time.' : m().other > m().own ? 'It costs others more than it costs its own caller. Move it off the loop, or cut it into pieces.' : 'It is on the path of the request that runs it. A faster version shows directly.'}</p>
      <div class="acts"><button class="btn" onClick={() => go({ v: 'whatif', w: `fn${p.f}:50`, s: undefined })}>Try it 2 times faster</button><Show when={at('v') !== 'code'}><button class="btn" onClick={() => go({ v: 'code', s: `n:${p.f}`, z: undefined })}>See it in the flame graph</button></Show></div></Show>
    <Head t="Code" /><Lines f={p.f} />
    <Show when={why().length}><Head t="Findings" n={why().length} /><For each={why()}>{f => <button class="row fline" onClick={() => go({ v: 'findings', f: f.id, s: 'f', r: undefined })}><span class="num sub">{f.id}</span><span>{f.title}</span></button>}</For></Show>
    <Show when={m().up.length}><Head t="Called by" /><Some of={m().up} most={5}>{([f, us]) => <div class="line"><Place f={f} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
    <Show when={m().down.length}><Head t="Calls" /><Some of={m().down} most={5}>{([f, us]) => <div class="line"><Place f={f} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
  </>}</Show>;
}
/** With nothing chosen: the function that delayed others the most. */
function Start() {
  const best = createMemo(() => functions(weights()).filter(f => linesAt(data.rec.frames[f.f])).sort((x, y) => y.other - x.other || delayOf(y) - delayOf(x)).slice(0, 5));
  return <><div class="kick">Start here</div><h3>{best()[0]?.other ? `${frameText(data.rec, best()[0].f)} made other ${noun()} wait the longest.` : 'Choose a function.'}</h3>
    <For each={best()}>{f => <button class="row fline" onClick={() => go({ s: `n:${f.f}` })}><span class="mono">{frameText(data.rec, f.f)}</span><span class="num sub">{ms(f.other)}</span></button>}</For>
    <Show when={best()[0]}><Head t="Code" sub={<Place f={best()[0].f} />} /><Lines f={best()[0].f} /></Show></>;
}
