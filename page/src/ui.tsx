/** Small shared parts. One floating layer for the whole page: a tip on a mark, or a card on a link. */
import { createEffect, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { a, beside, blamed, noun, count, data, elapsed, fileOf, fnName, isOwn, linesAt, ms, ordered, pct, sum, threadName, type Cause, type Totals } from './data.ts';
import { CAUSE_TEXT } from '../../src/engine/index.ts';
import { colorOf, GROUP_OF, theme } from './look.ts';
import { go } from './state.ts';
import type { Id } from '../../src/recording.ts';

/* ---------- floating layer ---------- */
type Float = { x: number; y: number; /** A card can be entered. */ card?: DOMRect; w: number; body: () => JSX.Element };
const [float, setFloat] = createSignal<Float>();
let timer = 0;
export const hideTip = () => { clearTimeout(timer); setFloat(undefined); };
export const tip = (e: { clientX: number; clientY: number }, body: () => JSX.Element, w = 260) => { clearTimeout(timer); setFloat({ x: e.clientX, y: e.clientY, w, body }); };
const later = (f: () => void, wait: number) => { clearTimeout(timer); timer = window.setTimeout(f, wait); };
/** Props for an element with a card. It opens after the pointer rests, and at once when another card is open. */
export const card = (body: () => JSX.Element, w = 400) => ({
  onPointerEnter: (e: PointerEvent) => { const el = e.currentTarget as HTMLElement; later(() => el.isConnected && setFloat({ x: 0, y: 0, card: el.getBoundingClientRect(), w, body }), float()?.card ? 60 : 420); },
  onPointerLeave: () => later(() => setFloat(undefined), 150),
});
export function FloatLayer() {
  let el: HTMLDivElement | undefined;
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  createEffect(() => { if (float()) queueMicrotask(() => el && setSize({ w: el.offsetWidth, h: el.offsetHeight })); });
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && float()) { hideTip(); e.stopImmediatePropagation(); } };
  addEventListener('keydown', key, true); addEventListener('scroll', hideTip, true); addEventListener('pointerdown', e => { if (!el?.contains(e.target as Node)) hideTip(); }, true);
  onCleanup(() => removeEventListener('keydown', key, true));
  const pos = () => {
    const f = float()!, { h } = size(), w = f.w, W = innerWidth, H = innerHeight;
    if (f.card) { const r = f.card, below = r.bottom + 6 + h < H - 8; return { left: `${Math.max(8, Math.min(r.left, W - w - 8))}px`, top: `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - h)}px` }; }
    return { left: `${f.x + 14 + w < W - 8 ? f.x + 14 : Math.max(8, f.x - 14 - w)}px`, top: `${f.y + 16 + h < H - 8 ? f.y + 16 : Math.max(8, f.y - 12 - h)}px` };
  };
  return <Portal><Show when={float()}>{f => <div ref={el} class="float" classList={{ enter: !!f().card }} style={{ width: `${f().w}px`, ...pos() }} onPointerEnter={() => f().card && clearTimeout(timer)} onPointerLeave={() => f().card && later(() => setFloat(undefined), 150)}>{f().body()}</div>}</Show></Portal>;
}

/* ---------- numbers ---------- */
const MARK = { measured: '', inferred: '~', bound: '≤', none: '?' };
const MARK_TEXT = { measured: 'Measured.', inferred: 'Inferred, not measured.', bound: 'A bound: at most this much.', none: 'Not known.' };
/** A time with a quiet mark of how it is known. */
export function Num(p: { us: number; known?: keyof typeof MARK; why?: string; class?: string }) {
  const m = () => MARK[p.known ?? 'measured'];
  return <span class={`num ${p.class ?? ''}`} onPointerMove={e => m() && tip(e, () => <><b>{MARK_TEXT[p.known!]}</b><div>{p.why}</div></>)} onPointerLeave={() => m() && hideTip()}><Show when={m()}><i class="mark">{m()}</i></Show>{ms(p.us)}</span>;
}

