import { createEffect, createMemo, createRoot, createSignal, For, Show } from 'solid-js';
import { a, count, data, elapsed, fnText, many, ms, noun, pct, quantile, replay, S, stuck, tidy, type Answer, type Change, type Finding } from '../data.ts';
import { P } from '../look.ts';
import { at, go } from '../state.ts';
import { Dot, Head, hideTip, Num, openRoot, Some, tip } from '../ui.tsx';
import { CAUSE_OF } from './Findings.tsx';
import { functions, weigh } from '../flame.tsx';
import { Curves } from './Slow.tsx';
import { Axis, Dots, DotsKey, logScale } from '../dots.tsx';
import type { Id } from '../../../src/recording.ts';

/** Findings whose change the engine can replay. */
export const fixes = () => S.rows().map(r => r.f).filter(f => f.change);
const names = () => [...new Set(data.rec.roots.map(r => r.name))].sort();
/** One chosen fix. `v`: for a finding, a function or a kind, the share of the time that goes away; for a resource, its new size. */
type Fix = { id: string; v: number };
const parse = (s?: string): Fix[] => (s ?? '').split(',').flatMap(p => { const m = /^(F\d+|fn\d+|res\d+|k\d+):(\d+)$/.exec(p); return m ? [{ id: m[1], v: +m[2] }] : []; });
const write = (l: Fix[]) => l.map(f => `${f.id}:${f.v}`).join(',') || undefined;
const speed = (v: number) => v >= 100 ? Infinity : 1 / (1 - v / 100);
const findingOf = (id: string) => data.findings.find(f => f.id === id);
/** A finding starts at the change that its own text gives, such as 10% off. The others remove the whole wait. */
export const first = (f: Finding) => { const c = f.change?.[0]; return c && 'speed' in c && Number.isFinite(c.k) ? Math.round(100 - 100 / c.k) : 100; };
/** Code that blocked the loop moves off it. It does not get faster, so there is nothing to slide. */
const leaves = (f: Finding) => f.kind === 'loop-blocked' || !!f.change?.[0] && 'away' in f.change[0];
const slides = (f: Finding) => !leaves(f) && !!f.change?.[0] && 'speed' in f.change[0];
function changes(f: Fix): Change[] {
  if (f.id[0] === 'F') { const x = findingOf(f.id); return (x?.change ?? []).map(c => 'speed' in c ? { ...c, k: speed(f.v) } : c); }
  if (f.id.startsWith('fn')) return [{ speed: { fn: +f.id.slice(2) }, k: speed(f.v) }];
  if (f.id.startsWith('res')) return [{ capacity: +f.id.slice(3), n: f.v }];
  const name = names()[+f.id.slice(1)]; return data.rec.roots.flatMap((r, i) => r.name === name ? [{ speed: { root: i }, k: speed(f.v) }] : []);
}
const title = (id: string) => id[0] === 'F' ? tidy(findingOf(id)?.title ?? id) : id.startsWith('fn') ? fnText(+id.slice(2)) || id : id.startsWith('res') ? a.resources[+id.slice(3)]?.name ?? id : `All code of ${names()[+id.slice(1)]}`;

const st = (() => { let m: ReturnType<typeof make> | undefined; return () => m ??= createRoot(make); })();
function make() {
  const on = createMemo(() => parse(at('w')).filter(f => changes(f).length), [], { equals: (x, y) => write(x) === write(y) });
  const [res, setRes] = createSignal<Answer>(), [busy, setBusy] = createSignal(false), [alone, setAlone] = createSignal(new Map<string, number>()), [without, setWithout] = createSignal(new Map<string, number>());
  const p95 = () => S.kinds().map(k => { const l = k.ids.filter(i => data.rec.roots[i].t1 >= 0).sort((x, y) => elapsed(x) - elapsed(y)); return l[Math.min(l.length - 1, Math.ceil(l.length * 0.95) - 1)]; }).filter(i => i !== undefined).slice(0, 8);
  createEffect(() => {
    const list = on(), ids = S.scope().ids; if (!list.length) { setRes(undefined); setAlone(new Map()); setWithout(new Map()); setBusy(false); return; }
    setBusy(true); const key = write(list);
    replay(list.flatMap(changes), { rank: 5, only: 'mix' }).then(r => { if (write(on()) !== key) return; setRes(r); setBusy(false); });
    replay(list.flatMap(changes), { limits: p95(), rank: 3, only: 'limits' }).then(r => { if (write(on()) === key) setRes(r); });
    const got = new Map<string, number>(); for (const f of list) replay(changes(f), { rank: 4, only: `alone${f.id}` }).then(r => { if (write(on()) !== key) return; got.set(f.id, saved(r, ids)); setAlone(new Map(got)); });
    // What a fix adds is what goes missing when only it is left out.
    const less = new Map<string, number>(); if (list.length > 1) for (const f of list) replay(list.filter(x => x !== f).flatMap(changes), { rank: 4, only: `less${f.id}` }).then(r => { if (write(on()) !== key) return; less.set(f.id, saved(r, ids)); setWithout(new Map(less)); }); else setWithout(new Map());
  });
  /** NaN: the replay says nothing about any of them. */
  const saved = (r: Answer, ids: Id[]) => r.invalid || ids.length && ids.every(i => r.verdict[i] === 2) ? NaN : ids.reduce((s, i) => s + (r.verdict[i] === 2 ? 0 : elapsed(i) - r.now[i]), 0);
  return { on, res, busy, alone, adds: (id: string) => { const l = on(); if (l.length < 2) return alone().get(id); const x = without().get(id), r = res(); return x === undefined || !r ? undefined : saved(r, S.scope().ids) - x; }, total: () => { const r = res(); return r ? saved(r, S.scope().ids) : 0; }, p95 };
}

