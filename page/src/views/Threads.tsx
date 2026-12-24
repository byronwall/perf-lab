import { createMemo, createSignal, For, Show } from 'solid-js';
import { a, count, data, many, ms, noun, once, pct, S, slowest, elapsed, threadName } from '../data.ts';
import { colorOf, inkOn, P } from '../look.ts';
import { at, go, pair, range } from '../state.ts';
import { Canvas, hideTip, Head, openRoot, RootRow, Some, ticks, tip } from '../ui.tsx';
import { Flame, FlameFrames, FlameKey, weigh } from '../flame.tsx';
import { bareName, byRequest, runs, whoRan } from '../events.ts';
import { useWidth } from './Code.tsx';
import { lane, loose, type Bar } from '../request.ts';
import type { Id } from '../../../src/recording.ts';

export const usedThreads = () => data.rec.threads.map((_, i) => i).filter(i => a.graph.trAt[i] < a.graph.trAt[i + 1]);
/** Colors for kinds: the kinds that ran the most get a hue. */
const hues = once(() => { const us = new Map<string, number>(); for (const r of data.rec.runs) { const i = data.rec.nodes[r.node].root; if (i >= 0) us.set(data.rec.roots[i].name, (us.get(data.rec.roots[i].name) ?? 0) + r.t1 - r.t0); } return [...us].sort((x, y) => y[1] - x[1]).slice(0, 5).map(x => x[0]); });
export const kindColor = (root: Id) => { const p = P(); if (root < 0) return p.wait; const k = hues().indexOf(data.rec.roots[root].name); return k < 0 ? p.other : p.kinds[k]; };

/** How many roots were ready and could not run, over time, for each thread or for one resource. `n`: the mean count. `up`: the most that
 *  it can be. They differ where the ledger adds up many short waits: their time is spread evenly over the span in which they lay. */
export type Steps = { t: Float64Array; n: Float64Array; up: Int32Array; max: number };
export function queue(is: (s: ReturnType<typeof a.ledger>['segs'][number]) => boolean, ids?: Iterable<Id>): Steps {
  const ev: [number, number, number][] = [], put = (x: number, y: number, w: number, k: number) => { if (y > x) ev.push([x, w, k], [y, -w, -k]); };
  for (const L of ids ? Array.from(ids, i => a.ledger(i)) : a.ledgers()) {
    // One root counts once at a time: its waits joined, in `wide`. Those of a span weigh as much as they last.
    const wide: (readonly [number, number])[] = []; let t0 = -1, t1 = -1, w: readonly [number, number] | undefined, us = 0;
    for (const s of L.segs) {
      if (!is(s)) continue;
      if (loose(s)) { wide.push(s.span!); if (w && w[0] === s.span![0] && w[1] === s.span![1]) us += s.t1 - s.t0; else { if (w) put(w[0], w[1], Math.min(1, us / (w[1] - w[0])), 0); w = s.span; us = s.t1 - s.t0; } }
      else if (t1 >= 0 && s.t0 - t1 <= 20) t1 = s.t1; else { if (t1 > t0) { put(t0, t1, 1, 0); wide.push([t0, t1]); } t0 = s.t0; t1 = s.t1; }
    }
    if (w) put(w[0], w[1], Math.min(1, us / (w[1] - w[0])), 0); if (t1 > t0) { put(t0, t1, 1, 0); wide.push([t0, t1]); }
    let a0 = -1, a1 = -1; for (const [x, y] of wide.sort((p, q) => p[0] - q[0])) if (x <= a1) a1 = Math.max(a1, y); else { put(a0, a1, 0, 1); a0 = x; a1 = y; } put(a0, a1, 0, 1);
  }
  ev.sort((x, y) => x[0] - y[0] || x[2] - y[2]);
  const t = new Float64Array(ev.length), n = new Float64Array(ev.length), up = new Int32Array(ev.length); let c = 0, k = 0, max = 0;
  ev.forEach((e, i) => { t[i] = e[0]; c += e[1]; up[i] = k += e[2]; n[i] = Math.max(0, Math.min(k, c)); max = Math.max(max, k); });
  return { t, n, up, max };
}
const queues = once(() => data.rec.threads.map((_, th) => queue(s => (s.cause === 'queued' || s.cause === 'self') && s.thread === th)));
export const loopQueue = (th: Id) => queues()[th];
/** Draws steps in [t0, t1]: the mean of each pixel as a line and an area, and the highest as a pale area. */
export function drawSteps(c: CanvasRenderingContext2D, q: Steps, t0: number, t1: number, x: number, y: number, w: number, h: number, color: string) {
  const px = Math.max(1, Math.round(w)), mean = new Float64Array(px), top = new Float64Array(px), k = (t1 - t0) / px; let lo = 0, hi = q.t.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (q.t[m] <= t0) lo = m + 1; else hi = m; }
  for (let i = Math.max(0, lo - 1); i < q.t.length && q.t[i] < t1; i++) { if (!q.up[i]) continue; const p = Math.max(t0, q.t[i]), e = Math.min(t1, i + 1 < q.t.length ? q.t[i + 1] : t1); for (let b = Math.floor((p - t0) / k); b < px && t0 + b * k < e; b++) { mean[b] += q.n[i] * (Math.min(e, t0 + (b + 1) * k) - Math.max(p, t0 + b * k)) / k; top[b] = Math.max(top[b], q.up[i]); } }
  const s = (h - 2) / Math.max(1, q.max); c.fillStyle = color;
  c.globalAlpha = 0.18; for (let b = 0; b < px; b++) if (top[b]) c.fillRect(x + b, y + h - top[b] * s, 1, top[b] * s);
  c.globalAlpha = 0.85; for (let b = 0; b < px; b++) if (mean[b]) c.fillRect(x + b, y + h - mean[b] * s, 1, mean[b] * s);
  c.globalAlpha = 1;
}