/* ---------- causes ---------- */
export const Dot = (p: { c?: Cause; color?: string }) => <i class="dot" style={{ background: p.color ?? colorOf(p.c!) }} />;
/** A bar of causes. `of` is the length of the whole bar when it is longer than the causes. */
export function CauseBar(p: { totals: Totals; of?: number; h?: number; per?: string; /** Own code that ran off its thread: drawn hollow. */ away?: number; onPick?: (c: Cause) => void; on?: Cause }) {
  const all = () => sum(p.totals), whole = () => p.of ?? all();
  const list = () => ordered(p.totals).filter(c => p.totals[c]! / whole() > 0.002);
  const off = () => Math.min(p.away ?? 0, p.totals.run ?? 0) / whole() > 0.002 ? Math.min(p.away!, p.totals.run!) : 0;
  return <div class="cbar" style={{ height: `${p.h ?? 12}px` }}>
    <Show when={off()}><span class="offloop" style={{ width: `${off() / whole() * 100}%`, '--offloop': colorOf('run') }} onPointerMove={e => tip(e, () => <><b>Own code, off the thread <span class="right">{ms(off())}</span></b><div>It is time of this {noun(1)}, but other code can run.</div></>, 240)} onPointerLeave={hideTip} /></Show>
    <For each={list()}>{c => <Show when={c !== 'run' || p.totals[c]! - off() > whole() * 0.002}><span style={{ width: `${(p.totals[c]! - (c === 'run' ? off() : 0)) / whole() * 100}%`, background: colorOf(c), opacity: p.on && p.on !== c ? 0.3 : 1 }} classList={{ hatch: GROUP_OF[c] === 'blocked' }}
      onPointerMove={e => tip(e, () => <><b><Dot c={c} />{CAUSE_TEXT[c]}</b><div class="kv"><span>{ms(p.totals[c]!)}{p.per ?? ''}</span><span>{pct(p.totals[c]! / all())}</span></div></>, 210)} onPointerLeave={hideTip} /></Show>}</For>
  </div>;
}
/** Rows: cause, time, share. */
export function CauseTable(p: { totals: Totals; known?: Partial<Record<Cause, 'measured' | 'inferred' | 'bound' | 'none'>>; onPick?: (c: Cause) => void }) {
  const all = () => sum(p.totals) || 1, least = () => ordered(p.totals).filter(c => p.totals[c]! / all() < 0.004), list = () => ordered(p.totals).filter(c => p.totals[c]! / all() >= 0.004).sort((x, y) => p.totals[y]! - p.totals[x]!);
  return <div class="ctable">
    <For each={list()}>{c => <div class="crow"><Dot c={c} /><span>{CAUSE_TEXT[c]}</span><Num us={p.totals[c]!} known={p.known?.[c]} why="Part of this time is not measured directly. Select the block to see which part." /><span class="num sub">{pct(p.totals[c]! / all())}</span></div>}</For>
    <Show when={least().length}><div class="crow sub"><i class="dot none" /><span>{least().length === 1 ? CAUSE_TEXT[least()[0]] : `${least().length} smaller causes`}</span><span class="num">{ms(least().reduce((s, c) => s + p.totals[c]!, 0))}</span><span class="num">{pct(least().reduce((s, c) => s + p.totals[c]!, 0) / all())}</span></div></Show>
    <div class="crow total"><i class="dot none" /><span>Total</span><span class="num">{ms(sum(p.totals))}</span><span class="num sub">100%</span></div>
  </div>;
}

/** What a stretch of many short pieces was made of. */
export const Parts = (p: { totals: Totals }) => <div class="kv"><For each={(Object.entries(p.totals) as [Cause, number][]).sort((x, y) => y[1] - x[1]).slice(0, 5)}>{([c, us]) => <><span><Dot c={c} />{CAUSE_TEXT[c]}</span><span>{ms(us)}</span></>}</For></div>;

export const Cross = () => <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-label="Remove"><path d="M3 3l6 6M9 3l-6 6" /></svg>;