/** Time saved. A fix can also cost time: then it is red, with a word. */
const Gain = (p: { us?: number; on: boolean; strong?: boolean }) => <span class="num r" classList={{ strong: p.strong, worse: (p.us ?? 0) < 0 }}>{!p.on ? '' : p.us === undefined ? '…' : Number.isNaN(p.us) ? <span class="sub" title="The replay gives no prediction">none</span> : p.us < 0 ? `costs ${ms(-p.us)}` : ms(p.us)}</span>;
export default function WhatIf() {
  const s = st(), on = (id: string) => s.on().find(f => f.id === id), set = (id: string, v?: number, how: 'push' | 'replace' = 'push') => go({ w: write(v === undefined ? s.on().filter(f => f.id !== id) : on(id) ? s.on().map(f => f.id === id ? { id, v } : f) : [...s.on(), { id, v }]) }, how);
  const [text, setText] = createSignal('');
  const others = createMemo(() => { const t = text().trim().toLowerCase(), all = [...functions(weigh()).sort((x, y) => y.all - x.all).map(f => ({ id: `fn${f.f}`, name: fnText(f.f), note: `function, ${ms(f.all)} of CPU`, v: 50 })), ...a.resources.flatMap((r, i) => r.site >= 0 ? [] : [{ id: `res${i}`, name: r.name, note: `${r.kind}, size ${r.capacity}`, v: r.capacity * 2 }]), ...names().map((n, i) => ({ id: `k${i}`, name: `All code of ${n}`, note: noun(1), v: 50 }))]; return all.filter(x => !on(x.id) && (!t || x.name.toLowerCase().includes(t))); });
  const extra = () => s.on().filter(f => f.id[0] !== 'F');
  const kinds = createMemo(() => S.kinds().filter(k => S.scope().kind === undefined || k.name === S.scope().kind));
  const after = (ids: Id[]) => { const r = s.res(); return ids.filter(i => data.rec.roots[i].t1 >= 0).map(i => r ? r.now[i] : elapsed(i)).sort((x, y) => x - y); };
  const lostN = () => verdicts(S.scope().ids.filter(i => data.rec.roots[i].t1 >= 0))[2];
  const verdicts = (ids: Id[]) => { const r = s.res(), n = [0, 0, 0]; if (r) for (const i of ids) n[r.verdict[i]]++; return n; };
  const live = () => { const r = s.res(); return r && !r.invalid ? r : undefined; }, gain = (ids: Id[]) => { const r = live(); return r ? ids.reduce((q, i) => q + (r.verdict[i] === 2 ? 0 : elapsed(i) - r.now[i]), 0) : 0; };
  /** The largest change of a total in any kind that a choice so far gave: the scale does not move back and forth. */
  const most = createMemo((m: number) => Math.max(m, ...kinds().map(k => Math.abs(gain(k.ids)))), 1), [curves, setCurves] = createSignal(false);
  const sumAlone = () => [...s.alone().values()].reduce((x, y) => x + y, 0), full = () => s.alone().size === s.on().length;
  const scale = logScale(() => kinds().flatMap(k => [k.p50, k.p95]), 210, 0.35);
  const FixRow = (p: { id: string; f?: Finding; v0: number }) => { const f = () => on(p.id); return <div class="fix" classList={{ on: !!f() }}><label><input type="checkbox" checked={!!f()} onChange={e => set(p.id, e.currentTarget.checked ? p.v0 : undefined)} /><span class="fixt"><span>{p.f ? <><span class="sub num">{p.f.id}</span> <Dot c={CAUSE_OF[p.f.kind]} /></> : ''}<span classList={{ mono: !p.f }}>{title(p.id)}</span></span></span></label>
    <div class="fixs"><Show when={!p.f || slides(p.f)} fallback={<span class="sub">{(c => leaves(p.f!) ? 'Move off the loop' : c && 'parallel' in c ? 'Start the steps together' : c && 'capacity' in c && c.n < 1e6 ? `Size ${c.n}, not ${a.resources[c.capacity].capacity}` : 'No limit on its size')(p.f!.change![0])}</span>}><Show when={p.id.startsWith('res')} fallback={<><input type="range" min="0" max="100" step="5" disabled={!f()} aria-label={`How much of it goes away: ${title(p.id)}`} value={f()?.v ?? p.v0} onInput={e => set(p.id, +e.currentTarget.value, 'replace')} /><span class="num">{pct((f()?.v ?? p.v0) / 100)} less</span></>}><input type="range" min="1" max={Math.max(16, a.resources[+p.id.slice(3)].capacity * 8)} disabled={!f()} aria-label={`Size of ${title(p.id)}`} value={f()?.v ?? p.v0} onInput={e => set(p.id, +e.currentTarget.value, 'replace')} /><span class="num">size {f()?.v ?? p.v0}</span></Show></Show>
      <Gain us={s.alone().get(p.id)} on={!!f()} /><Gain us={s.adds(p.id)} on={!!f()} strong /></div></div>; };
  return <div class="whatif"><section class="wl"><div class="kh wh"><span>Fixes</span><span class="r" title="What it saves with no other fix">Alone</span><span class="r" title="What it saves on top of the other chosen fixes">Adds</span></div>
      <Some of={fixes()} most={7}>{f => <FixRow id={f.id} f={f} v0={first(f)} />}</Some><For each={extra()}>{f => <FixRow id={f.id} v0={f.v} />}</For>
      <Head t="Something else" sub="a function, a pool or a kind" /><input class="field" type="search" placeholder="Find by name" aria-label="Find a function, a pool or a kind" value={text()} onInput={e => setText(e.currentTarget.value)} />
      <div class="adds"><For each={others().slice(0, 7)}>{x => <button class="row add" onClick={() => set(x.id, x.v)}><span class="cut mono">{x.name}</span><span class="sub">{x.note}</span></button>}</For></div></section>
    <section class="wr"><p class="lead" classList={{ busy: s.busy() }}><Show when={s.on().length} fallback={<>Choose fixes on the left. The page replays all {many(data.rec.roots.length, noun(1))} with them.</>}><Show when={s.res()} fallback={stuck() ? 'This browser does not let the page start a worker, so there is no replay.' : 'Replaying…'}><Show when={!s.res()!.invalid} fallback={<span class="verdict invalid">This cannot be replayed: {s.res()!.invalid}</span>}>
        {s.on().length === 1 ? 'This fix saves' : `These ${s.on().length} fixes save`} <b class="num">{Number.isNaN(s.total()) ? 'no known time' : ms(s.total())}</b> of <span class="num">{ms(S.scope().ids.reduce((x, i) => x + elapsed(i), 0))}</span>.{lostN() ? ` No prediction for ${many(lostN(), noun(1))}.` : ''} <Show when={s.on().length > 1 && full() && !Number.isNaN(s.total() + sumAlone())}>Alone they save <span class="num">{ms(sumAlone())}</span> in all{Math.abs(sumAlone() - s.total()) < 0.02 * Math.abs(sumAlone()) ? ': they do not affect each other.' : s.total() > sumAlone() ? <>: together they save <b class="num">{ms(s.total() - sumAlone())}</b> more.</> : <>: they overlap by <b class="num">{ms(sumAlone() - s.total())}</b>.</>}</Show></Show></Show></Show></p>
      <div class="wt"><div class="kh"><span>Kind</span><span class="r">p50 now</span><span class="r">then</span><span class="r">p95 now</span><span class="r">then</span><Axis s={scale} /><span class="r">Total</span><span /></div>
        <Some of={kinds()} most={12} word="kinds">{(k) => { const v = createMemo(() => after(k.ids)), n = createMemo(() => verdicts(k.ids)), p5 = () => quantile(v(), 0.5), p9 = () => quantile(v(), 0.95), rep = () => { const l = k.ids.filter(i => data.rec.roots[i].t1 >= 0).sort((x, y) => elapsed(x) - elapsed(y)); return l[Math.min(l.length - 1, Math.ceil(l.length * 0.95) - 1)]; }, none = () => n()[2] > 0 && n()[2] >= k.ids.length - k.open, known = () => n()[1] + n()[2] > n()[0] ? 'bound' as const : undefined, why = () => { const r = s.res(); if (!r) return ''; const c = new Map<number, number>(); for (const i of k.ids) if (r.verdict[i]) c.set(r.why[i], (c.get(r.why[i]) ?? 0) + 1); return [...c].sort((x, y) => y[1] - x[1]).map(([w, q]) => `${q}: ${r.whys[w]}`)[0] ?? ''; };
          return <button class="row wk" classList={{ on: at('c') === k.name }} aria-pressed={at('c') === k.name} onClick={() => go({ c: at('c') === k.name ? undefined : k.name }, 'replace')} onDblClick={() => openRoot(rep())} onPointerMove={e => live() && tip(e, () => <><b class="wrap">{k.name}</b><div class="kv"><span>p50</span><span>{ms(k.p50)} → {ms(p5())}</span><span>p95</span><span>{ms(k.p95)} → {ms(p9())}</span></div><div>{count(n()[0])} replayed, {count(n()[1])} a bound, {count(n()[2])} with no prediction.</div><Show when={live()!.limits[rep()]}>{l => <div>Then the p95 one waits for {l().text.replace(` (${k.name})`, '')}.</div>}</Show><Show when={why()}><div class="sub">{why()}</div></Show></>, 300)} onPointerLeave={hideTip}><span class="name">{k.name}</span><span class="num r sub">{ms(k.p50)}</span><Show when={live() && !none()} fallback={<span class="sub nopred">{live() ? 'no prediction' : ''}</span>}><Num class="r" us={p5()} known={known()} why={why()} /></Show><span class="num r sub">{ms(k.p95)}</span><Show when={live() && !none()} fallback={<span />}><Num class="r strong" us={p9()} known={known()} why={why()} /></Show>
            <Dots s={scale} p50={k.ids.length - k.open > 1 ? [k.p50, p5()] : undefined} p95={[k.p95, p9()]} />
            <span class="num r" classList={{ worse: gain(k.ids) < -50 }}>{live() && !none() ? Math.abs(gain(k.ids)) < 50 ? '0 ms' : `${gain(k.ids) > 0 ? '−' : '+'}${ms(Math.abs(gain(k.ids)))}` : ''}</span><span class="gainbar"><Show when={live()}><i class={gain(k.ids) < 0 ? 'up' : ''} classList={{ guess: !!known() }} style={{ width: `${Math.abs(gain(k.ids)) / most() * 100}%` }} /></Show></span></button>; }}</Some></div>
      <Show when={!kinds().length}><p class="empty">No {noun(1)} ran in this selection.</p></Show>
      <div class="reqkey wkey"><DotsKey from="Now" to="then" /><span><i class="gainbar key"><i class="guess" /></i>A bound: the true change can differ</span></div>
      <Show when={live()}><Movers ids={kinds().filter(k => !at('c') || k.name === at('c')).flatMap(k => k.ids)} kind={kinds().some(k => k.name === at('c')) ? at('c') : undefined} /></Show>
      <div class="curvetop"><button class="btn" aria-expanded={curves()} onClick={() => setCurves(!curves())}>{curves() ? 'Hide the curves' : 'Show every percentile'}</button></div>
      <Show when={curves()}><div class="multi"><Some of={kinds().filter(k => k.ids.length - k.open > 1)} most={6} word="kinds">{k => <div class="mini"><span class="cut">{k.name}</span>
        <Curves w={376} h={150} lines={[{ v: k.ids.filter(i => data.rec.roots[i].t1 >= 0).map(elapsed).sort((x, y) => x - y), color: P().faint, name: 'Now' }, ...(live() ? [{ v: after(k.ids), color: P().ink, name: 'Then' }] : [])]} /></div>}</Some></div></Show>
    </section></div>;
}
const gainsOf = (ids: Id[]) => { const r = st().res(); return r && !r.invalid ? ids.filter(i => r.verdict[i] !== 2 && data.rec.roots[i].t1 >= 0).map(i => [i, elapsed(i) - r.now[i]] as const).sort((x, y) => y[1] - x[1]) : []; };
/** What gets faster beside what gets slower: a saving can move a queue to another request. */
function Movers(p: { ids: Id[]; kind?: string }) {
  const all = createMemo(() => gainsOf(p.ids)), up = () => all().filter(g => g[1] > 50), down = createMemo(() => all().filter(g => g[1] < -50).reverse()), sum = (l: (readonly [Id, number])[]) => l.reduce((s, g) => s + Math.abs(g[1]), 0);
  const Side = (q: { t: string; l: (readonly [Id, number])[]; sign: string; none: string }) => <section><Head t={q.t} n={q.l.length} sub={q.l.length ? `${q.sign}${ms(sum(q.l))} in all` : ''} /><Show when={q.l.length} fallback={<p class="sub">{q.none}</p>}><Some of={q.l} most={6}>{([i, us]) => { const now = elapsed(i), max = () => Math.max(...q.l.slice(0, 40).map(g => Math.max(elapsed(g[0]), elapsed(g[0]) - g[1]))); return <button class="row mover" onClick={() => go({ v: 'request', r: i, s: undefined, z: undefined, f: undefined })}><span class="nid"><span class="cut">{data.rec.roots[i].name}</span><span class="sub num">#{i}</span></span><span class="mbar"><i style={{ width: `${Math.max(now, now - us) / max() * 100}%`, background: us > 0 ? P().wait : P().bad }} /><i style={{ width: `${Math.min(now, now - us) / max() * 100}%`, background: P().busy }} /></span><span class="num r sub">{ms(now)}</span><span class="num r strong">{q.sign}{ms(Math.abs(us))}</span></button>; }}</Some></Show></section>;
  return <div class="movers"><Side t={p.kind ? `${p.kind}: faster` : 'Get faster'} l={up()} sign="−" none="None of them." /><Side t={p.kind ? `${p.kind}: slower` : 'Get slower'} l={down()} sign="+" none="None. No queue moved to another one." /></div>;
}
/** The inspector: how far to trust the replay. */
export function WhatIfInfo() {
  const s = st(), gains = createMemo(() => gainsOf(S.scope().ids)), n = createMemo(() => { const r = s.res(), n = [0, 0, 0]; if (r) for (const i of S.scope().ids) n[r.verdict[i]]++; return n; });
  const why = (v: number) => { const r = s.res(), m = new Map<string, number>(); if (r) for (const i of S.scope().ids) if (r.verdict[i] === v) m.set(r.whys[r.why[i]], (m.get(r.whys[r.why[i]]) ?? 0) + 1); return [...m].filter(x => x[0]).sort((x, y) => y[1] - x[1]).slice(0, 4); };
  return <Show when={s.on().length && s.res() && !s.res()!.invalid} fallback={<><div class="kick">Start here</div><h3>What would a fix save?</h3><p class="sub">The replay runs the whole recording again with the change. A thread still runs one thing at a time, and a pool still has its size, so a saving can move a queue instead of ending it.</p><For each={fixes().slice(0, 3)}>{f => <button class="row fline" onClick={() => go({ w: `${f.id}:${first(f)}` })}><span class="num sub">{f.id}</span><Dot c={CAUSE_OF[f.kind]} /><span>{tidy(f.title)}</span></button>}</For></>}>
    <div class="kick">With {s.on().length === 1 ? 'one fix' : `${s.on().length} fixes`}</div><h3>{many(gains().filter(g => g[1] > 50).length, noun(1))} get faster, {count(gains().filter(g => g[1] < -50).length)} slower.</h3>
    <Head t="How far to trust it" /><div class="sure"><For each={n()}>{(q, i) => <i class={['replay', 'bound', 'invalid'][i()]} style={{ 'flex-grow': q }} hidden={!q} />}</For></div>
    <dl class="kv2"><dt>{count(n()[0])}</dt><dd>replayed</dd><dt>{count(n()[1])}</dt><dd>a bound: the true time can differ</dd><dt>{count(n()[2])}</dt><dd>no prediction: kept at the recorded time</dd></dl>
    <Show when={why(1).length}><Head t="Why a bound" /><For each={why(1)}>{([w, n]) => <p class="sub">{count(n)}: {w}</p>}</For></Show>
    <Show when={why(2).length}><Head t="Why no prediction" /><For each={why(2)}>{([w, n]) => <p class="sub">{count(n)}: {w}</p>}</For></Show></Show>;
}
