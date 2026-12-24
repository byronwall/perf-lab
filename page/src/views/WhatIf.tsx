import { createEffect, createMemo, createRoot, createSignal, For, Show } from 'solid-js';
import { a, count, data, elapsed, many, ms, noun, pct, quantile, replay, S, stuck, type Answer, type Change, type Finding } from '../data.ts';
import { P } from '../look.ts';
import { at, go } from '../state.ts';
import { Dot, Head, hideTip, Num, RootRow, Some, tip } from '../ui.tsx';
import { CAUSE_OF } from './Findings.tsx';
import { functions, weigh } from '../flame.tsx';
import { Curves } from './Slow.tsx';
import { frameText } from '../../../src/engine/index.ts';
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
/** Findings that say "2 times faster" start at a half; the others remove the whole wait. */
export const first = (f: Finding) => { const c = f.change?.[0]; return c && 'speed' in c && Number.isFinite(c.k) ? 50 : 100; };
const slides = (f: Finding) => !!f.change?.[0] && 'speed' in f.change[0];
function changes(f: Fix): Change[] {
  if (f.id[0] === 'F') { const x = findingOf(f.id); return (x?.change ?? []).map(c => 'speed' in c ? { ...c, k: speed(f.v) } : c); }
  if (f.id.startsWith('fn')) return [{ speed: { fn: +f.id.slice(2) }, k: speed(f.v) }];
  if (f.id.startsWith('res')) return [{ capacity: +f.id.slice(3), n: f.v }];
  const name = names()[+f.id.slice(1)]; return data.rec.roots.flatMap((r, i) => r.name === name ? [{ speed: { root: i }, k: speed(f.v) }] : []);
}
const title = (id: string) => id[0] === 'F' ? findingOf(id)?.title ?? id : id.startsWith('fn') ? data.rec.frames[+id.slice(2)] ? frameText(data.rec, +id.slice(2)) : id : id.startsWith('res') ? a.resources[+id.slice(3)]?.name ?? id : `All code of ${names()[+id.slice(1)]}`;

const st = (() => { let m: ReturnType<typeof make> | undefined; return () => m ??= createRoot(make); })();
function make() {
  const on = createMemo(() => parse(at('w')).filter(f => changes(f).length), [], { equals: (x, y) => write(x) === write(y) });
  const [res, setRes] = createSignal<Answer>(), [busy, setBusy] = createSignal(false), [alone, setAlone] = createSignal(new Map<string, number>());
  const p95 = () => S.kinds().map(k => { const l = k.ids.filter(i => data.rec.roots[i].t1 >= 0).sort((x, y) => elapsed(x) - elapsed(y)); return l[Math.min(l.length - 1, Math.ceil(l.length * 0.95) - 1)]; }).filter(i => i !== undefined).slice(0, 8);
  createEffect(() => {
    const list = on(), ids = S.scope().ids; if (!list.length) { setRes(undefined); setAlone(new Map()); setBusy(false); return; }
    setBusy(true); const key = write(list);
    replay(list.flatMap(changes), { rank: 5, only: 'mix' }).then(r => { if (write(on()) !== key) return; setRes(r); setBusy(false); });
    replay(list.flatMap(changes), { limits: p95(), rank: 3, only: 'limits' }).then(r => { if (write(on()) === key) setRes(r); });
    const got = new Map<string, number>(); for (const f of list) replay(changes(f), { rank: 4, only: `alone${f.id}` }).then(r => { if (write(on()) !== key) return; got.set(f.id, saved(r, ids)); setAlone(new Map(got)); });
  });
  const saved = (r: Answer, ids: Id[]) => ids.reduce((s, i) => s + (r.verdict[i] === 2 ? 0 : elapsed(i) - r.now[i]), 0);
  return { on, res, busy, alone, total: () => { const r = res(); return r ? saved(r, S.scope().ids) : 0; }, p95 };
}