/* ---------- entities ---------- */
export const openRoot = (i: Id, more: Parameters<typeof go>[0] = {}) => { hideTip(); go({ v: 'request', r: i, s: undefined, z: undefined, ...more }); };
/** A path loses its middle, other text its end. */
export const clipMid = (t: string, n: number) => t.length <= n ? t : n > 12 && t.includes('/') ? `${t.slice(0, Math.floor(n * 0.4))}…${t.slice(t.length - Math.ceil(n * 0.6) + 1)}` : `${t.slice(0, Math.max(1, n - 1))}…`;
export function RootCard(p: { i: Id }) {
  const r = () => data.rec.roots[p.i], L = () => a.ledger(p.i);
  const who = () => { const m = new Map<Id, number>(); for (const s of L().segs) { const b = blamed(s); if (b >= 0 && b !== p.i) m.set(b, (m.get(b) ?? 0) + s.t1 - s.t0); } return [...m].sort((x, y) => y[1] - x[1]).slice(0, 3); };
  return <div class="rcard">
    <div class="sub">at {ms(r().t0)} · {threadName(threadOf(p.i))}</div>
    <b>{r().name} <span class="sub">#{p.i}</span> <span class="right">{ms(elapsed(p.i))}</span></b>
    <CauseBar totals={L().totals} h={14} />
    <div class="ctable"><For each={ordered(L().totals).sort((x, y) => L().totals[y]! - L().totals[x]!).slice(0, 4)}>{c => <div class="crow"><Dot c={c} /><span>{CAUSE_TEXT[c]}</span><span class="num">{ms(L().totals[c]!)}</span><span class="num sub">{pct(L().totals[c]! / sum(L().totals))}</span></div>}</For></div>
    <Show when={who().length}><div class="sub">Waited longest for <For each={who()}>{([w, us], i) => <>{i() ? ', ' : ''}{data.rec.roots[w].name} #{w} ({ms(us)})</>}</For></div></Show>
    <div class="sub wrap"><For each={Object.entries(r().attrs)}>{([k, v], i) => <>{i() ? ' · ' : ''}{k} {String(v)}</>}</For></div>
  </div>;
}
export const threadOf = (i: Id) => { const g = a.graph, n = data.rec.roots[i].first; return n >= 0 && g.nrAt[n] < g.nrAt[n + 1] ? data.rec.runs[g.nr[g.nrAt[n]]].thread : -1; };
/** A request by name, with its card. A click opens it. */
export function RootLink(p: { i: Id; short?: boolean; more?: Parameters<typeof go>[0] }) {
  return <Show when={p.i >= 0} fallback={<span class="sub">code of no {data.rec.roots.some(r => r.kind === 'http') ? 'request' : 'root'}</span>}>
    <button class="link" {...card(() => <RootCard i={p.i} />)} onClick={e => { e.stopPropagation(); openRoot(p.i, p.more); }}>{p.short ? '' : data.rec.roots[p.i].name + ' '}<span class="num">#{p.i}</span></button>
  </Show>;
}
/** A row of the list "requests": name, a bar on a shared scale, the time. */
export function RootRow(p: { i: Id; max: number; value?: number; label?: string; more?: Parameters<typeof go>[0] }) {
  return <button class="row rootrow" {...card(() => <RootCard i={p.i} />)} onClick={() => openRoot(p.i, p.more)}>
    <span class="name"><span class="cut">{p.label ?? data.rec.roots[p.i].name}</span><span class="sub num">#{p.i}</span></span>
    <CauseBar totals={a.ledger(p.i).totals} of={p.max} h={10} /><span class="num">{ms(p.value ?? elapsed(p.i))}</span>
  </button>;
}
export function Place(p: { f: Id; bare?: boolean }) {
  const f = () => data.rec.frames[p.f];
  return <Show when={f()}><button class="link code" {...card(() => <><div class="sub mono wrap">{f().file}:{f().line}</div><b class="mono">{fnName(p.f)}</b><Code f={p.f} around={3} /></>, 520)} onClick={e => { e.stopPropagation(); hideTip(); go({ s: `n:${p.f}` }); }}><Show when={!p.bare}>{fnName(p.f)} </Show><span class={p.bare ? '' : 'sub'}>{p.bare ? `${fileOf(f())}${f().line > 0 ? `:${f().line}` : ''}` : beside(p.f)}</span></button></Show>;
}
/** The lines around a place, with the line marked. */
export function Code(p: { f: Id; around?: number }) {
  const f = () => data.rec.frames[p.f], s = () => linesAt(f(), p.around);
  return <Show when={!data.changed.includes(f().file)} fallback={<p class="sub">{fileOf(f())} changed after the recording, so its lines do not match. Record again to see them.</p>}><Show when={s()} fallback={<p class="sub">{isOwn(f()) ? 'The source was not there when the page was written.' : 'Library or runtime code. The page keeps only the lines of your own code.'}</p>}>{s => <pre class="lines"><For each={s().lines}>{(t, i) => <div classList={{ at: s().from + i() === f().line }}><i>{s().from + i()}</i><span>{t || ' '}</span></div>}</For></pre>}</Show></Show>;
}

/* ---------- parts of a page ---------- */
export const Head = (p: { t: string; n?: number | string; sub?: JSX.Element; children?: JSX.Element }) => <div class="head"><h2>{p.t}<Show when={p.n !== undefined}> <span class="n">{typeof p.n === 'number' ? count(p.n) : p.n}</span></Show></h2><Show when={p.sub}><span class="sub">{p.sub}</span></Show>{p.children}</div>;
export function Seg<T extends string>(p: { of: [T, string][]; on: T; pick: (v: T) => void }) {
  return <div class="segs" role="radiogroup"><For each={p.of}>{([v, t]) => <button class="seg" classList={{ on: p.on === v }} role="radio" aria-checked={p.on === v} onClick={() => p.pick(v)}>{t}</button>}</For></div>;
}
/** Shows the first `most`; one button shows the rest and stays where the list ends. */
export function Some<T>(p: { of: T[]; most?: number; word?: string; children: (x: T, i: () => number) => JSX.Element }) {
  const [all, setAll] = createSignal(false), most = () => p.most ?? 8;
  return <><For each={all() ? p.of.slice(0, 200) : p.of.slice(0, most())}>{(x, i) => p.children(x, i)}</For>
    <Show when={p.of.length > most()}><button class="btn quiet more" onClick={() => setAll(!all())}>{all() ? 'Show fewer' : `Show ${count(Math.min(p.of.length, 200) - most())} more${p.word ? ` ${p.word}` : ''}${p.of.length > 200 ? ` of ${count(p.of.length)}` : ''}`}</button></Show></>;
}
export function Copy(p: { text: () => string; label: string }) {
  const [done, setDone] = createSignal(false);
  const run = async () => { try { await navigator.clipboard.writeText(p.text()); } catch { const t = document.createElement('textarea'); t.value = p.text(); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); } setDone(true); setTimeout(() => setDone(false), 1400); };
  return <button class="btn" classList={{ done: done() }} onClick={run}><span class="swap"><span>{p.label}</span><span>Copied</span></span></button>;
}

