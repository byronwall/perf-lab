import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { count, data, elapsed, fnName, many, ms, noun, pct, placeOf, S, slowest, sum, tidy, type Kind, type Row } from '../data.ts';
import { CAUSE_TEXT } from '../../../src/engine/index.ts';
import type { Cause, Finding } from '../../../src/engine/index.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { CauseBar, Dot, Head, hideTip, Num, openRoot, RootLink, RootRow, Some, tip } from '../ui.tsx';
import type { Id } from '../../../src/recording.ts';
import { replay } from '../data.ts';
import { Proof } from '../picture.tsx';
import { useWidth } from './Code.tsx';
import { first } from './WhatIf.tsx';

export const CAUSE_OF: Record<Finding['kind'] | 'arrival', Cause> = { arrival: 'queued', 'loop-blocked': 'queued', 'own-code': 'run', 'serial-awaits': 'timer', 'many-waits': 'timer', 'lock-wait': 'lock', 'pool-wait': 'pool', 'other-root': 'shared', 'slow-branch': 'timer', 'threadpool-queue': 'threadpool', 'slow-wait': 'net', gc: 'gc', 'off-path-cpu': 'unknown', workers: 'process', unknown: 'unknown' };
/** The place in the user's code that a finding is about. */
export const placeIn = (f: Finding): Id => { for (const e of f.evidence) { if (e.frame !== undefined && e.frame >= 0 && placeOk(e.frame)) return e.frame; } for (const e of f.evidence) if (e.node !== undefined && e.node >= 0) { const p = placeOf(data.rec.nodes[e.node].stack); if (p >= 0) return p; } return -1; };
const placeOk = (f: Id) => data.rec.frames[f].kind === 'own' && !!data.sources[data.rec.frames[f].file];
/** The finding the inspector shows: the chosen one, else the first in scope. */
export const shown = () => { const f = S.finding(); return f ?? S.rows()[0]?.f; };
export const pickFinding = (f: Finding) => { hideTip(); go({ f: f.id, s: 'f', r: undefined }); };

