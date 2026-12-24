import { createMemo, createRoot, For, Show } from 'solid-js';
import { a, count, threadName, data, elapsed, many, ms, noun, quantile, S, sum } from '../data.ts';
import { CAUSE_TEXT, type BlameRow, type Cause } from '../../../src/engine/index.ts';
import { colorOf, inkOn, mix, P } from '../look.ts';
import { at, go } from '../state.ts';
import { Canvas, Dot, Head, hideTip, Place, RootLink, Some, tip } from '../ui.tsx';
import { drawSteps, loopQueue, once, queue, usedThreads, type Steps } from './Threads.tsx';
import type { Id } from '../../../src/recording.ts';

const NONE = 'Code of no request';
type Line = { key: string; how: BlameRow['how']; res: Id; culprit: string; us: number; cells: Map<string, number>; rows: BlameRow[] };
const CAUSE: Record<BlameRow['how'], Cause> = { loop: 'queued', lock: 'lock', pool: 'pool', threadpool: 'threadpool', shared: 'shared', request: 'request', process: 'process' };
const nameOf = (r: Id) => r < 0 ? NONE : data.rec.roots[r].name;
const M = (() => { let m: (() => { groups: { name: string; how: BlameRow['how']; res: Id; us: number; lines: Line[] }[]; victims: string[]; max: number; total: number }) | undefined; return () => (m ??= createRoot(() => createMemo(() => {
  const by = new Map<string, Line>(), vs = new Map<string, number>(); let total = 0;
  for (const r of a.blame().rows) { if (r.culprit === r.victim || !S.scope().has[r.victim]) continue; const c = nameOf(r.culprit), v = nameOf(r.victim), key = `${r.how}|${r.resource}|${c}`; let l = by.get(key); if (!l) by.set(key, l = { key, how: r.how, res: r.resource, culprit: c, us: 0, cells: new Map(), rows: [] }); l.us += r.us; total += r.us; l.cells.set(v, (l.cells.get(v) ?? 0) + r.us); l.rows.push(r); vs.set(v, (vs.get(v) ?? 0) + r.us); }
  const groups = new Map<string, { name: string; how: BlameRow['how']; res: Id; us: number; lines: Line[] }>();
  for (const l of by.values()) { const k = `${l.how}|${l.res}`; let g = groups.get(k); if (!g) groups.set(k, g = { name: l.res >= 0 ? a.resources[l.res].name : l.how === 'loop' ? 'Event loop' : l.how === 'shared' ? 'Shared promise' : l.how === 'process' ? 'Another process' : 'Another request', how: l.how, res: l.res, us: 0, lines: [] }); g.us += l.us; g.lines.push(l); }
  const list = [...groups.values()].sort((x, y) => y.us - x.us); for (const g of list) g.lines.sort((x, y) => y.us - x.us);
  return { groups: list, victims: [...vs].sort((x, y) => y[1] - x[1]).map(x => x[0]), max: Math.max(0, ...[...by.values()].flatMap(l => [...l.cells.values()])), total };
})))(); })();
export const whoCells = () => M().groups.reduce((s, g) => s + g.lines.reduce((t, l) => t + l.cells.size, 0), 0);
export const pairKey = (l: Line, v?: string) => `p:${JSON.stringify([l.how, l.res, l.culprit, v ?? null])}`;

/** Wait segments of each resource, as a queue over time. */
const resQueue = once(() => a.resources.map((_, r) => queue(s => s.by.resource === r && (s.cause === 'lock' || s.cause === 'pool' || s.cause === 'threadpool'))));