/** A canvas that follows its width, the screen's pixels and the theme. `draw` runs again when a signal it reads changes. */
export function Canvas(p: { h: number; draw: (c: CanvasRenderingContext2D, w: number, h: number) => void; label: string; class?: string; ref?: (el: HTMLCanvasElement) => void } & Pick<JSX.HTMLAttributes<HTMLCanvasElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerLeave' | 'onDblClick'> & { /** Keys for what the pointer does here. It then takes the focus. */ keys?: (e: KeyboardEvent) => boolean; onBlur?: () => void }) {
  let el!: HTMLCanvasElement;
  const [w, setW] = createSignal(0);
  onMount(() => { const o = new ResizeObserver(() => setW(el.clientWidth)); o.observe(el); onCleanup(() => o.disconnect()); p.ref?.(el); });
  createEffect(() => {
    const width = w(), h = p.h, d = devicePixelRatio || 1; theme();
    if (!width) return;
    el.width = Math.round(width * d); el.height = Math.round(h * d);
    const c = el.getContext('2d')!; c.scale(d, d); c.clearRect(0, 0, width, h);
    c.font = '11px "Inter Variable", sans-serif'; c.textBaseline = 'middle';
    p.draw(c, width, h);
  });
  return <canvas ref={el} class={p.class} role={p.keys ? 'application' : 'img'} tabIndex={p.keys ? 0 : undefined} onKeyDown={e => { if (!e.metaKey && !e.ctrlKey && !e.altKey && p.keys?.(e)) { e.preventDefault(); e.stopPropagation(); } }} onBlur={() => p.onBlur?.()} aria-label={p.label} style={{ height: `${p.h}px` }} onPointerDown={p.onPointerDown} onPointerMove={p.onPointerMove} onPointerUp={p.onPointerUp} onPointerLeave={p.onPointerLeave} onDblClick={p.onDblClick} />;
}
/** Diagonal lines over a rectangle, for time that was ready but blocked. */
export function hatch(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) {
  c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); c.strokeStyle = color; c.lineWidth = 1.4; c.beginPath();
  for (let k = Math.floor((x - h) / 5) * 5; k < x + w; k += 5) { c.moveTo(k, y + h); c.lineTo(k + h, y); }
  c.stroke(); c.restore();
}
/** Round steps for a time axis from a to b, about `n` of them. */
export function ticks(a: number, b: number, n: number): number[] {
  const raw = (b - a) / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw || 1)), step = [1, 2, 5, 10].map(k => k * p).find(s => s >= raw) ?? raw;
  const out: number[] = []; for (let t = Math.ceil(a / step) * step; t <= b + step * 1e-6; t += step) out.push(t); return out;
}