export default function Findings() {
  const rows = S.rows, top = () => rows().reduce((x, r) => Math.max(x, r.cost), 0);
  const major = createMemo(() => { const big = rows().filter((r, i) => i < 8 && (r.cost >= top() * 0.01 || r.f.kind === 'off-path-cpu')); return big.length ? big : rows().slice(0, 8); });
  const minor = createMemo(() => rows().filter(r => !major().includes(r)));
  const [open, setOpen] = createSignal(false), X = useWidth();
  createEffect(() => { const f = S.finding(); if (f && minor().some(r => r.f === f)) setOpen(true); });
  const seen = () => open() ? [...major(), ...minor()] : major();
  const key = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = seen().findIndex(r => r.f === shown());
    if (e.key === 'j' || e.key === 'ArrowDown' || e.key === 'k' || e.key === 'ArrowUp') { const n = seen()[k + (e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1)]; if (n) { go({ f: n.f.id, s: 'f', r: undefined }, 'replace'); queueMicrotask(() => document.querySelector('.finding.on')?.scrollIntoView({ block: 'nearest' })); } e.preventDefault(); }
    else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) { const f = shown(); if (f && f.exemplar >= 0) openFinding(f); }
  };
  onMount(() => { addEventListener('keydown', key); onCleanup(() => removeEventListener('keydown', key)); });

  /** The kind that loses the most to the first finding, in a sentence. */
  const lead = createMemo(() => {
    const f = rows().find(r => r.cost > 0)?.f, total = (k: Kind) => sum(k.totals), ks = S.kinds().filter(k => k.ids.length > k.open && (S.scope().kind === undefined || k.name === S.scope().kind));
    const k = (f && ks.find(k => k.name === data.rec.roots[f.exemplar].name)) ?? [...ks].sort((x, y) => total(y) - total(x))[0]; if (!k) return undefined;
    const c = (Object.keys(k.totals) as Cause[]).sort((x, y) => k.totals[y]! - k.totals[x]!)[0];
    return { k, c, share: k.totals[c]! / sum(k.totals) };
  });
  const open_ = createMemo(() => slowest(S.scope().ids.filter(i => data.rec.roots[i].t1 < 0)));
  return <div class="findings">
    <section class="fl">
      <Show when={lead()} fallback={<p class="lead">No {noun(1)} {S.scope().ids.length ? 'ended' : 'ran'} in this selection.</p>}>{l => <Show when={!S.scope().all || !data.story.length} fallback={<p class="lead"><For each={data.story.filter(x => !x.finding)}>{x => <>{tidy(x.text)} </>}</For><For each={data.story.filter(x => x.finding)}>{x => { const f = data.findings.find(f => f.id === x.finding); return <Show when={f}>{f => <>The finding about that is <button class="link lk" onClick={() => pickFinding(f())}>{f().id}</button>.</>}</Show>; }}</For><Show when={open_().length}> {many(open_().length, noun(1))} did not finish, such as <RootLink i={open_()[0]} />.</Show></p>}><p class="lead"><b class="leadname">{l().k.name}</b> {l().k.ids.length > 1 ? <>takes <b class="num">{ms(l().k.p50)}</b> at p50, <b class="num">{ms(l().k.p95)}</b> at p95.</> : <>took <b class="num">{ms(l().k.max)}</b>.</>} <span class="num">{pct(l().share)}</span> of it is {CAUSE_TEXT[l().c]}.<Show when={open_().length}> {many(open_().length, noun(1))} did not finish, such as <RootLink i={open_()[0]} />.</Show></p></Show>}</Show>
      <div class="fhead"><span>Finding</span><span class="r">Time lost</span><span class="r">A fix saves</span></div>
      <For each={major()}>{r => <FindingRow r={r} top={top()} />}</For>
      <Show when={minor().length}>
        <Show when={open()}><For each={minor()}>{r => <FindingRow r={r} top={top()} />}</For></Show>
        <button class="btn quiet more" onClick={() => setOpen(!open())}>{open() ? 'Hide the small ones' : `${count(minor().length)} smaller, ${ms(minor().reduce((s, r) => s + r.cost, 0))} in all`}</button>
      </Show>
      <Show when={!rows().length}><p class="empty">{S.scope().all ? 'No finding. No wait and no code is long enough to report.' : `No finding in this selection. The whole recording has ${data.findings.length}.`}</p></Show>
    </section>
    <section class="fr" ref={X.ref}><Show when={shown()}>{f => <Proof f={f()} width={X.w()} />}</Show><Kinds />
      <Head t={`Slowest ${noun()}`} /><Some of={slowest(S.scope().ids)} most={6}>{i => <RootRow i={i} max={elapsed(slowest(S.scope().ids)[0])} more={{ f: undefined }} />}</Some>
      <Show when={S.scope().all && data.order.length > 1}><Order /></Show>
      <Show when={slowness() > 1.25}><Head t="The machine was busy" /><p class="gap">A fixed piece of work took {slowness().toFixed(2)} times as long as on the quiet machine. Shares hold, but times are too long.</p></Show>
      <Show when={data.rec.meta.gaps.length}><Head t="Not seen by the recorder" /><For each={data.rec.meta.gaps}>{g => <p class="gap wrap">{g}</p>}</For></Show>
    </section>
  </div>;
}
export const openFinding = (f: Finding) => { const t0 = data.rec.roots[f.exemplar].t0; openRoot(f.exemplar, { f: f.id, s: f.at[1] > f.at[0] ? `s:${f.at[0] - t0}-${f.at[1] - t0}` : undefined }); };

/** How much longer a fixed piece of work took on average than when the machine was quiet. */
export const slowness = () => { const p = (data.rec.meta.pace ?? []).map(x => x[1]).sort((x, y) => x - y); return p.length ? p.reduce((s, x) => s + x, 0) / p.length / p[Math.floor(p.length / 10)] : 0; };

