import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show } from 'solid-js';
import { a, beside, count, culprit, data, elapsed, fnName, fnText, many, ms, noun, once, ordered, pct, S, threadName } from '../data.ts';
import { CAUSE_TEXT, type Cause } from '../../../src/engine/index.ts';
import { colorOf, GROUP_OF, GROUP_TEXT, GROUPS, inkOn, P } from '../look.ts';
import { at, go, pair, quietly, range } from '../state.ts';
import { chain } from '../events.ts';
import { clipMid, hideTip, openRoot, Parts, RootLink, ticks, tip } from '../ui.tsx';
import { blocks, hidden, inexact, lane, mixed, model, moments, whole, type Block, type Row } from '../request.ts';
import { darkFrom } from '../overview.tsx';
import { usedThreads } from './Threads.tsx';
import type { Id } from '../../../src/recording.ts';

const LEFT = 292, PATH = 96, RIGHT = 14, ROW = 24, LEDGER = 38, LANE = 20, LANES = LEDGER + 24;

export default function RequestView() {
  const root = S.root;
  return <Show when={root() >= 0} fallback={<div class="empty">The recording holds no {noun()}. The Threads view shows what ran.</div>}><Canvas i={root()} /></Show>;
}
/** The lanes under the ledger are the same for every request, so that a step to the next one moves nothing. */
const laneThreads = once(() => { const g = a.graph, us = (t: Id) => { let s = 0; for (let j = g.trAt[t]; j < g.trAt[t + 1]; j++) s += data.rec.runs[j].t1 - data.rec.runs[j].t0; return s; }; return usedThreads().map(t => [t, us(t)] as const).sort((x, y) => y[1] - x[1]).slice(0, 4).map(x => x[0]).sort((x, y) => x - y); });
const everHeld = once(() => a.ledgers().some(L => L.segs.some(s => GROUP_OF[s.cause] === 'held')));

/** Text that fits in w pixels of 11px type whole, or nothing: a cut word names nothing. */
const fits = (w: number, ...texts: string[]) => texts.find(t => t && t.length * 6.15 + 8 <= w) ?? '';
const shortOf = (i: Id) => i < 0 ? '' : `#${i}`;
const nameOf = (i: Id) => i < 0 ? `code of no ${noun(1)}` : `${data.rec.roots[i].name} #${i}`;

