import { createMemo, createSignal, For, Show } from 'solid-js';
import { count, data, many, ms, noun, pct } from '../data.ts';
import { CAUSE_TEXT, type Finding } from '../../../src/engine/index.ts';
import type { Change } from '../../../src/compare.ts';
import { colorOf, P } from '../look.ts';
import { at, go } from '../state.ts';
import { Axis, Dots, DotsKey, logScale } from '../dots.tsx';
import { Dot, Head, Some } from '../ui.tsx';
import { CAUSE_OF } from './Findings.tsx';

const C = () => data.compare!.result;
const signed = (us: number) => `${us > 0 ? '+' : us < 0 ? '−' : ''}${ms(Math.abs(us))}`;
const share = (x: Change) => { const r = x.p50[1] / x.p50[0]; return r < 1 ? `${pct(1 - r)} less` : `${pct(r - 1)} more`; };
/** The causes that moved, in the time of a mean request. */
const moved = (x: Change) => x.count[0] && x.count[1] ? x.causes.filter(k => Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03) : [];
const real = (x: Change) => x.verdict === 'faster' || x.verdict === 'slower';
/** Loads the page again with the other recording. */
export const switchTo = (which: 'before' | 'after') => { const h = new URLSearchParams(); h.set('v', 'findings'); if (which === 'before') h.set('d', 'before'); location.hash = h.toString(); location.reload(); };
export const isBefore = () => new URLSearchParams(location.hash.slice(1)).get('d') === 'before';