export default function WhatIf() {
  const s = st(), on = (id: string) => s.on().find(f => f.id === id), set = (id: string, v?: number, how: 'push' | 'replace' = 'push') => go({ w: write(v === undefined ? s.on().filter(f => f.id !== id) : on(id) ? s.on().map(f => f.id === id ? { id, v } : f) : [...s.on(), { id, v }]) }, how);
  const [text, setText] = createSignal('');
  const others = createMemo(() => { const t = text().trim().toLowerCase(), all = [...functions(weigh()).sort((x, y) => y.all - x.all).map(f => ({ id: `fn${f.f}`, name: frameText(data.rec, f.f), note: `function, ${ms(f.all)} of CPU`, v: 50 })), ...a.resources.flatMap((r, i) => r.site >= 0 ? [] : [{ id: `res${i}`, name: r.name, note: `${r.kind}, size ${r.capacity}`, v: r.capacity * 2 }]), ...names().map((n, i) => ({ id: `k${i}`, name: `All code of ${n}`, note: noun(1), v: 50 }))]; return all.filter(x => !on(x.id) && (!t || x.name.toLowerCase().includes(t))); });
  const extra = () => s.on().filter(f => f.id[0] !== 'F');
  const kinds = createMemo(() => S.kinds().filter(k => S.scope().kind === undefined || k.name === S.scope().kind));
  const after = (ids: Id[]) => { const r = s.res(); return ids.filter(i => data.rec.roots[i].t1 >= 0).map(i => r ? r.now[i] : elapsed(i)).sort((x, y) => x - y); };
  const verdicts = (ids: Id[]) => { const r = s.res(), n = [0, 0, 0]; if (r) for (const i of ids) n[r.verdict[i]]++; return n; };
  const gain = (ids: Id[]) => { const r = s.res(); return r ? ids.reduce((q, i) => q + elapsed(i) - r.now[i], 0) : ids.length; };
  const pick = createMemo(() => { const c = at('c'), l = kinds(); return l.find(k => k.name === c) ?? [...l].sort((x, y) => gain(y.ids) - gain(x.ids))[0]; });
  const sumAlone = () => [...s.alone().values()].reduce((x, y) => x + y, 0), full = () => s.alone().size === s.on().length;
  const scale = createMemo(() => Math.max(1, ...kinds().map(k => k.p95)));
  const FixRow = (p: { id: string; f?: Finding; v0: number }) => { const f = () => on(p.id); return <div class="fix" classList={{ on: !!f() }}><label><input type="checkbox" checked={!!f()} onChange={e => set(p.id, e.currentTarget.checked ? p.v0 : undefined)} /><span class="fixt"><span>{p.f ? <><span class="sub num">{p.f.id}</span> <Dot c={CAUSE_OF[p.f.kind]} /></> : ''}<span classList={{ mono: !p.f }}>{title(p.id)}</span></span></span></label>
    <div class="fixs"><Show when={!p.f || slides(p.f)} fallback={<span class="sub">{p.f!.change![0] && 'parallel' in p.f!.change![0] ? 'Start the steps together' : 'No limit on its size'}</span>}><Show when={p.id.startsWith('res')} fallback={<><input type="range" min="0" max="100" step="5" disabled={!f()} aria-label={`How much of it goes away: ${title(p.id)}`} value={f()?.v ?? p.v0} onInput={e => set(p.id, +e.currentTarget.value, 'replace')} /><span class="num">{pct((f()?.v ?? p.v0) / 100)} less</span></>}><input type="range" min="1" max={Math.max(16, a.resources[+p.id.slice(3)].capacity * 8)} disabled={!f()} aria-label={`Size of ${title(p.id)}`} value={f()?.v ?? p.v0} onInput={e => set(p.id, +e.currentTarget.value, 'replace')} /><span class="num">size {f()?.v ?? p.v0}</span></Show></Show>
      <span class="num r">{f() ? s.alone().has(p.id) ? ms(s.alone().get(p.id)!) : '…' : ''}</span></div></div>; };
  return <div class="whatif"><section class="wl"><div class="kh wh"><span>Fixes</span><span class="r">Alone saves</span></div>
      <Some of={fixes()} most={7}>{f => <FixRow id={f.id} f={f} v0={first(f)} />}</Some><For each={extra()}>{f => <FixRow id={f.id} v0={f.v} />}</For>
      <Head t="Something else" sub="a function, a pool or a kind" /><input class="field" type="search" placeholder="Find by name" aria-label="Find a function, a pool or a kind" value={text()} onInput={e => setText(e.currentTarget.value)} />
      <div class="adds"><For each={others().slice(0, 7)}>{x => <button class="row add" onClick={() => set(x.id, x.v)}><span class="cut mono">{x.name}</span><span class="sub">{x.note}</span></button>}</For></div></section>
    <section class="wr"><p class="lead" classList={{ busy: s.busy() }}><Show when={s.on().length} fallback={<>Choose fixes on the left. The page replays all {many(data.rec.roots.length, noun(1))} with them.</>}><Show when={s.res()} fallback={stuck() ? 'This browser does not let the page start a worker, so there is no replay.' : 'Replaying…'}><Show when={!s.res()!.invalid} fallback={<span class="verdict invalid">This cannot be replayed: {s.res()!.invalid}</span>}>
        {s.on().length === 1 ? 'This fix saves' : `These ${s.on().length} fixes save`} <b class="num">{ms(s.total())}</b> of <span class="num">{ms(S.scope().ids.reduce((x, i) => x + elapsed(i), 0))}</span>. <Show when={s.on().length > 1 && full()}>Alone they save <span class="num">{ms(sumAlone())}</span> in all{Math.abs(sumAlone() - s.total()) < 0.02 * Math.abs(sumAlone()) ? ': they do not affect each other.' : s.total() > sumAlone() ? <>: together they save <b class="num">{ms(s.total() - sumAlone())}</b> more.</> : <>: they overlap by <b class="num">{ms(sumAlone() - s.total())}</b>.</>}</Show></Show></Show></Show></p>
      <div class="wt"><div class="kh"><span>Kind</span><span class="r">p50 now</span><span class="r">then</span><span class="r">p95 now</span><span class="r">then</span><span>p95, one scale</span><span>How sure</span><span>Then the p95 one waits for</span></div>
        <For each={kinds()}>{(k) => { const v = createMemo(() => after(k.ids)), n = createMemo(() => verdicts(k.ids)), p5 = () => quantile(v(), 0.5), p9 = () => quantile(v(), 0.95), rep = () => { const l = k.ids.filter(i => data.rec.roots[i].t1 >= 0).sort((x, y) => elapsed(x) - elapsed(y)); return l[Math.min(l.length - 1, Math.ceil(l.length * 0.95) - 1)]; }, W = 170, known = () => n()[1] > n()[0] ? 'bound' as const : undefined, why = () => { const r = s.res(); if (!r) return ''; const c = new Map<number, number>(); for (const i of k.ids) if (r.verdict[i]) c.set(r.why[i], (c.get(r.why[i]) ?? 0) + 1); return [...c].sort((x, y) => y[1] - x[1]).map(([w, q]) => `${q}: ${r.whys[w]}`)[0] ?? ''; };
          return <button class="row wk" classList={{ on: pick()?.name === k.name }} aria-pressed={pick()?.name === k.name} onClick={() => go({ c: k.name }, 'replace')}><span class="name">{k.name}</span><span class="num r sub">{ms(k.p50)}</span><Num class="r" us={p5()} known={known()} why={why()} /><span class="num r sub">{ms(k.p95)}</span><Num class="r strong" us={p9()} known={known()} why={why()} />
            <svg width={W} height="20"><line x1="0" x2={W} y1="10" y2="10" stroke={P().grid} /><line x1={p9() / scale() * (W - 10) + 5} x2={k.p95 / scale() * (W - 10) + 5} y1="10" y2="10" stroke={P().busy} stroke-width="3" /><circle cx={k.p95 / scale() * (W - 10) + 5} cy="10" r="4" fill={P().panel} stroke={P().subtle} stroke-width="2" /><circle cx={p9() / scale() * (W - 10) + 5} cy="10" r="4" fill={P().ink} /></svg>
            <span class="sure" onPointerMove={e => s.res() && tip(e, () => <><b>{count(n()[0])} replayed, {count(n()[1])} a bound, {count(n()[2])} not possible</b><div>{why()}</div></>, 300)} onPointerLeave={hideTip}><For each={n()}>{(q, i) => <i class={['replay', 'bound', 'invalid'][i()]} style={{ 'flex-grow': q }} hidden={!q} />}</For></span>
            <span class="sub cut">{s.res()?.limits[rep()]?.text.replace(` (${k.name})`, '') ?? ''}</span></button>; }}</For></div>
      <Show when={!kinds().length}><p class="empty">No {noun(1)} ran in this selection.</p></Show>
      <div class="surekey sub"><span class="sure"><i class="replay" /></span>replayed <span class="sure"><i class="bound" /></span>a bound: the true time can differ <span class="sure"><i class="invalid" /></span>no replay, counted at the old time</div>
      <Head t="Before and after" sub="for each kind, the share that took this long or less"><span class="reqkey"><span><i class="dot" style={{ background: P().faint }} />Now</span><span><i class="dot" style={{ background: P().ink }} />Then</span></span></Head>
      <div class="multi"><Some of={kinds()} most={6} word="kinds">{k => <button class="row mini" classList={{ on: pick()?.name === k.name }} aria-pressed={pick()?.name === k.name} onClick={() => go({ c: k.name }, 'replace')}><span class="cut">{k.name}</span>
        <Curves w={376} h={150} lines={[{ v: k.ids.filter(i => data.rec.roots[i].t1 >= 0).map(elapsed).sort((x, y) => x - y), color: P().faint, name: 'Now' }, ...(s.res() && !s.res()!.invalid ? [{ v: after(k.ids), color: P().ink, name: 'Then' }] : [])]} /></button>}</Some></div>
    </section></div>;
}
/** The inspector: which requests gain, and which do not. */
export function WhatIfInfo() {
  const s = st(), gains = createMemo(() => { const r = s.res(); return r && !r.invalid ? S.scope().ids.filter(i => r.verdict[i] !== 2).map(i => [i, elapsed(i) - r.now[i]] as const).sort((x, y) => y[1] - x[1]) : []; });
  const worse = createMemo(() => gains().filter(g => g[1] < -50).reverse()), not = createMemo(() => { const r = s.res(); return r && !r.invalid ? S.scope().ids.filter(i => r.verdict[i] === 2) : []; });
  const lost = createMemo(() => { const r = s.res(), m = new Map<string, number>(); if (r) for (const i of not()) m.set(r.whys[r.why[i]], (m.get(r.whys[r.why[i]]) ?? 0) + 1); return [...m].sort((x, y) => y[1] - x[1]); });
  return <Show when={s.on().length && s.res() && !s.res()!.invalid} fallback={<><div class="kick">Start here</div><h3>What would a fix save?</h3><p class="sub">The replay runs the whole recording again with the change. A thread still runs one thing at a time, and a pool still has its size, so a saving can move a queue instead of ending it.</p><For each={fixes().slice(0, 3)}>{f => <button class="row fline" onClick={() => go({ w: `${f.id}:${first(f)}` })}><span class="num sub">{f.id}</span><Dot c={CAUSE_OF[f.kind]} /><span>{f.title}</span></button>}</For></>}>
    <div class="kick">With {many(s.on().length, 'fix').replace('fixs', 'fixes')}</div><h3>{many(gains().filter(g => g[1] > 50).length, noun(1))} get faster.</h3>
    <Head t="Gain the most" /><Some of={gains().filter(g => g[1] > 50)} most={8}>{([i, us]) => <RootRow i={i} max={elapsed(gains()[0][0])} value={us} more={{ f: undefined }} />}</Some>
    <Show when={worse().length}><Head t="Get slower" n={worse().length} sub="the queue moved" /><Some of={worse()} most={5}>{([i, us]) => <RootRow i={i} max={Math.max(...worse().map(g => elapsed(g[0])))} value={-us} more={{ f: undefined }} />}</Some></Show>
    <Show when={not().length}><Head t="No replay" n={not().length} sub="counted at the old time" /><For each={lost()}>{([w, n]) => <p class="sub">{count(n)}: {w}</p>}</For></Show></Show>;
}