function Canvas(p: { i: Id }) {
  let box!: HTMLDivElement;
  const [width, setWidth] = createSignal(1200), [drag, setDrag] = createSignal<[number, number]>();
  onMount(() => { const o = new ResizeObserver(() => setWidth(box.clientWidth)); o.observe(box); onCleanup(() => o.disconnect()); });
  const L = createMemo(() => whole(p.i)), E = () => L().t1 - L().t0 || 1, r = () => data.rec.roots[p.i];
  const m = createMemo(() => model(p.i));
  const plot = () => Math.max(200, width() - LEFT - PATH - RIGHT);

  /* ---------- the time axis: relative to the start, with a zoom or with cuts ---------- */
  const zoom = createMemo(() => { const z = pair('z'); return z && z[1] > z[0] ? z : undefined; });
  const idle = createMemo(() => { const min = E() * 0.25; return blocks(L(), E() * 0.004).filter(b => GROUP_OF[b.cause] === 'outside' && b.t1 - b.t0 > min).map(b => [b.t0 - L().t0, b.t1 - L().t0] as [number, number]); });
  const cuts = () => !zoom() && at('cut') === '1' ? idle() : [];
  /** Points where the scale bends: [time, x]. */
  const bends = createMemo(() => {
    const z = zoom(), W = plot();
    if (z) return [[z[0], 0], [z[1], W]];
    const cs = cuts(), gap = 64, cutTime = cs.reduce((s, c) => s + c[1] - c[0], 0), k = (W - gap * cs.length) / Math.max(1, E() - cutTime), out = [[0, 0]];
    let t = 0, x = 0;
    for (const c of cs) { x += (c[0] - t) * k; out.push([c[0], x]); x += gap; t = c[1]; out.push([t, x]); }
    out.push([E(), W]); return out;
  });
  const X = (abs: number) => { const t = abs - L().t0, b = bends(); let i = 1; while (i < b.length - 1 && t > b[i][0]) i++; const [t0, x0] = b[i - 1], [t1, x1] = b[i]; return x0 + (t - t0) / (t1 - t0 || 1) * (x1 - x0); };
  const T = (x: number) => { const b = bends(); let i = 1; while (i < b.length - 1 && x > b[i][1]) i++; const [t0, x0] = b[i - 1], [t1, x1] = b[i]; return t0 + (x - x0) / (x1 - x0 || 1) * (t1 - t0); };
  const win = createMemo((): [number, number] => { const z = zoom(); return z ? [L().t0 + z[0], L().t0 + z[1]] : [L().t0, L().t1]; });
  const perPx = () => (win()[1] - win()[0]) / plot();
  const clip = (t0: number, t1: number): { x: number; w: number } | undefined => { if (t1 <= win()[0] || t0 >= win()[1]) return undefined; const x = Math.max(0, X(t0)), y = Math.min(plot(), X(t1)); return { x, w: Math.max(0.75, y - x) }; };

  const bars = createMemo(() => blocks(L(), perPx() * 5));
  const grid = createMemo(() => ticks(win()[0] - L().t0, win()[1] - L().t0, plot() / 110).filter(t => !cuts().some(c => t > c[0] && t < c[1])));
  const rows = () => m().rows;

  /* ---------- threads ---------- */
  const kin = createMemo(() => new Set(chain(p.i))), below = createMemo(() => new Set(rows().flatMap(x => x.child !== undefined ? [x.child] : [])));
  const threads = createMemo(() => laneThreads().map(th => ({ th, bars: lane(th, win()[0], win()[1], perPx() * 2).filter(b => (b.t1 - b.t0) / perPx() > 0.4 || b.root === p.i), ahead: blocks(L(), perPx() * 3).filter(b => !mixed(b) && GROUP_OF[b.cause] === 'blocked' && b.seg.thread === th) })));
  const heldBy = createMemo(() => bars().filter(b => GROUP_OF[b.cause] === 'held')), first = () => everHeld() ? 1 : 0;
  const laneY = (k: number) => LANES + k * (LANE + 3), TOP = laneY(laneThreads().length + first()) + 5, rowY = (i: number) => 6 + i * ROW, H = () => rowY(rows().length) + (m().hidden ? 22 : 8);
  const yOf = (b: Block) => rowY(Math.max(0, rows().indexOf(m().rowOf(b.seg)))) + ROW / 2;
  /** Where the thing that ended the wait is drawn. */
  const endY = (b: Block) => GROUP_OF[b.cause] === 'held' ? laneY(0) + LANE : laneY(first() + Math.max(0, laneThreads().indexOf(b.seg.thread))) + LANE;
  const dark = createMemo(() => darkFrom(p.i));

  /* ---------- selection ---------- */
  const sel = createMemo(() => { const m = /^s:(\d+)-(\d+)$/.exec(at('s') ?? ''); return m ? [L().t0 + +m[1], L().t0 + +m[2]] as [number, number] : undefined; });
  const pick = (t0: number, t1: number) => { hideTip(); go({ s: `s:${range(t0 - L().t0, t1 - L().t0)}`, r: p.i }); };
  const isOn = (b: { t0: number; t1: number }) => { const s = sel(); return !!s && b.t0 >= s[0] - 1 && b.t1 <= s[1] + 1; };
  /** The waits that get a line to what ended them: the selected one, and the three longest. */
  const links = createMemo(() => { const l = bars().filter(b => !mixed(b) && (GROUP_OF[b.cause] === 'held' || GROUP_OF[b.cause] === 'blocked') && (b.t1 - b.t0) / perPx() > 6).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0)); return l.filter((b, i) => isOn(b) || (i < 3 && b.t1 - b.t0 > E() * 0.04)); });
  const who = (b: Block) => b.root >= 0 ? `${nameOf(b.root)}${b.roots > 1 ? ` and ${b.roots - 1} more` : ''}` : b.cause === 'run' ? '' : culprit(b.seg);
  const about = (b: Block) => b.est > (b.t1 - b.t0) * 0.3 ? 'about ' : '';
  const blockTip = (b: Block) => () => <><b>{CAUSE_TEXT[b.cause]} <span class="right">{about(b)}{ms(b.t1 - b.t0)}</span></b><Show when={b.at !== p.i}><div>In {nameOf(b.at)}</div></Show><Show when={who(b)}><div class="mono wrap">{who(b)}</div></Show>
    <Show when={hidden(b.seg)}>{h => <div>Up to {ms(h().stall)} of it can be a queue: {nameOf(h().root)} ran for {ms(h().us)}.</div>}</Show>
    <Show when={Object.keys(b.totals).length > 1}><Parts totals={b.totals} /></Show>
    <Show when={b.est > 0}><div class="sub">Hatched: {ms(b.est)} of it is an estimate.</div></Show>
    <Show when={b.loose > (b.t1 - b.t0) * 0.3}><div class="sub">{ms(b.loose)} of it is short waits added up. They lay between {ms(b.of[0] - L().t0)} and {ms(b.of[1] - L().t0)}.</div></Show>
    <Show when={b.root >= 0 && b.root !== p.i}><div class="sub">Double-click opens #{b.root}.</div></Show></>;
  const events = (b: Block) => ({ onPointerMove: (e: PointerEvent) => !drag() && tip(e, blockTip(b), 280), onPointerLeave: hideTip, onClick: () => pick(b.t0, b.t1), onDblClick: () => { const r = b.root >= 0 && b.root !== p.i ? b.root : b.at; if (r !== p.i) openRoot(r); } });
  const Hatch = (q: { b: Block; x: number; w: number; y: number; h: number }) => <Show when={inexact(q.b)}><rect x={q.x} width={q.w} y={q.y} height={q.h} fill="url(#est)" pointer-events="none" /></Show>;

  /* ---------- drag to zoom ---------- */
  const down = (e: PointerEvent) => {
    const b = box.getBoundingClientRect(), x0 = e.clientX - b.left - LEFT;
    if (e.button || x0 < 0 || x0 > plot()) return;
    const move = (m: PointerEvent) => { const x = Math.max(0, Math.min(plot(), m.clientX - b.left - LEFT)); if (Math.abs(x - x0) > 4 || drag()) { hideTip(); setDrag([Math.min(x, x0), Math.max(x, x0)]); } };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); const d = drag(); if (d) { const eat = (c: Event) => c.stopPropagation(); addEventListener('click', eat, true); setTimeout(() => { removeEventListener('click', eat, true); setDrag(undefined); }, 20); if (d[1] - d[0] > 6) go({ z: range(T(d[0]), T(d[1])) }); } };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };

  /* ---------- the list that next and previous step through ---------- */
  const list = S.list, pos = () => list().ids.indexOf(p.i);
  const step = (d: number) => { const n = list().ids[pos() + d]; if (n !== undefined) go({ r: n, s: undefined, z: undefined }); };
  const key = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === ']' ) step(1); else if (e.key === '[') step(-1);
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const bs = bars().filter(b => (b.t1 - b.t0) / perPx() >= 5), k = bs.findIndex(b => isOn(b)), n = bs[k < 0 ? 0 : k + (e.key === 'ArrowRight' ? 1 : -1)]; if (n) { quietly(() => pick(n.t0, n.t1)); e.preventDefault(); } }
  };
  onMount(() => { addEventListener('keydown', key); onCleanup(() => removeEventListener('keydown', key)); });
  createEffect(on(() => p.i, () => { hideTip(); box.scrollTop = 0; }, { defer: true }));

  const same = createMemo(() => { const k = S.kinds().find(k => k.name === r().name), d = k?.ids.filter(i => data.rec.roots[i].t1 >= 0) ?? []; return { n: d.length, faster: d.filter(i => elapsed(i) < elapsed(p.i)).length }; });
  const ups = createMemo(() => { const out: Id[] = []; for (let u = r().parent; u >= 0 && out.length < 6; u = data.rec.roots[u].parent) out.push(u); return out; });
  const Label = (q: { b: Block; w: number }) => { const t = () => { if (mixed(q.b)) { const n = ms(q.b.t1 - q.b.t0); return fits(q.w, q.b.at !== p.i ? `${n} in ${data.rec.roots[q.b.at].name}` : '', `${n} of short pieces`, n); } const n = `${about(q.b)}${ms(q.b.t1 - q.b.t0)}`, c = CAUSE_TEXT[q.b.cause], o = q.b.root >= 0 && q.b.root !== p.i ? data.rec.roots[q.b.root].name : q.b.at !== p.i ? `${c} in ${data.rec.roots[q.b.at].name}` : ''; return fits(q.w, o && `${n} ${o}`, `${n} ${c}`, c, n); }; return <>{t()}</>; };
  const Shades = (q: { h: number }) => <g transform={`translate(${LEFT} 0)`} pointer-events="none">
    <Show when={dark() !== undefined && clip(dark()!, L().t1)}>{c => <><rect x={c().x} width={c().w} y="0" height={q.h} fill={P().panel} fill-opacity=".72" /><rect x={c().x} width={c().w} y="0" height={q.h} fill="url(#cut)" opacity=".4" /></>}</Show>
    <Index each={cuts()}>{c => <g><rect x={X(c()[0] + L().t0) + 14} width={36} y={0} height={q.h} fill={P().panel} /><rect x={X(c()[0] + L().t0) + 14} width={36} y={0} height={q.h} fill="url(#cut)" opacity=".45" /></g>}</Index>
    <Show when={drag()}>{d => <rect x={d()[0]} width={d()[1] - d()[0]} y={0} height={q.h} fill={P().accent} fill-opacity=".14" />}</Show></g>;

  return <div class="req" classList={{ dragging: !!drag() }}>
    <div class="reqhead">
      <div class="trail"><button class="link" onClick={() => go({ v: 'findings' })}>{list().from.startsWith('F') ? list().from : 'Findings'}</button><span class="sub">›</span>
        <span class="sub fixed">{list().from.startsWith('F') ? 'affected' : 'by time'}, <span class="num">{count(pos() + 1)}</span> of <span class="num">{count(list().ids.length)}</span></span>
        <button class="icon" aria-label="Previous (the [ key)" disabled={pos() <= 0} onClick={() => step(-1)}><Chevron d="left" /></button><button class="icon" aria-label="Next (the ] key)" disabled={pos() >= list().ids.length - 1} onClick={() => step(1)}><Chevron d="right" /></button></div>
      <h1 onPointerMove={e => e.currentTarget.scrollWidth > e.currentTarget.clientWidth && tip(e, () => <b class="wrap">{r().name}</b>, 520)} onPointerLeave={hideTip}>{r().name} <span class="sub num">#{p.i}</span></h1>
      <span class="big num">{ms(E())}</span>
      <Show when={L().open}><span class="flag">not finished</span></Show><Show when={r().failed}><span class="flag bad">failed</span></Show>
      <span class="sub">{ms(L().cpu)} of CPU<Show when={same().n > 1}> · {same().faster === same().n - 1 ? `the slowest of ${count(same().n)}` : `slower than ${count(same().faster)} of the ${count(same().n - 1)} others`}</Show><For each={ups()}>{(u, i) => <> {i() ? 'for' : '· asked by'} <RootLink i={u} /></>}</For></span>
      <span class="grow" />
      <button class="btn" classList={{ on: at('cut') === '1' }} disabled={!!zoom() || !idle().length} aria-pressed={at('cut') === '1'} onClick={() => go({ cut: at('cut') === '1' ? undefined : 1 }, 'replace')}>Cut long waits</button>
      <button class="btn" disabled={!zoom()} onClick={() => go({ z: undefined })}>Fit</button>
    </div>
    <svg class="reqtop" width={width()} height={TOP} role="img" aria-label={`Where the ${ms(E())} of ${r().name} went`} onPointerDown={down}>
      <defs>
        <pattern id="cut" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" x2="0" y1="0" y2="6" stroke={P().faint} stroke-width="1.4" /></pattern>
        <clipPath id="plot"><rect x={-1} y="0" width={plot() + 2} height="4000" /></clipPath>
      </defs>
      <g transform={`translate(${LEFT} 0)`}>
        <For each={grid()}>{t => <g><line x1={X(t + L().t0)} x2={X(t + L().t0)} y1={LEDGER + 4} y2={TOP} stroke={P().grid} /></g>}</For>
        <Show when={sel()}>{s => <Show when={clip(s()[0], s()[1])}>{c => <rect x={c().x} width={c().w} y={0} height={TOP} fill={P().accent} fill-opacity=".09" />}</Show>}</Show>
      </g>
      {/* the ledger: one bar that sums to the elapsed time */}
      <text x="12" y={LEDGER / 2 + 1} class="lab strong" dominant-baseline="middle">Where the time went</text>
      <text x={LEFT + plot() + PATH} y={LEDGER / 2 + 1} class="lab num strong" text-anchor="end" dominant-baseline="middle">{ms(E())}</text>
      <g transform={`translate(${LEFT} 0)`} clip-path="url(#plot)">
        <For each={bars()}>{b => <Show when={clip(b.t0, b.t1)}>{c => { const w = () => Math.max(0.75, c().w - (c().w > 4 ? 1 : 0)); return <g class="hit" {...events(b)}>
          <Show when={mixed(b) && c().w > 3} fallback={<rect x={c().x} y={3} width={w()} height={LEDGER - 8} fill={colorOf(b.cause)} rx={c().w > 6 ? 2 : 0} />}><g>{(() => { let y = 3; const all = b.t1 - b.t0, H = LEDGER - 8, list = Object.entries(b.totals).sort((x, z) => z[1]! - x[1]!); return list.map(([k, us]) => { const h = us! / all * H, r = <rect x={c().x} y={y} width={w()} height={h} fill={colorOf(k as Cause)} />; y += h; return r; }); })()}</g></Show><Hatch b={b} x={c().x} w={w()} y={3} h={LEDGER - 8} />
          <Show when={c().w > 26}><text x={c().x + 5} y={LEDGER / 2} class="on" classList={{ halo: !!about(b) || mixed(b) }} fill={about(b) || mixed(b) ? P().ink : inkOn(colorOf(b.cause))} dominant-baseline="middle"><Label b={b} w={c().w} /></text></Show>
          <Show when={isOn(b)}><rect x={c().x} y={LEDGER - 4} width={c().w} height={3} fill={P().accent} /></Show>
        </g>; }}</Show>}</For>
      </g>
      {/* who had what it waited for, and what each thread ran */}
      <text x="12" y={LEDGER + 14} class="axis">meanwhile</text>
      <Show when={everHeld()}><text x="12" y={laneY(0) + LANE / 2 + 1} class="lab" dominant-baseline="middle">Held by</text>
        <g transform={`translate(${LEFT} 0)`} clip-path="url(#plot)"><rect x="0" y={laneY(0)} width={plot()} height={LANE} fill={P().grid} fill-opacity=".6" /><For each={heldBy()}>{b => <Show when={clip(b.t0, b.t1)}>{c => <g class="hit" {...events(b)}><rect x={c().x} y={laneY(0) + 1} width={Math.max(0.75, c().w - 1)} height={LANE - 2} rx={c().w > 6 ? 2 : 0} fill={colorOf(b.cause)} /><text x={c().x + 6} y={laneY(0) + LANE / 2 + 0.5} class="on" fill={inkOn(colorOf(b.cause))} dominant-baseline="middle">{fits(c().w, b.root >= 0 ? nameOf(b.root) : 'not known', shortOf(b.root))}</text></g>}</Show>}</For></g></Show>
      <For each={threads()}>{(t, k) => { const y = () => laneY(k() + first()); return <>
        <text x="12" y={y() + LANE / 2 + 1} class="lab" dominant-baseline="middle">Thread {threadName(t.th)}</text>
        <g transform={`translate(${LEFT} 0)`} clip-path="url(#plot)">
          <rect x="0" y={y()} width={plot()} height={LANE} fill={P().grid} fill-opacity=".6" />
          <For each={t.bars}>{b => <Show when={clip(b.t0, b.t1)}>{c => { const mine = b.root === p.i || below().has(b.root), fill = () => mine ? P().work : P().busy; return <g class="hit" onPointerMove={e => !drag() && tip(e, () => <><b>{nameOf(b.root)} <span class="right">{ms(b.us)}</span></b><div class="sub">{b.root === p.i ? 'This one ran.' : mine ? 'Work that this one asked for.' : kin().has(b.root) ? 'What asked for this one.' : 'Ran while this one did something else, or waited.'}</div></>, 270)} onPointerLeave={hideTip} onClick={() => pick(b.t0, b.t1)} onDblClick={() => b.root >= 0 && b.root !== p.i && openRoot(b.root)}>
            <rect x={c().x} y={y() + 1} width={Math.max(0.75, c().w)} height={LANE - 2} fill={fill()} rx={c().w > 6 ? 2 : 0} /><Show when={c().w > 24 && !t.ahead.some(q => q.t0 < b.t1 && q.t1 > b.t0 && Math.min(q.t1, b.t1) - Math.max(q.t0, b.t0) > (b.t1 - b.t0) * 0.2)}><text x={c().x + 6} y={y() + LANE / 2 + 0.5} class="on" fill={inkOn(fill())} dominant-baseline="middle">{fits(c().w, nameOf(b.root), shortOf(b.root))}</text></Show></g>; }}</Show>}</For>
          <For each={t.ahead}>{b => <Show when={clip(b.t0, b.t1)}>{c => <g class="hit" {...events(b)}><rect x={c().x} y={y() + 1} width={c().w} height={LANE - 2} fill={colorOf(b.cause)} rx={c().w > 6 ? 2 : 0} /><Show when={c().w > 24}><text x={c().x + 6} y={y() + LANE / 2 + 0.5} class="on" fill={inkOn(colorOf(b.cause))} dominant-baseline="middle">{fits(c().w, b.roots > 1 ? `${nameOf(b.root)} and ${b.roots - 1} more` : '', nameOf(b.root), shortOf(b.root))}</text></Show></g>}</Show>}</For>
        </g></>; }}</For>
      <g transform={`translate(${LEFT} 0)`} clip-path="url(#plot)" pointer-events="none"><For each={links()}>{b => <line x1={X(b.t1) - 1} x2={X(b.t1) - 1} y1={endY(b)} y2={TOP} stroke={colorOf(b.cause)} opacity={isOn(b) ? 1 : 0.55} stroke-width={isOn(b) ? 2 : 1.25} stroke-dasharray={isOn(b) ? '' : '3 3'} />}</For></g>
      <Shades h={TOP} /><g transform={`translate(${LEFT} 0)`}><For each={grid()}>{t => <text x={X(t + L().t0)} y={LEDGER + 14} class="axis halo" text-anchor={X(t + L().t0) < 14 ? 'start' : X(t + L().t0) > plot() - 20 ? 'end' : 'middle'}>{ms(t)}</text>}</For></g><Show when={dark() !== undefined && clip(dark()!, L().t1)}>{c => <Show when={c().w > 190}><text x={LEFT + c().x + 10} y={laneY(first()) + LANE / 2} class="axis halo" dominant-baseline="middle">Not recorded: the log of the recorder was full</text></Show>}</Show>
    </svg>
    <div class="reqbody" ref={box} onPointerDown={down}>
      <svg width={width()} height={H()} role="img" aria-label="The steps, and which of them set the time">
        <g transform={`translate(${LEFT} 0)`}><For each={grid()}>{t => <line x1={X(t + L().t0)} x2={X(t + L().t0)} y1={0} y2={H()} stroke={P().grid} />}</For><Show when={sel()}>{s => <Show when={clip(s()[0], s()[1])}>{c => <rect x={c().x} width={c().w} y={0} height={H()} fill={P().accent} fill-opacity=".09" />}</Show>}</Show></g>
        <Index each={rows()}>{(row, i) => <StepRow row={row()} y={rowY(i)} plot={plot()} width={width()} clip={clip} px={perPx()} E={E()} t0={L().t0} pick={pick} />}</Index>
        <Show when={m().hidden}><text x="12" y={rowY(rows().length) + 11} class="axis">{many(m().hidden, 'short step')} left out; their time is in the row above them</text></Show>
        {/* the critical path as a line through the rows */}
        <g transform={`translate(${LEFT} 0)`} clip-path="url(#plot)" pointer-events="none">
          <For each={bars().slice(1)}>{(b, i) => { const q = bars()[i()], y0 = () => yOf(q), y1 = () => yOf(b), x = () => X(b.t0); return <Show when={y0() !== y1() && x() >= 0 && x() <= plot()}><line x1={x()} x2={x()} y1={y0()} y2={y1()} stroke={P().ink} stroke-width="1.25" stroke-opacity=".55" /></Show>; }}</For>
          {/* a wait and the run that ended it: from the lanes above */}
          <For each={links()}>{b => <g stroke={colorOf(b.cause)} fill={colorOf(b.cause)} opacity={isOn(b) ? 1 : 0.55}><path d={`M${X(b.t1) - 1} 0V${yOf(b) - 9}`} fill="none" stroke-width={isOn(b) ? 2 : 1.25} stroke-dasharray={isOn(b) ? '' : '3 3'} /><path d={`M${X(b.t1) - 1} ${yOf(b) - 6}l-3.5 -6h7z`} stroke="none" /></g>}</For>
        </g>
        <Shades h={H()} />
      </svg>
    </div>
    <div class="reqkey line1"><For each={GROUPS}>{g => <span><i class="dot" style={{ background: P()[g] }} />{GROUP_TEXT[g]}</span>}</For><span><svg class="dot" width="8" height="8"><rect width="8" height="8" fill={P().blocked} /><rect width="8" height="8" fill="url(#est)" /></svg>Estimated time or place</span><span><i class="dot pale" />Open, not on the path</span><span class="sub cut">Drag to zoom. Arrow keys step through the blocks.</span></div>
    <Story L={L()} pick={pick} on={isOn} rowOf={b => m().rowOf(b.seg)} who={who} about={about} />
  </div>;
}