const L = 128, R = 14, LANE = 30, QUEUE = 44, GAP = 14, TOP = 22;
export default function Threads() {
  const list = usedThreads(), end = data.rec.meta.end || 1, H = TOP + list.length * (LANE + QUEUE + GAP), W = useWidth();
  const win = createMemo((): [number, number] => pair('z') ?? S.scope().range ?? [0, end]), chosen = createMemo(() => pair('q'));
  let w = 1000, el: HTMLCanvasElement; const x = (t: number) => L + (t - win()[0]) / (win()[1] - win()[0]) * (w - L - R), T = (px: number) => win()[0] + Math.max(0, Math.min(1, (px - L) / (w - L - R))) * (win()[1] - win()[0]);
  const [drag, setDrag] = createSignal<[number, number]>();
  const bars = createMemo(() => { const gap = (win()[1] - win()[0]) / Math.max(300, W.w() - L - R); return list.map(th => lane(th, win()[0], win()[1], gap)); });
  const draw = (c: CanvasRenderingContext2D, width: number) => {
    w = width; const p = P(), [t0, t1] = win(), kind = S.scope().kind;
    c.fillStyle = p.subtle; c.strokeStyle = p.grid; for (const t of ticks(t0, t1, (w - L) / 120)) { c.textAlign = x(t) < L + 20 ? 'left' : x(t) > w - 40 ? 'right' : 'center'; c.fillText(ms(t), x(t), 9); c.beginPath(); c.moveTo(x(t) + 0.5, TOP - 4); c.lineTo(x(t) + 0.5, H); c.stroke(); }
    const scale = (w - L - R) / (t1 - t0), at = (t: number) => L + (t - t0) * scale, colors = new Map<Id, string>(), fillOf = (r: Id) => { let v = colors.get(r); if (!v) colors.set(r, v = r < 0 ? p.busy : kindColor(r)); return v; };
    list.forEach((th, k) => {
      const y = TOP + k * (LANE + QUEUE + GAP), t = data.rec.threads[th], q = loopQueue(th);
      c.textAlign = 'left'; c.fillStyle = p.ink; c.font = '500 12px "Inter Variable", sans-serif'; c.fillText((threadName(th).endsWith(` ${t.pid}`) ? t.name : threadName(th)).slice(0, 16), 12, y + 10); c.font = '11px "Inter Variable", sans-serif'; c.fillStyle = p.subtle; c.fillText(`${t.runtime} ${t.pid}`, 12, y + 24); c.fillText(`up to ${q.max} wait`, 24, y + LANE + 14); c.fillStyle = p.blocked; c.fillRect(12, y + LANE + 10, 8, 8);
      c.fillStyle = p.grid; c.fillRect(L, y, w - L - R, LANE);
      for (const b of bars()[k]) { const px = at(b.t0), pw = Math.max(0.6, at(b.t1) - px), fill = fillOf(b.root), dim = kind !== undefined && (b.root < 0 || data.rec.roots[b.root].name !== kind); c.globalAlpha = dim ? 0.18 : 1; c.fillStyle = fill; c.fillRect(px, y + 1, pw > 3 ? pw - 0.6 : pw, LANE - 2); if (pw > 58 && !dim) { c.fillStyle = inkOn(fill); const text = b.root < 0 ? 'no request' : `${data.rec.roots[b.root].name} #${b.root}`; if (text.length * 6 < pw - 8) c.fillText(text, px + 5, y + LANE / 2 + 0.5); } }
      c.globalAlpha = 1;
      for (let j = a.graph.tpAt[th]; j < a.graph.tpAt[th + 1]; j++) { const g = data.rec.pauses[j]; if (g.t1 < t0 || g.t0 > t1) continue; c.fillStyle = colorOf('gc'); c.fillRect(x(g.t0), y + LANE - 4, Math.max(1, x(g.t1) - x(g.t0)), 3); }
      drawSteps(c, q, t0, t1, L, y + LANE + 2, w - L - R, QUEUE, p.blocked);
      c.strokeStyle = p.line; c.beginPath(); c.moveTo(L, y + LANE + 2 + QUEUE + 0.5); c.lineTo(w - R, y + LANE + 2 + QUEUE + 0.5); c.stroke();
    });
    const s = drag() ?? chosen(); if (s) { const x0 = Math.max(L, x(s[0])), x1 = Math.min(w - R, x(s[1])); if (x1 > x0) { c.fillStyle = p.accent; c.globalAlpha = 0.12; c.fillRect(x0, TOP - 4, x1 - x0, H); c.globalAlpha = 1; c.strokeStyle = p.accent; c.strokeRect(x0 + 0.5, TOP - 4, x1 - x0, H); } }
  };
  const pos = (e: MouseEvent) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const hit = (px: number, py: number): { k: number; b?: Bar; low: boolean } | undefined => { const k = Math.floor((py - TOP) / (LANE + QUEUE + GAP)); if (k < 0 || k >= list.length || px < L) return undefined; const y = py - TOP - k * (LANE + QUEUE + GAP), t = T(px), slop = (win()[1] - win()[0]) / (w - L - R) * 1.5; return { k, low: y > LANE, b: y <= LANE ? bars()[k].find(b => b.t0 - slop <= t && b.t1 + slop >= t) : undefined }; };
  let from = -1;
  const move = (e: PointerEvent) => {
    const [px, py] = pos(e); if (from >= 0) { if (drag() || Math.abs(px - from) > 4) { hideTip(); setDrag([Math.min(T(from), T(px)), Math.max(T(from), T(px))]); } return; }
    const h = hit(px, py); if (h?.b) { const x0 = Math.max(L, x(h.b.t0)), next = { x: x0, y: TOP + h.k * (LANE + QUEUE + GAP), w: Math.max(3, Math.min(w - R, x(h.b.t1)) - x0) }; if (over()?.x !== next.x || over()?.y !== next.y) setOver(next); } else if (over()) setOver(undefined);
    el.style.cursor = h?.b && h.b.root >= 0 ? 'pointer' : 'crosshair';
    if (!h) return hideTip();
    if (h.b) { const b = h.b; tip(e, () => <><b>{b.root < 0 ? `Code of no ${noun(1)}` : `${data.rec.roots[b.root].name} #${b.root}`} <span class="right">{ms(b.us)}</span></b><div class="sub">at {ms(b.t0)}{b.root >= 0 ? `. The whole ${noun(1)} took ${ms(elapsed(b.root))}. Double-click opens it.` : ''}</div></>, 300); }
    else if (h.low) { const q = loopQueue(list[h.k]), t = T(px); let lo = 0, hi = q.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (q.t[m] <= t) lo = m + 1; else hi = m; } const n = lo ? q.n[lo - 1] : 0, up = lo ? q.up[lo - 1] : 0; tip(e, () => <><b>{up - n < 0.05 ? '' : 'Up to '}{many(up, noun(1))} waited</b><Show when={up - n >= 0.05}><div>Short waits, spread evenly: {n.toFixed(1)} at a time on average.</div></Show><div class="sub">at {ms(t)}: ready, but the thread ran something else.</div></>, 240); } else hideTip();
  };
  /** The outline of the bar under the pointer. */
  const [over, setOver] = createSignal<{ x: number; y: number; w: number }>();
  const up = () => { const d = drag(); from = -1; setDrag(undefined); if (d) go({ q: range(d[0], d[1]), s: undefined }); };
  const wheel = (e: WheelEvent) => { const side = Math.abs(e.deltaX) > Math.abs(e.deltaY); if (!side && !e.ctrlKey && !e.metaKey) return; e.preventDefault(); hideTip(); const [t0, t1] = win(), s = t1 - t0; let p: number, q: number; if (side) { const d = e.deltaX / (w - L - R) * s; p = t0 + d; q = t1 + d; } else { const c = T(pos(e)[0]), k = Math.exp(e.deltaY * 0.004); p = c - (c - t0) * k; q = c + (t1 - c) * k; } const len = Math.min(end, Math.max(200, q - p)); p = Math.max(0, Math.min(end - len, p)); go({ z: range(p, p + len) }, 'replace'); };
  /** Left and right move the window, + and - zoom. */
  const keys = (e: KeyboardEvent) => {
    const [t0, t1] = win(), s = t1 - t0, k = e.key === '+' || e.key === '=' ? 0.6 : e.key === '-' ? 1 / 0.6 : 1, d = e.key === 'ArrowRight' ? s * 0.2 : e.key === 'ArrowLeft' ? -s * 0.2 : 0; if (k === 1 && !d) return false;
    const len = Math.min(end, Math.max(200, s * k)), p = Math.max(0, Math.min(end - len, (t0 + t1) / 2 + d - len / 2)); go({ z: range(p, p + len) }, 'replace'); return true;
  };
  const flameWin = () => chosen() ?? win(), ws = createMemo(() => weigh(flameWin()));
  const long = createMemo(() => { const [t0, t1] = flameWin(); return runs().filter(e => e.t1 > t0 && e.t0 < t1); });
  const legend = createMemo(() => [...hues()]);
  return <div class="threads" ref={W.ref}>
    <div class="reqkey top"><div class="keys"><For each={legend()}>{(k, i) => <span><i class="dot" style={{ background: P().kinds[i()] }} />{k}</span>}</For><Show when={S.kinds().some(k => !hues().includes(k.name))}><span><i class="dot" style={{ background: P().other }} />Other kinds</span></Show><span><i class="dot" style={{ background: P().busy }} />No {noun(1)}</span><span><i class="dot" style={{ background: colorOf('gc') }} />Garbage collection</span></div><button class="btn" disabled={!chosen()} onClick={() => go({ z: at('q'), q: undefined })}>Zoom to selection</button><button class="btn" disabled={!at('z') && !at('q')} onClick={() => go({ z: undefined, q: undefined })}>Fit</button></div>
    <div class="lanebox"><Canvas h={H} draw={draw} label="What each thread ran. Left and right move, plus and minus zoom." class="lanes" keys={keys} ref={c => { el = c; c.addEventListener('wheel', wheel, { passive: false }); }} onPointerDown={e => { if (e.button || pos(e)[0] < L) return; from = pos(e)[0]; el.setPointerCapture(e.pointerId); }} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { hideTip(); setOver(undefined); }} onDblClick={e => { const h = hit(...pos(e) as [number, number]); if (h?.b && h.b.root >= 0) openRoot(h.b.root); }} /><Show when={!drag() && over()}>{o => <i class="outline" style={{ left: `${o().x - 1}px`, top: `${o().y}px`, width: `${o().w + 2}px`, height: `${LANE}px` }} />}</Show></div>
    <div class="pad"><Head t="What ran" sub={`${ms(flameWin()[0])} to ${ms(flameWin()[1])}${chosen() ? ', the selection' : ', all that is shown'}. Drag on the lanes to choose a range; Ctrl or ⌘ and wheel zooms.`}><span class="grow" /><FlameFrames /></Head><Flame ws={ws()} mode="all" width={Math.max(300, W.w() - 24)} /><FlameKey />
      <Show when={long().length}><div class="longest"><Head t="The runs that made the longest queues here" n={long().length} sub="the time that others waited, added up" /><Some of={long()} most={6} word="runs">{e => <button class="row lrun" onClick={() => go({ v: 'who', s: `b:${e.i}`, p: undefined })}><span class="cut"><span classList={{ mono: !byRequest(e) }}>{bareName(e)}</span> <span class="sub">{whoRan(e)}</span></span><span class="num r sub">at {ms(e.t0)}</span><span class="num r">{ms(e.t1 - e.t0)}</span><span class="gainbar"><i style={{ width: `${e.waited / long()[0].waited * 100}%`, background: colorOf('queued') }} /></span><span class="num r strong">{ms(e.waited)}</span></button>}</Some></div></Show></div>
  </div>;
}