export default function Who() {
  const m = M, shownV = createMemo(() => m().victims.slice(0, 10));
  const top = () => m().groups[0]?.lines[0];
  const fill = (how: BlameRow['how'], us: number) => mix(P().panel, colorOf(CAUSE[how]), 0.1 + 0.85 * Math.sqrt(us / (m().max || 1)));
  return <div class="who">
    <section><Show when={top()} fallback={<p class="lead">No {noun(1)} in this selection waited for another.</p>}>{l => <p class="lead"><b>{l().culprit}</b> delayed others the most: <b class="num">{ms(l().us)}</b> of <span class="num">{ms(m().total)}</span>, {l().how === 'loop' ? 'on the event loop' : `through ${m().groups[0].name}`}.</p>}</Show>
      <Show when={m().groups.length}><div class="scrollx"><table class="matrix"><thead><tr><th class="l">Who made others wait</th><For each={shownV()}>{v => <th><span class="cut">{v}</span></th>}</For><th>All</th></tr></thead>
        <For each={m().groups}>{g => <tbody><tr class="grp"><td colspan={shownV().length + 2}><Dot c={CAUSE[g.how]} /><Show when={g.res >= 0} fallback={<b>{g.name}</b>}><button class="link" onClick={() => go({ s: `x:${g.res}` })}>{g.name}</button> <span class="sub">{a.resources[g.res].kind}, size {a.resources[g.res].capacity}</span></Show> <span class="sub num">{ms(g.us)}</span></td></tr>
          <Some of={g.lines} most={8}>{l => <tr><td class="l"><button class="cellname" classList={{ on: at('s') === pairKey(l) }} onClick={() => go({ s: pairKey(l) })}><span class="cut">{l.culprit}</span></button></td><For each={shownV()}>{v => { const us = () => l.cells.get(v) ?? 0; return <td><Show when={us() > 0} fallback={<span class="nil">·</span>}><button class="cell num" classList={{ on: at('s') === pairKey(l, v) }} style={{ background: fill(l.how, us()), color: inkOn(fill(l.how, us())) }} onPointerMove={e => tip(e, () => <><b>{l.culprit} delayed {v}</b><div class="kv"><span>In all</span><span>{ms(us())}</span><span>Pairs of {noun()}</span><span>{count(l.rows.filter(r => nameOf(r.victim) === v).length)}</span></div></>, 280)} onPointerLeave={hideTip} onClick={() => go({ s: pairKey(l, v) })}>{ms(us())}</button></Show></td>; }}</For><td class="num tot">{ms(l.us)}</td></tr>}</Some></tbody>}</For></table></div>
        <Show when={m().victims.length > shownV().length}><p class="sub">{many(m().victims.length - shownV().length, 'more kind')} waited less. The column All counts them.</p></Show></Show>
    </section>
    <section class="res"><Head t="Queues" n={usedThreads().length + a.resources.length} sub="how many waited, over the whole recording" />
      <For each={usedThreads()}>{th => <QueueRow name={`Loop of ${threadName(th)}`} q={loopQueue(th)} cause="queued" note="One thing runs at a time." />}</For>
      <For each={a.resources}>{(r, i) => <QueueRow name={r.name} q={resQueue()[i()]} cause={r.kind === 'lock' ? 'lock' : r.kind === 'pool' ? 'pool' : 'threadpool'} note={`${r.kind}, size ${r.capacity}${r.inferred ? ', inferred' : ''}`} pick={() => go({ s: `x:${i()}` })} on={at('s') === `x:${i()}`} />}</For>
    </section></div>;
}
function QueueRow(p: { name: string; q: Steps; cause: Cause; note: string; pick?: () => void; on?: boolean }) {
  const total = createMemo(() => { let s = 0; for (let i = 0; i + 1 < p.q.t.length; i++) s += p.q.n[i] * (p.q.t[i + 1] - p.q.t[i]); return s; });
  const body = <><span class="qn"><span class="cut mono">{p.name}</span><span class="sub cut">{p.note}</span></span><Canvas h={36} label={`Queue of ${p.name}`} draw={(c, w, h) => { const r = S.scope().range, end = data.rec.meta.end; c.fillStyle = P().grid; c.fillRect(0, h - 1, w, 1); drawSteps(c, p.q, 0, end, 0, 0, w, h - 1, colorOf(p.cause)); if (r) { c.fillStyle = P().panel; c.globalAlpha = 0.7; c.fillRect(0, 0, r[0] / end * w, h); c.fillRect(r[1] / end * w, 0, w, h); } }} /><Show when={p.q.max} fallback={<span class="sub r two-col">nobody waited</span>}><span class="num r">up to {p.q.max}</span><span class="num r">{ms(total())}</span></Show></>;
  return p.pick ? <button class="row qrow" classList={{ on: p.on }} onClick={p.pick}>{body}</button> : <div class="qrow">{body}</div>;
}