function FindingRow(p: { r: Row | { f: Finding; ids: Id[]; cost: number }; top: number }) {
  const f = () => p.r.f, place = createMemo(() => placeIn(p.r.f)), whole = () => p.r.ids.length === f().roots.length;
  const known = () => f().saving.verdict === 'replay' && f().saving.replayed ? f().known === 'inferred' ? 'inferred' as const : undefined : 'bound' as const;
  return <button class="finding row" classList={{ on: shown() === f() }} aria-pressed={shown() === f()} onClick={() => pickFinding(f())} onDblClick={() => f().exemplar >= 0 && openFinding(f())}>
    <span class="fid num">{f().id}</span><Dot c={CAUSE_OF[f().kind]} />
    <span class="ftext"><span class="ftitle">{f().title}</span><span class="fsub sub"><Show when={f().exemplar >= 0} fallback="No request waits for it"><span>{many(p.r.ids.length, noun(1))}{whole() ? '' : ` of ${count(f().roots.length)}`}</span></Show><Show when={place() >= 0}><span class="mono">{fnName(place())} <span class="num">{data.rec.frames[place()].file.split('/').pop()}:{data.rec.frames[place()].line}</span></span></Show></span></span>
    <span class="fcost"><span class="num">{p.r.cost >= 1000 ? ms(p.r.cost) : p.r.cost ? '< 1 ms' : '–'}</span><i class="meter"><i style={{ width: `${p.top ? p.r.cost / p.top * 100 : 0}%`, background: colorOf(CAUSE_OF[f().kind]) }} /></i></span>
    <span class="fsave"><Show when={whole()} fallback={<Partial f={f()} ids={p.r.ids} cost={p.r.cost} />}><Show when={f().saving.us > 0} fallback={<span class="sub">{f().kind === 'unknown' ? 'not known' : 'nothing'}</span>}><Num us={f().saving.us} known={known()} why={known() === 'bound' ? f().saving.replayed ? f().limits : 'Not replayed. This is the time in the ledgers.' : f().how} /><i class="meter"><i classList={{ guess: known() === 'bound' }} style={{ width: `${p.top ? Math.min(100, f().saving.us / p.top * 100) : 0}%` }} /></i><span class="sub how">{tenth(f()) ? 'for 10% off' : known() === 'bound' ? 'at most' : 'replayed'}</span></Show></Show></span>
  </button>;
}
/** The finding gives the saving of a part of the work: nobody can remove all of a function. */
export const tenth = (f: Finding) => / for each 10% off /.test(f.saving.text);
/** The first fixes one after the other: what each one adds when those above it are in. */
function Order() {
  const max = () => data.order.at(-1)!.total, all = createMemo(() => data.rec.roots.reduce((s, _, i) => s + elapsed(i), 0));
  return <><Head t="Fixed one after the other" sub={`over all ${noun()}, also those that run the code; they take ${ms(all())}`} /><For each={data.order}>{(o, i) => { const f = data.findings.find(f => f.id === o.id)!, had = () => i() ? data.order[i() - 1].total : 0; return <button class="row ord" onClick={() => pickFinding(f)}><span class="num sub">{f.id}</span><span class="cut">{f.title}</span><span class="obar"><i style={{ width: `${had() / max() * 100}%`, background: P().wait }} /><i classList={{ guess: !o.sure }} style={{ left: `${had() / max() * 100}%`, width: `${(o.total - had()) / max() * 100}%`, background: o.sure ? P().ink : undefined }} /></span><span class="num r">+{ms(o.total - had())}</span></button>; }}</For>
    <p class="sub gap">{ms(max())} in all.{data.order.some(o => !o.sure) ? ' Hatched: at most.' : ''} <button class="link" onClick={() => go({ v: 'whatif', w: data.order.map(o => { const f = data.findings.find(f => f.id === o.id)!; return `${f.id}:${first(f)}`; }).join(','), s: undefined })}>Open these in What if</button></p></>;
}
/** The saving for a part of the affected roots needs the replay of each root. */
function Partial(p: { f: Finding; ids: Id[]; cost: number }) {
  const [us, set] = createSignal<{ us: number; lost: number }>();
  createEffect(() => { const ids = p.ids, f = p.f; set(undefined); if (f.change && f.saving.replayed) saved(f, ids).then(v => { if (p.ids === ids) set(v); }); });
  return <Show when={p.f.change && p.f.saving.replayed} fallback={<Show when={p.cost && p.f.saving.us} fallback={<span class="sub">–</span>}><Num us={p.cost} known="bound" why="Not replayed. This is the time in the ledgers." /></Show>}><Show when={us() !== undefined} fallback={<span class="sub">…</span>}><Show when={us()!.lost < p.ids.length} fallback={<Num us={p.cost} known="bound" why="These cannot be replayed one by one. This is the time in the ledgers." />}><Num us={us()!.us} known={p.f.saving.verdict === 'replay' && !us()!.lost ? undefined : 'bound'} why={p.f.limits} /></Show></Show></Show>;
}
const saved = async (f: Finding, ids: Id[]) => { const r = await replay(f.change!, { after: f.exemplar, limits: [f.exemplar], rank: 1 }); return { us: ids.reduce((s, i) => s + (r.verdict[i] === 2 ? 0 : Math.max(0, elapsed(i) - r.now[i])), 0), lost: ids.filter(i => r.verdict[i] === 2).length }; };