/** The ledger as a table: each line is a part of the elapsed time, in order, and the lines sum to it. It has a place of its own, so the tree above never moves it. */
function Story(p: { L: ReturnType<typeof a.ledger>; pick: (t0: number, t1: number) => void; on: (b: Block) => boolean; rowOf: (b: Block) => Row; who: (b: Block) => string; about: (b: Block) => string }) {
  let el!: HTMLElement; const E = () => p.L.t1 - p.L.t0 || 1, list = createMemo(() => { let min = E() * 0.005, l = blocks(p.L, min); while (l.length > 150) l = blocks(p.L, min *= 1.7); return l; }), max = () => Math.max(...list().map(b => b.t1 - b.t0));
  createEffect(on(() => p.L, () => { el.scrollTop = 0; }, { defer: true }));
  createEffect(on(() => at('s'), () => queueMicrotask(() => el.querySelector('.st.on')?.scrollIntoView({ block: 'nearest' }))));
  return <section class="story" ref={el}><div class="kh"><span class="r">At</span><span class="r">For</span><span /><span>It was in</span><span>Because of</span><span>In</span><span>Step</span></div>
    <For each={list()}>{b => { const row = p.rowOf(b), f = () => row.place >= 0 ? data.rec.frames[row.place] : undefined, says = () => { const t = p.who(b); return f() && b.root < 0 && t === fnText(row.place) ? '' : t; }; return <button class="row st" classList={{ on: p.on(b) }} aria-pressed={p.on(b)} onPointerMove={e => mixed(b) && tip(e, () => <><b>In this time <span class="right">{ms(b.t1 - b.t0)}</span></b><Parts totals={b.totals} /></>, 260)} onPointerLeave={() => mixed(b) && hideTip()} onClick={() => p.pick(b.t0, b.t1)} onDblClick={() => { const r = b.root >= 0 && b.root !== p.L.root ? b.root : b.at; if (r !== p.L.root) openRoot(r); }}>
      <span class="num r sub">{ms(b.t0 - p.L.t0)}</span><span class="num r"><Show when={p.about(b)}><i class="mark">~</i></Show>{ms(b.t1 - b.t0)}</span><span class="stbar"><Show when={mixed(b)} fallback={<i style={{ width: `${Math.max(1, (b.t1 - b.t0) / max() * 100)}%`, background: colorOf(b.cause) }} />}><For each={ordered(b.totals)}>{c => <i style={{ width: `${b.totals[c]! / max() * 100}%`, background: colorOf(c), 'border-radius': 0 }} />}</For></Show></span>
      <span class="cut">{CAUSE_TEXT[b.cause]}</span><span class="cut">{says()}<Show when={hidden(b.seg)}>{h => <span>{says() ? '; ' : ''}up to {ms(h().stall)} of it behind {nameOf(h().root)}</span>}</Show></span><span class="cut sub">{b.at === p.L.root ? '' : nameOf(b.at)}</span><span class="cut mono">{row.kind === 'wait' && f() ? fnName(row.place) : row.label || row.sub}<Show when={f()}> <span class="sub">{beside(row.place)}</span></Show></span></button>; }}</For></section>;
}