/** The inspector for the range on screen. */
export function RangeInfo() {
  const win = createMemo(() => pair('q') ?? pair('z') ?? S.scope().range ?? [0, data.rec.meta.end] as [number, number]);
  const facts = createMemo(() => usedThreads().map(th => { const [t0, t1] = win(), by = new Map<string, number>(); let us = 0; for (const b of lane(th, t0, t1, 0)) { us += b.us; const k = b.root < 0 ? `Code of no ${noun(1)}` : data.rec.roots[b.root].name; by.set(k, (by.get(k) ?? 0) + b.us); } const q = loopQueue(th); let wait = 0, top = 0; for (let i = 0; i < q.t.length; i++) { const x = Math.max(t0, q.t[i]), y = Math.min(t1, q.t[i + 1] ?? q.t[i]); if (y > x) { wait += (y - x) * q.n[i]; top = Math.max(top, q.up[i]); } } return { th, us, share: us / (t1 - t0 || 1), by: [...by].sort((x, y) => y[1] - x[1]), wait, top }; }));
  const inside = createMemo(() => slowest(S.scope().ids.filter(i => { const r = data.rec.roots[i]; return r.t0 <= win()[1] && (r.t1 < 0 ? data.rec.meta.end : r.t1) >= win()[0]; }))), worst = () => facts().reduce((x, y) => y.wait > x.wait ? y : x, facts()[0]);
  /** Only those that waited for that thread, in that time. */
  const waited = createMemo(() => { const [t0, t1] = win(), th = worst()?.th; let n = 0; for (const L of a.ledgers()) if (L.t1 > t0 && L.t0 < t1 && L.segs.some(s => s.thread === th && (s.cause === 'queued' || s.cause === 'self') && (s.span?.[1] ?? s.t1) > t0 && (s.span?.[0] ?? s.t0) < t1)) n++; return n; });
  return <><div class="kick">{pair('q') ? 'Selected range' : 'On screen'}, {ms(win()[0])} to {ms(win()[1])}</div>
    <h3><Show when={worst()?.wait} fallback={`No ${noun(1)} had to wait for a thread.`}>{many(waited(), noun(1))} waited {ms(worst()!.wait)} in all for thread {threadName(worst()!.th)}.</Show></h3>
    <For each={facts()}>{f => <><Head t={`Thread ${threadName(f.th)}`} sub={`${pct(f.share)} busy, up to ${count(f.top)} waiting`} /><Some of={f.by} most={5}>{([k, us]) => <div class="line"><i class="dot" style={{ background: hues().includes(k) ? P().kinds[hues().indexOf(k)] : k.startsWith('Code of') ? P().busy : P().other }} /><span class="cut">{k}</span><span class="grow" /><span class="num">{ms(us)}</span></div>}</Some></>}</For>
    <Head t={`Slowest ${noun()} here`} n={inside().length} /><Some of={inside()} most={8}>{i => <RootRow i={i} max={elapsed(inside()[0])} more={{ f: undefined, q: undefined }} />}</Some></>;
}
