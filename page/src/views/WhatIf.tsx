import { createEffect, createMemo, createRoot, createSignal, For, Show } from 'solid-js';
import { a, count, data, elapsed, fnText, many, ms, noun, pct, quantile, replay, S, stuck, tidy, type Answer, type Change, type Finding } from '../data.ts';
import { P } from '../look.ts';
import { at, go } from '../state.ts';
import { Dot, Head, hideTip, Num, Some, tip } from '../ui.tsx';
import { CAUSE_OF } from './Findings.tsx';
import { functions, weigh } from '../flame.tsx';
import { Curves } from './Slow.tsx';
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
const slides = (f: Finding) => !!f.change?.[0] && 'speed' in f.change[0];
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
  const saved = (r: Answer, ids: Id[]) => ids.reduce((s, i) => s + (r.verdict[i] === 2 ? 0 : elapsed(i) - r.now[i]), 0);
  return { on, res, busy, alone, adds: (id: string) => { const l = on(); if (l.length < 2) return alone().get(id); const x = without().get(id), r = res(); return x === undefined || !r ? undefined : saved(r, S.scope().ids) - x; }, total: () => { const r = res(); return r ? saved(r, S.scope().ids) : 0; }, p95 };
}

export default function WhatIf() {
  const s = st(), on = (id: string) => s.on().find(f => f.id === id), set = (id: string, v?: number, how: 'push' | 'replace' = 'push') => go({ w: write(v === undefined ? s.on().filter(f => f.id !== id) : on(id) ? s.on().map(f => f.id === id ? { id, v } : f) : [...s.on(), { id, v }]) }, how);
  const [text, setText] = createSignal('');
  const others = createMemo(() => { const t = text().trim().toLowerCase(), all = [...functions(weigh()).sort((x, y) => y.all - x.all).map(f => ({ id: `fn${f.f}`, name: fnText(f.f), note: `function, ${ms(f.all)} of CPU`, v: 50 })), ...a.resources.flatMap((r, i) => r.site >= 0 ? [] : [{ id: `res${i}`, name: r.name, note: `${r.kind}, size ${r.capacity}`, v: r.capacity * 2 }]), ...names().map((n, i) => ({ id: `k${i}`, name: `All code of ${n}`, note: noun(1), v: 50 }))]; return all.filter(x => !on(x.id) && (!t || x.name.toLowerCase().includes(t))); });
  const extra = () => s.on().filter(f => f.id[0] !== 'F');
  const kinds = createMemo(() => S.kinds().filter(k => S.scope().kind === undefined || k.name === S.scope().kind));
  const after = (ids: Id[]) => { const r = s.res(); return ids.filter(i => data.rec.roots[i].t1 >= 0).map(i => r ? r.now[i] : elapsed(i)).sort((x, y) => x - y); };
  const verdicts = (ids: Id[]) => { const r = s.res(), n = [0, 0, 0]; if (r) for (const i of ids) n[r.verdict[i]]++; return n; };
  const live = () => { const r = s.res(); return r && !r.invalid ? r : undefined; }, gain = (ids: Id[]) => { const r = live(); return r ? ids.reduce((q, i) => q + (r.verdict[i] === 2 ? 0 : elapsed(i) - r.now[i]), 0) : 0; };
  /** The largest change of a total in any kind that a choice so far gave: the scale does not move back and forth. */
  const most = createMemo((m: number) => Math.max(m, ...kinds().map(k => Math.abs(gain(k.ids)))), 1), [curves, setCurves] = createSignal(false);
  const sumAlone = () => [...s.alone().values()].reduce((x, y) => x + y, 0), full = () => s.alone().size === s.on().length;
  const span = createMemo(() => { const v = kinds().flatMap(k => [k.p50, k.p95]).filter(x => x > 0); return [Math.log10(Math.max(100, Math.min(...v) * 0.35)), Math.log10(Math.max(1000, ...v) * 1.15)]; }), W = 210, X = (us: number) => 6 + (Math.log10(Math.max(us, 10 ** span()[0])) - span()[0]) / (span()[1] - span()[0]) * (W - 12);
  const marks = createMemo(() => { const out: number[] = []; for (let e = Math.ceil(span()[0]); e <= span()[1]; e++) out.push(10 ** e); return out.length > 4 ? out.filter((_, i) => (out.length - 1 - i) % 2 === 0) : out; });
  const FixRow = (p: { id: string; f?: Finding; v0: number }) => { const f = () => on(p.id); return <div class="fix" classList={{ on: !!f() }}><label><input type="checkbox" checked={!!f()} onChange={e => set(p.id, e.currentTarget.checked ? p.v0 : undefined)} /><span class="fixt"><span>{p.f ? <><span class="sub num">{p.f.id}</span> <Dot c={CAUSE_OF[p.f.kind]} /></> : ''}<span classList={{ mono: !p.f }}>{title(p.id)}</span></span></span></label>
    <div class="fixs"><Show when={!p.f || slides(p.f)} fallback={<span class="sub">{(c => c && 'parallel' in c ? 'Start the steps together' : c && 'capacity' in c && Number.isFinite(c.n) ? `Size ${c.n}, not ${a.resources[c.capacity].capacity}` : 'No limit on its size')(p.f!.change![0])}</span>}><Show when={p.id.startsWith('res')} fallback={<><input type="range" min="0" max="100" step="5" disabled={!f()} aria-label={`How much of it goes away: ${title(p.id)}`} value={f()?.v ?? p.v0} onInput={e => set(p.id, +e.currentTarget.value, 'replace')} /><span class="num">{pct((f()?.v ?? p.v0) / 100)} less</span></>}><input type="range" min="1" max={Math.max(16, a.resources[+p.id.slice(3)].capacity * 8)} disabled={!f()} aria-label={`Size of ${title(p.id)}`} value={f()?.v ?? p.v0} onInput={e => set(p.id, +e.currentTarget.value, 'replace')} /><span class="num">size {f()?.v ?? p.v0}</span></Show></Show>
      <span class="num r">{f() ? s.alone().has(p.id) ? ms(s.alone().get(p.id)!) : '…' : ''}</span><span class="num r strong">{f() ? s.adds(p.id) !== undefined ? ms(s.adds(p.id)!) : '…' : ''}</span></div></div>; };
  return <div class="whatif"><section class="wl"><div class="kh wh"><span>Fixes</span><span class="r" title="What it saves with no other fix">Alone</span><span class="r" title="What it saves on top of the other chosen fixes">Adds</span></div>
      <Some of={fixes()} most={7}>{f => <FixRow id={f.id} f={f} v0={first(f)} />}</Some><For each={extra()}>{f => <FixRow id={f.id} v0={f.v} />}</For>
      <Head t="Something else" sub="a function, a pool or a kind" /><input class="field" type="search" placeholder="Find by name" aria-label="Find a function, a pool or a kind" value={text()} onInput={e => setText(e.currentTarget.value)} />
      <div class="adds"><For each={others().slice(0, 7)}>{x => <button class="row add" onClick={() => set(x.id, x.v)}><span class="cut mono">{x.name}</span><span class="sub">{x.note}</span></button>}</For></div></section>
    <section class="wr"><p class="lead" classList={{ busy: s.busy() }}><Show when={s.on().length} fallback={<>Choose fixes on the left. The page replays all {many(data.rec.roots.length, noun(1))} with them.</>}><Show when={s.res()} fallback={stuck() ? 'This browser does not let the page start a worker, so there is no replay.' : 'Replaying…'}><Show when={!s.res()!.invalid} fallback={<span class="verdict invalid">This cannot be replayed: {s.res()!.invalid}</span>}>
        {s.on().length === 1 ? 'This fix saves' : `These ${s.on().length} fixes save`} <b class="num">{ms(s.total())}</b> of <span class="num">{ms(S.scope().ids.reduce((x, i) => x + elapsed(i), 0))}</span>. <Show when={s.on().length > 1 && full()}>Alone they save <span class="num">{ms(sumAlone())}</span> in all{Math.abs(sumAlone() - s.total()) < 0.02 * Math.abs(sumAlone()) ? ': they do not affect each other.' : s.total() > sumAlone() ? <>: together they save <b class="num">{ms(s.total() - sumAlone())}</b> more.</> : <>: they overlap by <b class="num">{ms(sumAlone() - s.total())}</b>.</>}</Show></Show></Show></Show></p>
      <div class="wt"><div class="kh"><span>Kind</span><span class="r">p50 now</span><span class="r">then</span><span class="r">p95 now</span><span class="r">then</span><svg width={W} height="14"><For each={marks()}>{v => <text x={X(v)} y="11" class="axis" text-anchor={X(v) > W - 30 ? 'end' : X(v) < 20 ? 'start' : 'middle'}>{ms(v)}</text>}</For></svg><span class="r">Total</span><span /></div>
        <Some of={kinds()} most={12} word="kinds">{(k) => { const v = createMemo(() => after(k.ids)), n = createMemo(() => verdicts(k.ids)), p5 = () => quantile(v(), 0.5), p9 = () => quantile(v(), 0.95), rep = () => { const l = k.ids.filter(i => data.rec.roots[i].t1 >= 0).sort((x, y) => elapsed(x) - elapsed(y)); return l[Math.min(l.length - 1, Math.ceil(l.length * 0.95) - 1)]; }, known = () => n()[1] > n()[0] ? 'bound' as const : undefined, why = () => { const r = s.res(); if (!r) return ''; const c = new Map<number, number>(); for (const i of k.ids) if (r.verdict[i]) c.set(r.why[i], (c.get(r.why[i]) ?? 0) + 1); return [...c].sort((x, y) => y[1] - x[1]).map(([w, q]) => `${q}: ${r.whys[w]}`)[0] ?? ''; };
          const Joined = (q: { now: number; then: number; y: number; r: number }) => <><Show when={Math.abs(X(q.now) - X(q.then)) > 1}><line x1={X(q.now)} x2={X(q.then)} y1={q.y} y2={q.y} stroke={q.then > q.now ? P().bad : P().busy} stroke-width="3" /></Show><circle cx={X(q.now)} cy={q.y} r={q.r} fill={P().panel} stroke={P().subtle} stroke-width="1.75" /><circle cx={X(q.then)} cy={q.y} r={q.r} fill={q.then > q.now * 1.005 ? P().bad : P().ink} stroke={known() && q.then < q.now ? P().panel : 'none'} stroke-dasharray="2 1.5" /></>;
          return <button class="row wk" classList={{ on: at('c') === k.name }} aria-pressed={at('c') === k.name} onClick={() => go({ c: at('c') === k.name ? undefined : k.name }, 'replace')} onPointerMove={e => live() && tip(e, () => <><b class="wrap">{k.name}</b><div class="kv"><span>p50</span><span>{ms(k.p50)} → {ms(p5())}</span><span>p95</span><span>{ms(k.p95)} → {ms(p9())}</span></div><div>{count(n()[0])} replayed, {count(n()[1])} a bound, {count(n()[2])} not possible.</div><Show when={live()!.limits[rep()]}>{l => <div>Then the p95 one waits for {l().text.replace(` (${k.name})`, '')}.</div>}</Show><Show when={why()}><div class="sub">{why()}</div></Show></>, 300)} onPointerLeave={hideTip}><span class="name">{k.name}</span><span class="num r sub">{ms(k.p50)}</span><Num class="r" us={p5()} known={known()} why={why()} /><span class="num r sub">{ms(k.p95)}</span><Num class="r strong" us={p9()} known={known()} why={why()} />
            <svg width={W} height="28"><For each={marks()}>{v => <line x1={X(v)} x2={X(v)} y1="0" y2="28" stroke={P().grid} />}</For><Show when={k.ids.length - k.open > 1} fallback={<Joined now={k.p95} then={p9()} y={14} r={4.5} />}><Joined now={k.p50} then={p5()} y={8} r={3} /><Joined now={k.p95} then={p9()} y={20} r={4.5} /></Show></svg>
            <span class="num r" classList={{ worse: gain(k.ids) < -50 }}>{live() ? Math.abs(gain(k.ids)) < 50 ? '0 ms' : `${gain(k.ids) > 0 ? '−' : '+'}${ms(Math.abs(gain(k.ids)))}` : ''}</span><span class="gainbar"><Show when={live()}><i class={gain(k.ids) < 0 ? 'up' : ''} classList={{ guess: !!known() }} style={{ width: `${Math.abs(gain(k.ids)) / most() * 100}%` }} /></Show></span></button>; }}</Some></div>
      <Show when={!kinds().length}><p class="empty">No {noun(1)} ran in this selection.</p></Show>
      <div class="reqkey wkey"><span><svg width="34" height="10"><circle cx="5" cy="5" r="3.5" fill={P().panel} stroke={P().subtle} stroke-width="1.75" /><line x1="9" x2="26" y1="5" y2="5" stroke={P().busy} stroke-width="3" /><circle cx="29" cy="5" r="4" fill={P().ink} /></svg>Now, then: the small dots are p50, the large are p95</span><span><i class="gainbar key"><i class="guess" /></i>A bound: the true change can differ</span></div>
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
  const Side = (q: { t: string; l: (readonly [Id, number])[]; sign: string; none: string }) => <section><Head t={q.t} n={q.l.length} sub={q.l.length ? `${q.sign}${ms(sum(q.l))} in all` : ''} /><Show when={q.l.length} fallback={<p class="sub">{q.none}</p>}><Some of={q.l} most={6}>{([i, us]) => { const now = elapsed(i), max = () => Math.max(...q.l.slice(0, 40).map(g => Math.max(elapsed(g[0]), elapsed(g[0]) - g[1]))); return <button class="row mover" onClick={() => go({ v: 'request', r: i, s: undefined, z: undefined, f: undefined })}><span class="cut">{data.rec.roots[i].name} <span class="sub num">#{i}</span></span><span class="mbar"><i style={{ width: `${Math.max(now, now - us) / max() * 100}%`, background: us > 0 ? P().wait : P().bad }} /><i style={{ width: `${Math.min(now, now - us) / max() * 100}%`, background: P().busy }} /></span><span class="num r sub">{ms(now)}</span><span class="num r strong">{q.sign}{ms(Math.abs(us))}</span></button>; }}</Some></Show></section>;
  return <div class="movers"><Side t={p.kind ? `${p.kind}: faster` : 'Get faster'} l={up()} sign="−" none="None of them." /><Side t={p.kind ? `${p.kind}: slower` : 'Get slower'} l={down()} sign="+" none="None. No queue moved to another one." /></div>;
}
/** The inspector: how far to trust the replay. */
export function WhatIfInfo() {
  const s = st(), gains = createMemo(() => gainsOf(S.scope().ids)), n = createMemo(() => { const r = s.res(), n = [0, 0, 0]; if (r) for (const i of S.scope().ids) n[r.verdict[i]]++; return n; });
  const why = (v: number) => { const r = s.res(), m = new Map<string, number>(); if (r) for (const i of S.scope().ids) if (r.verdict[i] === v) m.set(r.whys[r.why[i]], (m.get(r.whys[r.why[i]]) ?? 0) + 1); return [...m].filter(x => x[0]).sort((x, y) => y[1] - x[1]).slice(0, 4); };
  return <Show when={s.on().length && s.res() && !s.res()!.invalid} fallback={<><div class="kick">Start here</div><h3>What would a fix save?</h3><p class="sub">The replay runs the whole recording again with the change. A thread still runs one thing at a time, and a pool still has its size, so a saving can move a queue instead of ending it.</p><For each={fixes().slice(0, 3)}>{f => <button class="row fline" onClick={() => go({ w: `${f.id}:${first(f)}` })}><span class="num sub">{f.id}</span><Dot c={CAUSE_OF[f.kind]} /><span>{tidy(f.title)}</span></button>}</For></>}>
    <div class="kick">With {s.on().length === 1 ? 'one fix' : `${s.on().length} fixes`}</div><h3>{many(gains().filter(g => g[1] > 50).length, noun(1))} get faster, {count(gains().filter(g => g[1] < -50).length)} slower.</h3>
    <Head t="How far to trust it" /><div class="sure"><For each={n()}>{(q, i) => <i class={['replay', 'bound', 'invalid'][i()]} style={{ 'flex-grow': q }} hidden={!q} />}</For></div>
    <dl class="kv2"><dt>{count(n()[0])}</dt><dd>replayed</dd><dt>{count(n()[1])}</dt><dd>a bound: the true time can differ</dd><dt>{count(n()[2])}</dt><dd>no replay, counted at the old time</dd></dl>
    <Show when={why(1).length}><Head t="Why a bound" /><For each={why(1)}>{([w, n]) => <p class="sub">{count(n)}: {w}</p>}</For></Show>
    <Show when={why(2).length}><Head t="Why no replay" /><For each={why(2)}>{([w, n]) => <p class="sub">{count(n)}: {w}</p>}</For></Show></Show>;
}