/* ---------- one row for each kind ---------- */
export function Kinds() {
  const kinds = S.kinds, span = createMemo((): [number, number] => { const d = data.rec.roots.map((_, i) => Math.max(10, elapsed(i))); return [Math.log10(Math.min(...d)), Math.log10(Math.max(...d) * 1.02)]; });
  const picked = () => at('s')?.startsWith('k:') ? at('s')!.slice(2) : at('k');
  return <><Head t={`Kinds of ${noun(1)}`} n={kinds().length} sub={`${ms(10 ** span()[0])} to ${ms(10 ** span()[1])}, log scale`} />
    <div class="kinds"><div class="kh"><span>Kind</span><span class="r">Count</span><span class="r">p50</span><span class="r">p95</span><span>Elapsed</span><span>Waited for</span></div>
      <Some of={kinds()} most={6} word="kinds">{k => <button class="row kind" classList={{ on: picked() === k.name }} aria-pressed={picked() === k.name} onClick={() => go({ s: `k:${k.name}` })}>
        <span class="name">{k.name}</span><span class="num r">{count(k.ids.length)}</span><span class="num r">{k.open === k.ids.length ? '–' : ms(k.p50)}</span><span class="num r">{k.open === k.ids.length ? '–' : ms(k.p95)}</span>
        <Spread k={k} span={span()} /><CauseBar totals={k.totals} h={12} />
      </button>}</Some></div></>;
}
/** The elapsed times of a kind on the shared scale. Bars outside the filter stay gray. */
export function Spread(p: { k: Kind; span: [number, number]; w?: number }) {
  const N = 40, W = () => p.w ?? 104, H = 22;
  const bins = (ids: Id[]) => { const b = new Array<number>(N).fill(0); for (const i of ids) b[Math.max(0, Math.min(N - 1, Math.floor((Math.log10(Math.max(10, elapsed(i))) - p.span[0]) / (p.span[1] - p.span[0] || 1) * N)))]++; return b; };
  const all = createMemo(() => bins(data.rec.roots.flatMap((r, i) => r.name === p.k.name ? [i] : []))), here = createMemo(() => bins(p.k.ids)), max = () => Math.max(...all());
  const x = (us: number) => (Math.log10(Math.max(10, us)) - p.span[0]) / (p.span[1] - p.span[0] || 1) * W(), h = (n: number) => n ? Math.max(1.5, Math.sqrt(n / max()) * (H - 3)) : 0;
  return <svg class="spread" width={W()} height={H} onPointerMove={e => tip(e, () => <><b>{p.k.name}</b><div class="kv"><span>p50</span><span>{ms(p.k.p50)}</span><span>p95</span><span>{ms(p.k.p95)}</span><span>slowest</span><span>{ms(p.k.max)}</span></div><div class="sub">Bar height is the square root of the count.</div></>, 200)} onPointerLeave={hideTip}>
    <line x1="0" x2={W()} y1={H - 0.5} y2={H - 0.5} stroke={P().line} />
    <For each={all()}>{(n, i) => <><rect x={i() * W() / N} width={W() / N - 0.6} y={H - 1 - h(n)} height={h(n)} fill={P().wait} /><rect x={i() * W() / N} width={W() / N - 0.6} y={H - 1 - h(here()[i()])} height={h(here()[i()])} fill={P().busy} /></>}</For>
    <Show when={p.k.ids.length > p.k.open}><line x1={x(p.k.p50)} x2={x(p.k.p50)} y1="2" y2={H} stroke={P().ink} stroke-width="1.5" /><line x1={x(p.k.p95)} x2={x(p.k.p95)} y1="2" y2={H} stroke={P().ink} stroke-width="1.5" stroke-dasharray="2 2" /></Show>
  </svg>;
}