function StepRow(p: { row: Row; y: number; plot: number; width: number; clip: (t0: number, t1: number) => { x: number; w: number } | undefined; px: number; E: number; t0: number; pick: (a: number, b: number) => void }) {
  const w = () => p.row, child = () => w().kind === 'child', off = () => w().onUs < p.E * 0.002 && w().kind !== 'root' && !w().open_, x = () => 12 + Math.min(w().depth, 10) * 14;
  const place = () => w().place >= 0 ? data.rec.frames[w().place] : undefined;
  const name = () => w().label || w().sub, extra = () => `${w().label ? w().sub : ''}${w().times > 1 ? ` ×${count(w().times)}` : ''}`.trim();
  const room = () => LEFT - x() - 10, cut = () => { const n = Math.floor(room() / 7); return clipMid(name(), n); };
  const left = () => { const n = Math.floor((room() - cut().length * 7 - 8) / 5.9); return extra() && n > 4 ? extra().length > n ? extra().slice(0, n - 1) + '…' : extra() : ''; };
  const childBlocks = createMemo(() => child() ? blocks(a.ledger(w().child!), p.px * 3) : []), when = () => w().kind === 'wait' ? moments(w().node) : undefined;
  const call = () => { const d = w().kind === 'wait' ? data.rec.nodes[w().node]?.io?.detail ?? '' : ''; return d !== w().label && d.length < 600 ? d : d === w().label ? '' : `${d.slice(0, 600)}…`; };
  const about = () => <><b class="wrap">{w().label || w().sub} <span class="right">{ms(w().t1 - w().t0)}</span></b><Show when={w().label}><div class="sub mono wrap">{w().sub}{w().kind === 'fn' || !place() ? '' : ` at ${fnText(w().place)}`}</div></Show><Show when={call()}><div class="mono wrap">{call()}</div></Show>
    <Show when={when()}>{m => <div class="kv"><span>Started</span><span>{ms(m().start - p.t0)}</span><span>Ready</span><span>{m().est || m().hi - m().lo > 500 ? 'about ' : ''}{ms(m().hi - p.t0)}</span><span>Its code ran</span><span>{ms(m().ran - p.t0)}</span></div>}</Show>
    <div>{off() ? w().slack > 0 ? `Not on the path: it could take ${ms(w().slack)} more at no cost.` : 'Not on the path.' : `${ms(w().onUs)} of it is on the path.`}{w().times > 1 ? ` ${w().times} times; these are of the first.` : ''}</div><Show when={child()}><div class="sub">Click opens #{w().child}.</div></Show></>;
  const click = () => { hideTip(); if (child()) openRoot(w().child!); else if (w().path.length) { const l = w().path.reduce((x, y) => y.t1 - y.t0 > x.t1 - x.t0 ? y : x); p.pick(l.t0, l.t1); } else p.pick(w().t0, w().t1); };
  const mid = () => p.y + ROW / 2, Hatched = (q: { x: number; w: number; y: number; h: number }) => <rect x={q.x} width={q.w} y={q.y} height={q.h} fill="url(#est)" />;
  /** The parts on the path that are wide enough to see. */
  const thin = () => w().kind === 'root' ? 5 : 8, boxes = createMemo(() => w().path.flatMap(o => { const c = (o.t1 - o.t0) / p.px > 0.15 && p.clip(o.t0, o.t1); return c ? [{ x: c.x, w: c.w, cause: o.cause, est: o.est }] : []; }));
  return <g classList={{ off: off() }}>
    <rect class="rowhit" x="0" y={p.y} width={p.width} height={ROW} onPointerMove={e => e.buttons === 0 && tip(e, about, 320)} onPointerLeave={hideTip} onClick={click} />
    <g pointer-events="none">
      <text x={x()} y={mid()} class="lab" classList={{ strong: w().kind === 'root' || child(), mono: w().kind === 'fn' }} dominant-baseline="middle">{cut()}<Show when={left()}><tspan class="dim" dx="6">{left()}</tspan></Show></text>
      <text x={LEFT + p.plot + PATH} y={mid()} class="lab num" text-anchor="end" dominant-baseline="middle">{off() ? (w().slack > 0 ? `${ms(w().slack)} spare` : '–') : ms(w().onUs)}</text>
    </g>
    <g transform={`translate(${LEFT} 0)`} clip-path="url(#plot)" pointer-events="none">
      <Index each={w().kind === 'span' || w().kind === 'root' || child() ? [] : w().open}>{o => <Show when={p.clip(o()[0], o()[1])}>{c => <rect x={c().x} width={c().w} y={mid() - 5} height={10} fill={P().wait} rx={c().w > 4 ? 2 : 0} />}</Show>}</Index>
      <Show when={w().slack > 0 && off() && p.clip(w().t1, w().t1 + w().slack)}>{c => <path d={`M${c().x} ${mid()}h${c().w}m0 -4v8`} stroke={P().faint} fill="none" stroke-dasharray="2 2" />}</Show>
      <For each={childBlocks()}>{b => <Show when={p.clip(b.t0, b.t1)}>{c => <><rect x={c().x} width={Math.max(0.75, c().w - (c().w > 4 ? 1 : 0))} y={mid() - 8} height={16} fill={colorOf(b.cause)} opacity={off() ? 0.8 : 0.32} rx={c().w > 5 ? 2 : 0} /></>}</Show>}</For>
      <For each={w().late}>{o => <Show when={p.clip(o.t0, o.t1)}>{c => <><rect x={c().x} width={c().w} y={mid() - 5} height={10} fill={P().blocked} fill-opacity=".45" /><Show when={o.est}><Hatched x={c().x} w={c().w} y={mid() - 5} h={10} /></Show></>}</Show>}</For>
      <Index each={w().runs}>{o => <Show when={p.clip(o()[0], o()[1])}>{c => w().kind === 'span' ? <rect x={c().x} width={Math.max(2, c().w)} y={mid() - 5} height={10} fill="none" stroke={P().work} rx="2" /> : <rect x={c().x} width={c().w} y={mid() - 5} height={10} fill={P().busy} />}</Show>}</Index>
      <Index each={boxes()}>{b => <rect x={b().x} width={b().w} y={mid() - thin()} height={thin() * 2} fill={colorOf(b().cause)} rx={b().w > 5 ? 2 : 0} />}</Index>
      <Index each={boxes().filter(b => b.est)}>{b => <Hatched x={b().x} w={b().w} y={mid() - thin()} h={thin() * 2} />}</Index>
    </g>
  </g>;
}
export const Chevron = (p: { d: 'left' | 'right' | 'down' }) => <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d={p.d === 'left' ? 'M8.5 3.5 5 7l3.5 3.5' : p.d === 'right' ? 'M5.5 3.5 9 7l-3.5 3.5' : 'M3.5 5.5 7 9l3.5-3.5'} /></svg>;