export function PairInfo(p: { pair: string }) {
  const key = createMemo(() => { try { return JSON.parse(p.pair) as [string, number, string, string | null]; } catch { return undefined; } });
  const rows = createMemo(() => { const k = key(); if (!k) return []; const l = M().groups.flatMap(g => g.lines).find(l => l.how === k[0] && l.res === k[1] && l.culprit === k[2]); return (l?.rows ?? []).filter(r => k[3] === null || nameOf(r.victim) === k[3]).sort((x, y) => y.us - x.us); });
  const worst = createMemo(() => { const m = new Map<Id, number>(); for (const r of rows()) if (r.culprit >= 0) m.set(r.culprit, (m.get(r.culprit) ?? 0) + r.us); return [...m].sort((x, y) => y[1] - x[1]); }), all = () => rows().reduce((s, r) => s + r.us, 0);
  const place = createMemo(() => { const r = rows()[0]; if (!r || r.node < 0) return -1; const st = data.rec.nodes[r.node].stack; return st < 0 ? -1 : placeOf(st); });
  return <Show when={rows().length} fallback={<p class="sub">This pair has no waits in this selection.</p>}><div class="kick"><Dot c={CAUSE[key()![0] as BlameRow['how']]} />{key()![1] >= 0 ? a.resources[key()![1]].name : CAUSE_TEXT[CAUSE[key()![0] as BlameRow['how']]]}</div>
    <h3>{key()![2]} delayed {key()![3] ?? `other ${noun()}`} for {ms(all())}.</h3>
    <dl class="kv2"><dt>Waited</dt><dd>{many(new Set(rows().map(r => r.victim)).size, noun(1))}</dd><Show when={worst().length}><dt>Caused by</dt><dd>{many(worst().length, noun(1))}</dd></Show><Show when={place() >= 0}><dt>Code</dt><dd><Place f={place()} /></dd></Show></dl>
    <Head t="Worst waits" n={rows().length} /><Some of={rows()} most={8}>{r => <div class="line"><RootLink i={r.victim} /><span class="sub">for</span><RootLink i={r.culprit} short={r.culprit >= 0} /><span class="grow" /><span class="num">{ms(r.us)}</span></div>}</Some>
    <Show when={worst().length > 1}><Head t="Who caused the most" /><Some of={worst()} most={8}>{([i, us]) => <div class="line"><RootLink i={i} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show></Show>;
}
import { placeOf } from '../data.ts';
export function ResourceInfo(p: { r: Id }) {
  const r = () => a.resources[p.r], holds = createMemo(() => a.holds.map((h, i) => ({ h, i })).filter(x => x.h.resource === p.r && x.h.grant >= 0 && (x.h.root < 0 || S.scope().has[x.h.root])));
  const times = createMemo(() => holds().filter(x => x.h.release >= 0).map(x => x.h.release - x.h.grant).sort((x, y) => x - y)), waits = createMemo(() => holds().filter(x => x.h.grant - x.h.request > 50).map(x => x.h.grant - x.h.request).sort((x, y) => x - y));
  const span = () => { const s = S.scope().range; return s ? s[1] - s[0] : data.rec.meta.end; };
  const who = createMemo(() => { const m = new Map<Id, number>(); for (const b of a.blame().rows) if (b.resource === p.r && b.culprit !== b.victim && S.scope().has[b.victim]) m.set(b.culprit, (m.get(b.culprit) ?? 0) + b.us); return [...m].sort((x, y) => y[1] - x[1]); });
  return <><div class="kick">{r().kind === 'lock' ? 'Lock' : r().kind === 'pool' ? 'Pool' : 'Threads'}, size {r().capacity}{r().inferred ? ', inferred' : ''}</div><h3 class="mono wrap">{r().name}</h3>
    <Show when={times().length} fallback={<p class="sub">The recorder did not see each take and release of this one. The engine found it because {noun()} handed it to each other. Name it with <span class="mono">resource()</span> from the SDK to see how long each holds it.</p>}>
      <dl class="kv2"><dt>Taken</dt><dd class="num">{count(holds().length)} times</dd><dt>In use</dt><dd class="num">{Math.round(sum({ run: times().reduce((x, y) => x + y, 0) }) / (span() * r().capacity) * 100)}% of its size</dd><dt>Held</dt><dd class="num">p50 {ms(quantile(times(), 0.5))}, p95 {ms(quantile(times(), 0.95))}, longest {ms(times()[times().length - 1])}</dd><dt>Waited</dt><dd class="num">{waits().length ? `${count(waits().length)} times, longest ${ms(waits()[waits().length - 1])}` : 'never'}</dd></dl>
      <Head t="Longest holds" /><Some of={[...holds()].filter(x => x.h.release >= 0).sort((x, y) => y.h.release - y.h.grant - (x.h.release - x.h.grant))} most={6}>{x => <div class="line"><RootLink i={x.h.root} /><span class="grow" /><span class="num">{ms(x.h.release - x.h.grant)}</span></div>}</Some></Show>
    <Show when={r().site >= 0}><Head t="Code" sub={<Place f={r().site} />} /><Lines f={r().site} /></Show>
    <Show when={who().length}><Head t="Kept others waiting" n={who().length} /><Some of={who()} most={6}>{([i, us]) => <div class="line"><RootLink i={i} /><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></Show>
    <Show when={!r().inferred}><div class="acts"><button class="btn" onClick={() => go({ v: 'whatif', w: `res${p.r}:${r().capacity * 2}`, s: undefined })}>Try twice the size</button></div></Show></>;
}
import { Code as Lines } from '../ui.tsx';
/** With nothing chosen: the worst pair. */
export const whoStart = () => { const l = M().groups[0]?.lines[0]; if (!l) return <p class="sub">Nobody waited for another here.</p>; const v = [...l.cells].sort((x, y) => y[1] - x[1])[0][0]; return <PairInfo pair={pairKey(l, v).slice(2)} />; };
export { elapsed };