export function PaceNote() {
  return <Show when={!C().pace || C().pace > 1.15 || C().pace < 1 / 1.15}><p class="flagged">{C().pace ? `The same piece of work took ${C().pace.toFixed(2)} times as long on this machine in the second recording. So these times do not tell what the change did. Record both again, one right after the other, when the machine is quiet.` : 'The pace of the machine was not measured. A busy machine can explain any change here.'}</p></Show>;
}
export default function Compare() {
  const all = () => C().changes, s = logScale(() => all().flatMap(x => [...x.p50, ...x.p95]), 230), good = all().filter(x => x.verdict === 'faster'), bad = all().filter(x => x.verdict === 'slower');
  const say = (l: Change[], w: string) => <><b>{l[0].name}</b> is {w}: p50 <b class="num">{ms(l[0].p50[0])}</b> → <b class="num">{ms(l[0].p50[1])}</b>{l.length > 1 ? `, and ${many(l.length - 1, 'other kind')} too` : ''}. </>;
  return <div class="cmp"><section>
    <p class="lead"><Show when={good.length}>{say(good, 'faster')}</Show><Show when={bad.length}>{say(bad, 'slower')}</Show><Show when={!good.length && !bad.length}>No kind of {noun(1)} is clearly faster or slower. </Show>{many(C().gone.length, 'finding')} gone, {count(C().fresh.length)} new.</p>
    <PaceNote />
    <div class="ct"><div class="kh"><span>Kind</span><span>Verdict</span><span class="r">p50 before</span><span class="r">after</span><span class="r">p95 before</span><span class="r">after</span><Axis s={s} /><span>The causes that moved, for a mean {noun(1)}</span></div>
      <Some of={all()} most={14} word="kinds">{x => <button class="row cr2" classList={{ on: at('c') === x.name }} aria-pressed={at('c') === x.name} onClick={() => go({ c: x.name }, 'replace')}><span class="name cut">{x.name}</span><span class={`cut ${x.verdict === 'slower' ? 'worse' : real(x) ? '' : 'sub'}`}>{real(x) ? `${x.verdict}, ${share(x)}` : x.verdict}</span>
        <span class="num r sub">{x.count[0] ? ms(x.p50[0]) : '–'}</span><span class="num r">{x.count[1] ? ms(x.p50[1]) : '–'}</span><span class="num r sub">{x.count[0] ? ms(x.p95[0]) : '–'}</span><span class="num r strong">{x.count[1] ? ms(x.p95[1]) : '–'}</span>
        <Dots s={s} p50={Math.max(...x.count) > 1 ? [x.count[0] ? x.p50[0] : -1, x.count[1] ? x.p50[1] : -1] : undefined} p95={[x.count[0] ? x.p95[0] : -1, x.count[1] ? x.p95[1] : -1]} />
        <span class="cut">{<For each={moved(x).slice(0, 2)}>{k => <span class="mv"><Dot c={k.cause} />{CAUSE_TEXT[k.cause]} <b class="num">{signed(k.now - k.was)}</b></span>}</For>}</span></button>}</Some></div>
    <div class="reqkey wkey"><DotsKey from="Before" to="after" /></div>
    <div class="three"><List t="Gone" l={C().gone.map(f => ({ f, side: 'before' }))} none="No finding is gone." /><List t="New" l={C().fresh.map(f => ({ f, side: 'after' }))} none="No finding is new." /><List t="Still there" l={C().still.map(([b, f]) => ({ f, was: b, side: 'after' }))} none="None is in both." /></div>
  </section></div>;
}
type Item = { f: Finding; was?: Finding; side: string };
function List(p: { t: string; l: Item[]; none: string }) {
  const cost = (f: Finding) => f.cost.reduce((s, c) => s + c.us, 0), here = isBefore() ? 'before' : 'after';
  return <section><Head t={p.t} n={p.l.length} sub={p.l.length ? p.l[0].was ? 'time lost, before and after' : `time lost, ${p.l[0].side}` : ''} /><Show when={p.l.length} fallback={<p class="sub gap">{p.none}</p>}><Some of={[...p.l].sort((x, y) => cost(y.was ?? y.f) - cost(x.was ?? x.f))} most={8}>{x => { const Inner = () => <><Dot c={CAUSE_OF[x.f.kind]} /><span class="clamp2">{x.f.title}</span><span class="num r">{x.was ? <><span class="sub">{ms(cost(x.was))} → </span>{ms(cost(x.f))}</> : ms(cost(x.f))}</span></>; return <Show when={x.side === here} fallback={<div class="cf">{Inner()}</div>}><button class="row cf" onClick={() => go({ v: 'findings', f: x.f.id, s: 'f', r: undefined, c: undefined })}>{Inner()}</button></Show>; }}</Some></Show></section>;
}
/** The inspector: every cause of a mean request of the chosen kind, before and after. */
export function CompareInfo() {
  const [all, setAll] = createSignal(false), x = createMemo(() => C().changes.find(x => x.name === at('c')) ?? C().changes[0]), list = () => x().causes.filter(k => all() || Math.abs(k.now - k.was) >= Math.max(...x().mean) * 0.004), top = () => Math.max(1, ...x().causes.flatMap(k => [k.was, k.now]));
  return <Show when={x()} fallback={<p class="sub">Nothing ran in either one.</p>}><div class="kick">{x().verdict}</div><h3 class="wrap">{x().name}</h3>
    <dl class="kv2"><dt>Count</dt><dd class="num">{count(x().count[0])} → {count(x().count[1])}</dd><dt>Mean</dt><dd class="num">{ms(x().mean[0])} → {ms(x().mean[1])}</dd><Show when={x().range}>{r => <><dt>Median</dt><dd class="num">{r()[0].toFixed(2)} to {r()[1].toFixed(2)} times as long, 95% range</dd></>}</Show></dl>
    <Head t="Where a mean one spends it" sub="before, then after" /><For each={list()}>{k => <div class="cc"><span class="cut"><Dot c={k.cause} />{CAUSE_TEXT[k.cause]}</span><span class="num r sub">{ms(k.was)}</span><span class="num r">{ms(k.now)}</span><span class="num r strong">{signed(k.now - k.was)}</span><span class="ccb"><i style={{ width: `${k.was / top() * 100}%`, background: P().busy }} /><i style={{ width: `${k.now / top() * 100}%`, background: colorOf(k.cause) }} /></span></div>}</For>
    <Show when={x().causes.length > list().length || all()}><button class="btn quiet more" onClick={() => setAll(!all())}>{all() ? 'Show only what moved' : `Show ${x().causes.length - list().length} more that did not move`}</button></Show>
    <Head t="The recordings" /><dl class="kv2"><dt>Before</dt><dd class="wrap">{data.compare!.before}</dd><dt>After</dt><dd class="wrap">{data.compare!.after}</dd></dl></Show>;
}
