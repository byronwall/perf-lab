/** The recording over time: the first screen, and as a strip the way back to it. Each event is a dot at its start, higher when it
 *  took longer, with a line to its end. With few events in view, the lines become bars with names. */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { a, brief, count, data, later, ms, noun, once, pct, threadName } from './data.ts';
import { CAUSE_TEXT } from '../../src/engine/index.ts';
import { bareName, eventOf, runs, whoRan, type Event } from './events.ts';
import { colorOf, GROUP_OF, inkOn, P } from './look.ts';
import { at, go, pair, range, toTimeline } from './state.ts';
import { Canvas, Dot, hideTip, RootCard, ticks, tip } from './ui.tsx';
import { queue, type Steps } from './queue.ts';
import { bigName, bigs, bigsIn, Chevron, closeLane, heapLines, laneName, laneOpen, madeBy, mem, openLaneNow, peakAll, MemoryAt, Tag, toMark, tracked, WHY_BIG } from './memory.tsx';
import { showKept, snapshot } from './kept.tsx';
import { knownHow } from './walk.tsx';
import { chartTop, heightOf, openLane, ROW, ROWS, type Maker } from './lane.ts';
import { size } from '../../src/memory.ts';
import { cores, CoresAt, mostCores, showCores } from './cores.tsx';
import { coreBins } from '../../src/cores.ts';
import { DiskAt, diskBins, showDisk, used } from './disk.tsx';
import { chosen, evs, inView, litEvs, passes, stepMode, type Ev } from './evs.ts';

type Win = [number, number];
const L = 88, R = 16, AXIS = 18, END = () => data.rec.meta.end || 1;
/* ---------- the time in view ---------- */
/** The zoom in the URL, or the whole recording. */
const zoom = later((): Win => { const t = pair('t'); return t && t[1] > t[0] ? t : [0, END()]; }, (x, y) => x[0] === y[0] && x[1] === y[1]);
/** While a drag or the wheel moves the time, all that shows it draws this. The URL and the lists get it when the move ends. */
const [live, setLive] = createSignal<Win>();
export const moving = () => live() !== undefined;
export const shown = () => live() ?? zoom();
let settled = false, idle = 0;
function settle() { clearTimeout(idle); const w = live(); if (!w) return; settled = true; go({ t: w[1] - w[0] >= END() * 0.999 ? undefined : range(w[0], w[1]) }, 'replace'); settled = false; setLive(undefined); }
/** Moves the time to start at t0, inside the recording. */
const slide = (t0: number, len: number) => { const n = Math.min(END(), Math.max(200, len)), q = Math.max(0, Math.min(END() - n, t0)); setLive([Math.round(q), Math.round(q + n)]); };

/** What a bin of the window holds of a list of spans, as a share of its time. */
const cover = (into: Float32Array, t0: number, t1: number, [a0, a1]: Win, by = 1) => { const n = into.length, w = (a1 - a0) / n; for (let k = Math.max(0, Math.floor((t0 - a0) / w)); k < n && a0 + k * w < t1; k++) into[k] += by * Math.max(0, Math.min(t1, a0 + (k + 1) * w) - Math.max(t0, a0 + k * w)) / w; };
const usage = once(() => data.rec.threads.map((_, i) => { let s = 0; for (let j = a.graph.trAt[i]; j < a.graph.trAt[i + 1]; j++) s += data.rec.runs[j].t1 - data.rec.runs[j].t0; return s / END(); }));
const threadList = once(() => usage().map((us, i) => ({ us, i })).filter(x => x.us > 0).sort((x, y) => y.us - x.us).slice(0, 3).map(x => x.i));
const waits = once(() => ({ b: queue(s => GROUP_OF[s.cause] === 'blocked'), h: queue(s => GROUP_OF[s.cause] === 'held') }));
/** A command is the only root: nobody else waits. */
const anyWaits = once(() => !stepMode() && waits().b.max + waits().h.max > 0);
const mean = (q: Steps, win: Win, n: number) => { const out = new Float32Array(n); for (let i = 0; i + 1 < q.t.length; i++) if (q.n[i] && q.t[i + 1] > win[0] && q.t[i] < win[1]) cover(out, q.t[i], q.t[i + 1], win, q.n[i]); return out; };
const depth = (q: Steps, t: number) => { let lo = 0, hi = q.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (q.t[m] <= t) lo = m + 1; else hi = m; } return lo ? q.up[lo - 1] : 0; };
/** Of many events, the shortest 1% lie on the ground: one of 20 µs must not press the others together. */
const scale = once(() => { const us = evs().map(e => Math.max(10, e.us)).sort((x, y) => x - y), lo = Math.log10(Math.min(1e4, us[Math.floor(us.length / 100)] ?? 1e4)) - 0.12, hi = Math.log10(us.at(-1) ?? 10) + 0.1; return { lo, hi: Math.max(hi, lo + 0.5) }; });

/** A step of a command, in a tip. */
const EvTip = (p: { e: Ev }) => <><b class="wrap">{p.e.name} <span class="right">{ms(p.e.us)}</span></b><div class="sub">at {ms(p.e.t0)}{p.e.n > 1 ? ` · ${count(p.e.n)} calls` : ''}</div><Show when={p.e.cause}>{c => <div><Dot c={c()} />{CAUSE_TEXT[c()]}</div>}</Show></>;
const EventTip = (p: { e: Event }) => <><b>{p.e.name} <span class="right">{ms(p.e.t1 - p.e.t0)}</span></b><div class="sub">{whoRan(p.e)} · at {ms(p.e.t0)}</div><div>{count(p.e.victims.length)} {noun(p.e.victims.length)} waited {ms(p.e.waited)} in all.</div></>;
/** Opens one event. The zoom, the filters and the list stay, for the way back. */
export const open = (e: Ev) => {
  hideTip();
  if (!e.step) return go({ v: undefined, r: e.root, x: undefined, s: undefined, z: undefined });
  const r = data.rec.roots[e.root], m = Math.max(e.us * 0.2, 300), t1 = r.t1 < 0 ? END() : r.t1;
  go({ v: undefined, r: e.root, x: e.i, s: undefined, z: range(Math.max(0, e.t0 - m - r.t0), Math.min(t1, e.t1 + m) - r.t0) });
};

const still = matchMedia('(prefers-reduced-motion: reduce)');
export function Timeline(p: { h: number }) {
  const [drawn, setDrawn] = createSignal<Win>(zoom()), win = () => live() ?? drawn();
  /* A change of the time is drawn as a move of the axis, so that one sees where the new range lay. */
  let frame = 0, slow = false;
  createEffect(on(zoom, to => {
    cancelAnimationFrame(frame); const from = drawn(), t0 = performance.now(), D = 220; if (settled || still.matches || slow || data.rec.runs.length > 60_000 || document.hidden) return setDrawn(to);
    const step = () => { const k = Math.min(1, (performance.now() - t0) / D), e = 1 - (1 - k) ** 3; setDrawn([from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e]); if (k < 1) frame = requestAnimationFrame(step); }; step();
  }, { defer: true }));
  onCleanup(() => { cancelAnimationFrame(frame); settle(); });

  const names = () => stepMode() ? 4 : 18, Q = () => anyWaits() ? Math.round(Math.min(64, p.h * 0.1)) : 0, strip = () => Math.round(Math.max(12, Math.min(26, p.h * 0.034))), T = () => threadList().length * (strip() + 4), rows = () => laneOpen() && !stepMode() ? ROWS * ROW + 8 : 0;
  /** The disk: a lane below the memory. */
  const D = () => used() ? Math.round(Math.max(26, Math.min(48, p.h * 0.07))) : 0, under = () => D() ? D() + 6 : 0;
  /** The cores: a lane between the threads and the memory. */
  const K = () => cores() ? Math.round(Math.max(24, Math.min(44, p.h * 0.065))) : 0, above = () => K() ? K() + 6 : 0;
  /** The open lane takes over a third of the height, and leaves the events at least 120. */
  const M = () => !tracked() ? 0 : laneOpen() ? Math.round(Math.max(110, Math.min(p.h * 0.36, p.h - names() - (Q() ? Q() + 10 : 6) - T() - rows() - under() - above() - AXIS - 126))) : Math.round(Math.max(26, Math.min(48, p.h * 0.07)));
  const PLOT = () => Math.max(120, p.h - names() - (Q() ? Q() + 10 : 6) - T() - (M() ? M() + 6 : 0) - rows() - under() - above() - AXIS), qy = () => names() + PLOT() + 6, ty = (k: number) => qy() + (Q() ? Q() + 4 : 0) + k * (strip() + 4), ky = () => ty(threadList().length) + 1, my = () => ky() + above(), bottom = () => p.h - AXIS, dy = () => bottom() - under() + 1;
  let W = 1000; const x = (t: number) => L + (t - win()[0]) / (win()[1] - win()[0]) * (W - L - R), at_ = (px: number) => win()[0] + Math.max(0, Math.min(1, (px - L) / (W - L - R))) * (win()[1] - win()[0]);
  const y = (us: number) => { const s = scale(); return names() + PLOT() - 6 - Math.max(0, Math.log10(Math.max(us, 10)) - s.lo) / (s.hi - s.lo) * (PLOT() - 14); };
  type Mark = { e: Ev; x0: number; x1: number; y: number; h: number }; let marks: Mark[] = [], tags: { e: Event; x: number; w: number; t: string }[] = [];
  const [hover, setHover] = createSignal<{ x: number; m?: Mark; e?: Event }>(), [drag, setDrag] = createSignal<Win>();
  const picked = () => eventOf(at('s'));
  const seen = createMemo(() => { const l = litEvs(), w = win(); return evs().filter(e => e.t1 >= w[0] && e.t0 <= w[1]).map(e => ({ e, on: passes(e) && (!l || l.has(e.i)) })); });
  const stalls = createMemo(() => { const w = win(), len = w[1] - w[0]; return runs().filter(e => e.t1 > w[0] && e.t0 < w[1] && e.t1 - e.t0 >= Math.max(1000, len / 1500)); });
  const bins = createMemo(() => { const w = win(), n = 700; return threadList().map(i => { const run = new Float32Array(n), gc = new Float32Array(n), g = a.graph; for (let j = g.trAt[i]; j < g.trAt[i + 1]; j++) { const r = data.rec.runs[j]; if (r.t1 > w[0] && r.t0 < w[1]) cover(run, r.t0, r.t1, w); } for (let j = g.tpAt[i]; j < g.tpAt[i + 1]; j++) { const q = data.rec.pauses[j]; if (q.kind === 'gc' && !q.ours && q.t1 > w[0] && q.t0 < w[1]) cover(gc, q.t0, q.t1, w); } return { run, gc }; }); });
  const heap = createMemo(() => tracked() ? mem().bins(win()[0], win()[1], 700, heapLines()) : undefined);
  const work = createMemo(() => cores() && coreBins(data.rec, win()[0], win()[1], 350));
  const held = createMemo(() => used() && diskBins(win()[0], win()[1], 700));
  const lines = createMemo(() => anyWaits() ? { b: mean(waits().b, win(), 700), h: mean(waits().h, win(), 700) } : undefined);

  const draw = (c: CanvasRenderingContext2D, w: number) => {
    const began = performance.now(); W = w; const p0 = P(), pw = w - L - R, on = picked(), lit = litEvs();
    // The scale of how long.
    c.lineWidth = 1; for (let e = Math.ceil(scale().lo), last = Infinity; e <= scale().hi; e++) { const v = y(10 ** e); c.strokeStyle = p0.grid; c.beginPath(); c.moveTo(L, v + 0.5); c.lineTo(w - R, v + 0.5); c.stroke(); if (last - v >= 13) { c.fillStyle = p0.subtle; c.textAlign = 'right'; c.fillText(ms(10 ** e), L - 10, v); last = v; } }
    for (const t of ticks(win()[0], win()[1], pw / 130)) { const tx = x(t); c.strokeStyle = p0.grid; c.beginPath(); c.moveTo(tx + 0.5, names()); c.lineTo(tx + 0.5, bottom()); c.stroke(); c.fillStyle = p0.subtle; c.textAlign = tx < L + 16 ? 'left' : tx > w - 40 ? 'right' : 'center'; c.fillText(ms(t), tx, p.h - 7); }
    c.save(); c.beginPath(); c.rect(L - 4, 0, pw + 8, p.h); c.clip();
    // The runs that made others wait the longest, through every lane, by name.
    const top = stalls().filter(e => e.t1 - e.t0 >= 3000).slice(0, 5); if (on && on.resource < 0 && !top.includes(on)) top.push(on);
    for (const e of top) { c.globalAlpha = e === on ? 0.3 : lit && on ? 0.05 : 0.12; c.fillStyle = p0.blocked; c.fillRect(x(e.t0), names(), Math.max(2, x(e.t1) - x(e.t0)), bottom() - names()); }
    c.globalAlpha = 1; const tagged = [...top].sort((q, r) => q.t0 - r.t0).map(e => { const n = brief(bareName(e)), t = `${n.length > 26 ? n.slice(0, 25) + '…' : n} ${ms(e.t1 - e.t0)}`; return { e, t, w: c.measureText(t).width + 8, x: Math.max(L - 4, x(e.t0) - 4) }; });
    // Names that have no room leave: first the run that the fewest waited for.
    for (const e of [...top].reverse()) if (e !== on && tagged.reduce((s, m) => s + m.w + 8, -8) > pw + 8) tagged.splice(tagged.findIndex(m => m.e === e), 1);
    tags = tagged;
    for (let i = 1; i < tags.length; i++) tags[i].x = Math.max(tags[i].x, tags[i - 1].x + tags[i - 1].w + 8);
    for (let i = tags.length - 1, edge = w - R + 4; i >= 0; i--) { tags[i].x = Math.min(tags[i].x, edge - tags[i].w); edge = tags[i].x - 8; }
    for (const m of tags) { const mx = Math.max(L, x(m.e.t0) + Math.max(2, x(m.e.t1) - x(m.e.t0)) / 2); c.strokeStyle = p0.blocked; const over = x(m.e.t0) < m.x + m.w && x(m.e.t1) > m.x + 4, to = over ? Math.max(m.x + 4, x(m.e.t0), L) + 1 : mx; if (over && x(m.e.t1) - x(m.e.t0) > 40) { /* it stands over its run */ } else { c.beginPath(); c.moveTo(Math.max(m.x + 4, Math.min(m.x + m.w - 4, to)), names() - 4); c.lineTo(to, names() + 2); c.stroke(); } c.textAlign = 'left'; c.fillStyle = m.e === on ? p0.accent : p0.ink; c.fillText(m.t, m.x + 4, 7); }
    // The events.
    const list = seen(), n = list.reduce((s, v) => s + +v.on, 0), wide = n <= 60 ? 16 : stepMode() || n <= 160 ? 6 : 1.5, dot = wide > 1.5 ? 0 : 2.9, taken: Mark[] = []; marks = [];
    const place = (e: Ev, h: number): Mark => { const m: Mark = { e, x0: x(e.t0), x1: Math.max(x(e.t1), x(e.t0) + (h > 1.5 ? 2 : 0)), y: y(e.us), h }; if (h < 16) return m; const hits = (v: number) => taken.some(q => Math.abs(q.y - v) < h + 1 && q.x0 < m.x1 + 2 && q.x1 > m.x0 - 2); for (let k = 0, v = m.y; k < 24; k++, v = m.y + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 6) if (!hits(v) && v > names() + 9 && v < names() + PLOT() - 8) { m.y = v; break; } taken.push(m); return m; };
    c.fillStyle = p0.faint; for (const { e, on: ok } of list) if (!ok) { const px = x(e.t0), py = y(e.us); c.globalAlpha = 0.1; const ex = x(e.t1); if (ex - px > 3) c.fillRect(px, py - 0.75, ex - px, 1.5); c.globalAlpha = 0.22; c.beginPath(); c.arc(px, py, 2, 0, 7); c.fill(); }
    const loud = (e: Ev) => e.g === 'blocked' || e.g === 'held';
    const shown = list.filter(v => v.on).map(v => v.e).sort((q, r) => wide === 16 ? r.us - q.us : +loud(q) - +loud(r) || r.us - q.us);
    for (const e of shown) {
      const m = place(e, wide), color = e.cause ? colorOf(e.cause) : p0[e.g]; marks.push(m); c.fillStyle = color; const len = m.x1 - m.x0;
      if (wide > 1.5) { c.globalAlpha = wide === 16 ? 0.92 : 0.8; c.beginPath(); c.roundRect(m.x0, m.y - m.h / 2, Math.max(2, len), m.h, Math.min(3, len / 2)); c.fill(); }
      else { if (len > 3) { c.globalAlpha = lit ? 0.5 : 0.3; c.fillRect(m.x0, m.y - 0.75, len, 1.5); } c.globalAlpha = loud(e) || lit ? 0.95 : 0.5; c.beginPath(); c.arc(m.x0, m.y, dot, 0, 7); c.fill(); }
    }
    c.globalAlpha = 1;
    // Names: in the bar when it is long enough, else after it, when nothing is there.
    if (wide > 1.5) { const text: { x: number; y: number; w: number }[] = []; c.textAlign = 'left'; for (const m of [...marks].sort((q, r) => r.e.us - q.e.us).slice(0, 90)) {
      const id = m.e.step ? '' : ` #${m.e.root}`, full = `${m.e.name.length > 34 ? m.e.name.slice(0, 33) + '…' : m.e.name}${id}${m.e.n > 1 ? ` ×${count(m.e.n)}` : ''}`, t = `${full}  ${ms(m.e.us)}`, tw = c.measureText(t).width, x0 = Math.max(L, m.x0), inside = m.h === 16 && Math.min(w - R, m.x1) - x0 > tw + 10;
      if (inside) { c.fillStyle = inkOn(m.e.cause ? colorOf(m.e.cause) : p0[m.e.g]); c.fillText(t, x0 + 5, m.y + 0.5); continue; }
      const tx = m.h === 16 ? m.x1 + 5 : x0, tyy = m.h === 16 ? m.y : m.y - 10, box = { x: tx, y: tyy, w: tw }; if (tx + tw > w - R || tyy < names() + 6) continue;
      if (text.some(q => Math.abs(q.y - box.y) < 13 && q.x < box.x + box.w + 6 && q.x + q.w + 6 > box.x) || marks.some(q => q !== m && Math.abs(q.y - box.y) < q.h / 2 + 6 && q.x0 < box.x + box.w && q.x1 > box.x)) continue;
      text.push(box); c.fillStyle = p0.ink; c.fillText(t, tx, tyy + 0.5);
    } }
    c.restore();
    // How many waited.
    const q = lines(), nb = 700, sw = pw / nb; if (q) { let most = 1; for (let i = 0; i < nb; i++) most = Math.max(most, q.b[i] + q.h[i]); const H = Q() - 2; for (let i = 0; i < nb; i++) { const b = q.b[i] / most * H, h = q.h[i] / most * H; c.globalAlpha = lit ? 0.45 : 0.9; if (b) { c.fillStyle = p0.blocked; c.fillRect(L + i * sw, qy() + Q() - b, sw + 0.3, b); } if (h) { c.fillStyle = p0.held; c.fillRect(L + i * sw, qy() + Q() - b - h, sw + 0.3, h); } } c.globalAlpha = 1; c.fillStyle = p0.line; c.fillRect(L, qy() + Q(), pw, 1); c.fillStyle = p0.subtle; c.textAlign = 'right'; c.fillText('Waiting', L - 10, qy() + Q() / 2 + 1); }
    // What each thread ran.
    threadList().forEach((i, k) => { const b = bins()[k], v = ty(k), H = strip(); c.fillStyle = p0.grid; c.fillRect(L, v, pw, H); for (let s = 0; s < nb; s++) { const h = Math.min(1, b.run[s]) * H, gh = Math.min(1, b.gc[s]) * H; if (h) { c.fillStyle = stepMode() ? p0.work : p0.busy; c.fillRect(L + s * sw, v + H - h, sw + 0.3, h); } if (gh > 0.4) { c.fillStyle = colorOf('gc'); c.fillRect(L + s * sw, v + H - gh, sw + 0.3, gh); } }
      for (const e of stalls()) if (e.thread === i) { const x0 = Math.max(L, x(e.t0)), x1 = Math.min(w - R, x(e.t1)); c.fillStyle = p0.blocked; c.fillRect(x0, v, Math.max(1.5, x1 - x0), H); }
      c.fillStyle = p0.subtle; c.textAlign = 'right'; const t = data.rec.threads[i]; c.fillText(`${threadName(i) === t.name ? t.name.replace(/^Thread-/, 'thr ').slice(0, 7) : t.pid} ${pct(usage()[i])}`, L - 10, v + H / 2 + 0.5); });
    // The heap: up to its lowest in each part of the time, and paler up to its highest.
    const hb = heap(); hits = { flags: [], boxes: [] }; if (hb && laneOpen()) hits = lane(c, w, hb.hi); else if (hb) { const top = peakAll().v || 1, v = my() + M(); for (const [l, k] of [[hb.hi, 0.42], [hb.lo, 0.85]] as const) { c.globalAlpha = k; c.fillStyle = p0.memory; c.beginPath(); c.moveTo(L, v); for (let i = 0; i < nb; i++) { const h = v - l[i] / top * (M() - 1); c.lineTo(L + i * sw, h); c.lineTo(L + (i + 1) * sw, h); } c.lineTo(w - R, v); c.fill(); } c.globalAlpha = 1; c.fillStyle = p0.line; c.fillRect(L, v, pw, 1); c.fillStyle = p0.subtle; c.textAlign = 'right'; }
    // The cores: those that the program had, and above them the threads that were ready and had none.
    const kb = work(); if (kb) { const top = mostCores(), v = ky() + K(), n = kb.busy.length, cw = pw / n, H = K() - 1; for (let i = 0; i < n; i++) { const h = Math.min(H, kb.busy[i] / top * H), r = Math.min(H - h, kb.ready[i] / top * H); if (h > 0) { c.globalAlpha = 0.85; c.fillStyle = p0.work; c.fillRect(L + i * cw, v - h, cw + 0.3, h); } if (r > 0.5) { c.globalAlpha = 0.5; c.fillStyle = p0.blocked; c.fillRect(L + i * cw, v - h - r, cw + 0.3, r); } } c.globalAlpha = 1; c.fillStyle = p0.line; c.fillRect(L, v, pw, 1); }
    // The disk: all that it held, and in it the copies of other files.
    const db = held(); if (db) { const top = used()!.peak.v || 1, v = dy() + D(); for (const [l, k] of [[db.all, 0.42], [db.copies, 0.85]] as const) { c.globalAlpha = k; c.fillStyle = p0.memory; c.beginPath(); c.moveTo(L, v); for (let i = 0; i < nb; i++) { const h = v - l[i] / top * (D() - 1); c.lineTo(L + i * sw, h); c.lineTo(L + (i + 1) * sw, h); } c.lineTo(w - R, v); c.fill(); } c.globalAlpha = 1; c.fillStyle = p0.line; c.fillRect(L, v, pw, 1); }
    if (performance.now() - began > 40) slow = true;
  };
  const over = (c: CanvasRenderingContext2D) => {
    const p0 = P(), d = drag(), h = hover();
    const moment = laneOpen() ? /^a:(\d+)$/.exec(at('s') ?? '') : null; if (moment && +moment[1] >= win()[0] && +moment[1] <= win()[1]) { const t = +moment[1], mx = x(t), my_ = heightOf(my(), base(), peakAll().v)(totalAt(t)); c.fillStyle = p0.accent; c.fillRect(mx - 0.75, my_, 1.5, base() - my_); c.beginPath(); c.arc(mx, my_, 4, 0, 7); c.fill(); }
    if (d) { const x0 = x(d[0]), x1 = x(d[1]); c.fillStyle = p0.page; c.globalAlpha = 0.65; c.fillRect(L, names(), x0 - L, bottom() - names()); c.fillRect(x1, names(), W - R - x1, bottom() - names()); c.globalAlpha = 1; c.strokeStyle = p0.accent; c.lineWidth = 1.5; c.strokeRect(x0, names(), Math.max(2, x1 - x0), bottom() - names() - 1); const t = `Zoom to ${ms(d[1] - d[0])}`, tw = c.measureText(t).width + 12, tx = Math.max(L, Math.min(W - R - tw, (x0 + x1 - tw) / 2)); c.fillStyle = p0.accent; c.beginPath(); c.roundRect(tx, names() + 8, tw, 20, 4); c.fill(); c.fillStyle = inkOn(p0.accent); c.textAlign = 'left'; c.fillText(t, tx + 6, names() + 18.5); return; }
    if (!h) return;
    if (h.e) { c.globalAlpha = 0.2; c.fillStyle = p0.blocked; c.fillRect(Math.max(L, x(h.e.t0)), names(), Math.max(2, x(h.e.t1) - Math.max(L, x(h.e.t0))), bottom() - names()); c.globalAlpha = 1; const m = tags.find(m => m.e === h.e); if (m) { c.strokeStyle = p0.ink; c.beginPath(); c.moveTo(m.x + 4, 13.5); c.lineTo(m.x + m.w - 4, 13.5); c.stroke(); } }
    c.strokeStyle = p0.ink; c.lineWidth = 1; c.globalAlpha = 0.4; c.beginPath(); c.moveTo(Math.round(h.x) + 0.5, names()); c.lineTo(Math.round(h.x) + 0.5, bottom()); c.stroke(); c.globalAlpha = 1;
    const t = ms(at_(h.x)), tw = c.measureText(t).width + 8, tx = Math.max(L, Math.min(W - R - tw, h.x - tw / 2)); c.fillStyle = p0.ink; c.fillRect(tx, bottom() + 2, tw, 14); c.fillStyle = p0.panel; c.textAlign = 'left'; c.fillText(t, tx + 4, bottom() + 9.5);
    if (h.m) { const m = h.m, color = m.e.cause ? colorOf(m.e.cause) : p0[m.e.g]; c.strokeStyle = p0.ink; c.lineWidth = 2; if (m.h > 1.5) { const x0 = Math.max(L - 2, m.x0); c.beginPath(); c.roundRect(x0, m.y - m.h / 2, Math.max(3, Math.min(W - R, m.x1) - x0), m.h, 3); c.stroke(); } else { c.fillStyle = color; if (m.x1 - m.x0 > 3) c.fillRect(m.x0, m.y - 1.5, m.x1 - m.x0, 3); c.beginPath(); c.arc(m.x0, m.y, 5.5, 0, 7); c.fill(); c.stroke(); } }
  };
  /* The open memory lane. */
  const base = () => my() + M(), totalAt = (t: number) => mem().hasHeap ? mem().heapAt(t) : mem().ramAt(t);
  /** The events that made most, in four rows, so that no bar lies on another. */
  const makers = createMemo((): (Maker & { e: Ev })[] => {
    if (!laneOpen() || stepMode()) return []; const [a0, b0] = win(), of = madeBy(), gap = (b0 - a0) / 250, taken: [number, number][][] = Array.from({ length: ROWS }, () => []);
    return evs().filter(e => passes(e) && e.t1 > a0 && e.t0 < b0 && of(e) > 1e6).sort((q, r) => of(r) - of(q)).slice(0, 80).flatMap(e => { const row = taken.findIndex(r => r.every(([s, t]) => e.t0 > t + gap || e.t1 < s - gap)); if (row < 0) return []; taken[row].push([e.t0, Math.max(e.t1, e.t0 + gap * 2)]); return [{ e, t0: e.t0, t1: e.t1, bytes: of(e), name: e.name, row }]; });
  });
  /** The 14 largest allocations in view, at the highest the heap was in each. */
  const marked = createMemo(() => laneOpen() ? toMark(bigsIn(win()[0], win()[1]), 14).map(b => ({ i: b.i, t: (b.t0 + b.t1) / 2, v: mem().peakHeap(b.t0, b.t1).v, bytes: b.bytes, name: bigName(b) })) : []);
  /** What the last picture of the lane put where. */
  let hits: ReturnType<typeof openLane> = { flags: [], boxes: [] };
  const lane = (c: CanvasRenderingContext2D, w: number, hi: Float64Array) => { const sel = /^g:(\d+)$/.exec(at('s') ?? ''); return openLane({ c, p: P(), left: L, right: w - R, top: my(), base: base(), end: bottom() - under(), win: win(), x, hi, stays: mem().staysAt, knows: mem().knowsStays, peak: peakAll().v, marks: marked(), makers: makers(), rowsName: mem().hasHeap ? 'Made most' : 'Raised RAM', picked: sel ? +sel[1] : undefined, snaps: data.rec.kept.map(k => k.end) }); };
  const flagAt = (px: number, py: number) => hits.flags.find(f => f.w && px >= f.tx - 3 && px <= f.tx + f.w + 3 && Math.abs(py - f.ty) < 7) ?? hits.flags.find(f => Math.abs(px - f.x) < 6 && Math.abs(py - f.y + 4) < 8);
  const makerAt = (px: number, py: number) => { const b = hits.boxes.find(b => py >= b.y - 1 && py < b.y + ROW - 1 && px >= b.x0 && px <= b.x1); return b && makers()[b.k]?.e; };
  const inLane = (py: number) => M() > 0 && py >= my() - 2 && py < (laneOpen() ? bottom() - under() : my() + M() + 2), inDisk = (py: number) => D() > 0 && py >= dy() - 2 && py <= bottom(), inCores = (py: number) => K() > 0 && py >= ky() - 2 && py <= ky() + K() + 2;
  /** What a tip and the pointer say over the open lane. */
  const overLane = (e: PointerEvent, el: HTMLElement, px: number, py: number) => {
    const f = flagAt(px, py), m = makerAt(px, py), t = at_(px), inChart = py >= chartTop(my()) - 24 && py <= base(); el.style.cursor = f || m ? 'pointer' : inChart ? 'crosshair' : 'default';
    if (f) { const b = bigs()[f.i]; tip(e, () => <><b>+{size(b.bytes)} <span class="right">{ms(b.t1 - b.t0)}</span></b><div>{b.root >= 0 ? `${data.rec.roots[b.root].name} #${b.root}` : `Outside any ${noun(1)}`}</div><div class="sub">{b.frame >= 0 ? `Likely in ${bigName(b).replace(/^in /, '')}` : 'No function of your code was seen then.'}</div></>, 260); }
    else if (m) tip(e, () => <RootCard i={m.root} />, 340);
    else if (inChart) tip(e, () => <MemoryAt t={t} />, 260);
    else hideTip();
  };
  const near = (px: number, py: number): Mark | undefined => { let b: Mark | undefined, best = 9; for (const m of marks) { const dy = Math.max(0, Math.abs(m.y - py) - m.h / 2), dx = px < m.x0 ? m.x0 - px : px > m.x1 ? px - m.x1 : 0, end = Math.abs(px - m.x0), d = m.h > 1.5 ? Math.hypot(dx, dy) : Math.min(Math.hypot(end, dy), Math.hypot(dx, dy) + 3); if (d < best || d === best && b && m.e.us < b.e.us) { best = d; b = m; } } return b; };
  const hit = (px: number, py: number): { m?: Mark; e?: Event; k?: number } => {
    if (py < names()) return { e: tags.find(m => px >= m.x && px <= m.x + m.w)?.e };
    if (py < names() + PLOT()) return { m: near(px, py) };
    const k = threadList().findIndex((_, k) => py >= ty(k) && py < ty(k) + strip()), t = [at_(px - 2), at_(px + 2)]; return k < 0 ? {} : { k, e: stalls().find(e => e.thread === threadList()[k] && t[0] <= e.t1 && t[1] >= e.t0) };
  };
  const pos = (e: MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  let from = -1;
  const down = (e: PointerEvent) => { settle(); const q = pos(e); if (e.button || q[0] < L - 4 && q[1] > names()) return; from = q[0]; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent) => {
    const [px, py] = pos(e), el = e.currentTarget as HTMLElement;
    if (from >= 0) { if (drag() || Math.abs(px - from) > 4) { hideTip(); setHover(undefined); const u = at_(from), v = at_(px); setDrag([Math.min(u, v), Math.max(u, v)]); } return; }
    if (px < L - 6 && py > names()) { setHover(undefined); return hideTip(); }
    const h = inLane(py) || inDisk(py) || inCores(py) ? {} as ReturnType<typeof hit> : hit(px, py), t = at_(px); setHover({ x: Math.min(W - R, Math.max(L, px)), m: h.m, e: h.e }); el.style.cursor = h.m || h.e || inDisk(py) || inCores(py) || inLane(py) && !laneOpen() ? 'pointer' : 'crosshair';
    if (laneOpen() && inLane(py)) overLane(e, el, px, py);
    else if (h.m) { const v = h.m.e; tip(e, () => v.step ? <EvTip e={v} /> : <RootCard i={v.root} />, v.step ? 280 : 340); }
    else if (h.e) { const v = h.e; tip(e, () => <EventTip e={v} />, 320); }
    else if (h.k !== undefined) { const i = threadList()[h.k]; tip(e, () => <><b>Thread {threadName(i)}</b><div>{pct(usage()[i])} busy over the recording.</div></>); }
    else if (inLane(py)) tip(e, () => <MemoryAt t={t} />, 260);
    else if (inCores(py)) tip(e, () => <CoresAt t={t} w={Math.max(20_000, (win()[1] - win()[0]) / 350)} />, 260);
    else if (inDisk(py)) tip(e, () => <DiskAt t={t} />, 260);
    else if (Q() && py >= qy() && py < qy() + Q()) tip(e, () => <><b>At {ms(t)}</b><div class="kv"><span>Ready, behind other work</span><span>{count(depth(waits().b, t))}</span><span>For a lock, a pool or a shared call</span><span>{count(depth(waits().h, t))}</span></div></>, 280);
    else hideTip();
  };
  const up = (e: PointerEvent) => {
    const d = drag(), was = from; from = -1; setDrag(undefined);
    if (d) { if (d[1] - d[0] > END() / 20_000 && d[1] - d[0] > 50) go({ t: range(d[0], d[1]), s: undefined }); return; }
    if (was < 0) return; const [px, py] = pos(e), h = hit(px, py);
    if (inDisk(py)) return showDisk();
    if (inCores(py)) return showCores();
    // A click on the closed lane opens it. In the open lane: a large allocation, an event, or else that time.
    if (inLane(py)) { hideTip(); if (!laneOpen()) return openLaneNow(); const f = flagAt(px, py), m = makerAt(px, py); if (f) go({ s: `g:${f.i}` }); else if (m) open(m); else if (py <= base()) go({ s: `a:${Math.round(at_(px))}` }); return; }
    if (h.m) open(h.m.e); else if (h.e) { hideTip(); go({ s: `b:${h.e.i}` }); } else if (at('s')) go({ s: undefined });
  };
  const wheel = (e: WheelEvent) => {
    const side = Math.abs(e.deltaX) > Math.abs(e.deltaY), [t0, t1] = win(), len = t1 - t0; if (from >= 0 || !side && !e.ctrlKey && !e.metaKey || side && len >= END()) return;
    e.preventDefault(); hideTip(); cancelAnimationFrame(frame); clearTimeout(idle); idle = window.setTimeout(settle, 140);
    if (side) return slide(t0 + e.deltaX / (W - L - R) * len, len);
    const c = at_(pos(e)[0]), k = Math.min(Math.exp(e.deltaY * 0.004), END() / len); slide(c - (c - t0) * k, len * k);
  };
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && drag()) { from = -1; setDrag(undefined); e.stopImmediatePropagation(); } };
  onMount(() => { addEventListener('keydown', esc, true); onCleanup(() => removeEventListener('keydown', esc, true)); });
  /* Left and right go through the longest events in view, Enter opens one. */
  const keys = (e: KeyboardEvent) => { if (e.key === 'Enter') { const m = hover()?.m; if (m) open(m.e); return !!m; } const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return false; const l = [...marks].sort((q, r) => r.e.us - q.e.us).slice(0, 40).sort((q, r) => q.x0 - r.x0), k = l.findIndex(m => m.e === hover()?.m?.e), m = l[k < 0 ? 0 : Math.max(0, Math.min(l.length - 1, k + d))]; if (m) setHover({ x: Math.max(L, m.x0), m }); return !!m; };
  let box!: HTMLDivElement; onMount(() => box.addEventListener('wheel', wheel as EventListener, { passive: false }));
  // The wheel handler reads the place in the canvas, which fills this box.
  return <div class="stack" ref={box}><Canvas h={p.h} draw={draw} label={`${count(inView().length)} ${noun()} over time`} />
    <Canvas h={p.h} draw={over} label="The recording over time. Left and right step through the longest events, Enter opens one. Drag to zoom." class="overplot" keys={keys} onBlur={() => setHover(undefined)} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { setHover(undefined); hideTip(); }} />
    <Show when={M()}><button class="lanebtn" classList={{ open: laneOpen() }} aria-expanded={laneOpen()} style={{ top: `${laneOpen() ? my() - 1 : my() - 2}px`, height: `${laneOpen() ? 34 : M() + 4}px` }} onClick={() => laneOpen() ? closeLane() : openLaneNow()}><b><Chevron open={laneOpen()} />{laneName()}</b><span class="num">to {size(peakAll().v)}</span></button></Show>
    <Show when={K()}><button class="lanebtn" style={{ top: `${ky() - 2}px`, height: `${K() + 4}px` }} onClick={showCores}><b>Cores</b><span class="num">to {mostCores().toFixed(1)}</span></button></Show>
    <Show when={D()}><button class="lanebtn" style={{ top: `${dy() - 2}px`, height: `${D() + 4}px` }} onClick={showDisk}><b>Disk</b><span class="num">to {size(used()!.peak.v)}</span></button></Show>
    <Show when={laneOpen()}><div class="lanekey" style={{ top: `${my() - 1}px` }}><i class="sw pale" />{laneName()} in all<i class="sw" />{mem().hasHeap ? 'Left after a full collection' : 'Never lower after this'}<Tag k="measured" why={mem().hasHeap ? 'The heap as it was read, and what the full collections left: each takes the lowest of itself and the next two, and the line is straight from one to the next. There is no line between two that are more than a quarter of the recording apart.' : 'The RAM of the process, with the recorder, and the lowest that it was from each time on. On macOS it also has what macOS compressed, so a fall is memory that the program let go.'} />
      <Show when={bigs().length}><span class="tri">▲</span>Large allocation, and its function<Tag k="likely" why={WHY_BIG} /></Show>
      <Show when={snapshot()}><button class="snap" onClick={showKept}>{data.rec.kept.length > 1 && (snapshot()!.ended || snapshot()!.earlier) ? 'Snapshots' : 'Snapshot at the end'}<Tag k={knownHow()} /></button></Show></div></Show></div>;
}

/** The whole recording, small. While an event is open it says where that is, and a click goes back to the timeline as it was. While the
 *  timeline is zoomed, a drag moves the zoom, and a click shows the whole time. */
export function Strip(): JSX.Element {
  const H = 56, TOP = 4, h = H - 8, y = (us: number) => { const s = scale(); return TOP + h - 3 - Math.max(0, Math.log10(Math.max(us, 10)) - s.lo) / (s.hi - s.lo) * (h - 6); };
  let W = 1000; const x = (t: number) => L + t / END() * (W - L - R);
  const [grab, setGrab] = createSignal(false), [near, setNear] = createSignal(false);
  const zoomed = () => shown()[1] - shown()[0] < END(), one = () => chosen() !== undefined;
  const draw = (c: CanvasRenderingContext2D, w: number) => {
    W = w; const p0 = P(), lots = evs().length > 200; c.fillStyle = p0.panel; c.fillRect(L, TOP, w - L - R, h);
    for (const e of runs().filter(e => e.t1 - e.t0 >= 3000).slice(0, 5)) { c.globalAlpha = 0.14; c.fillStyle = p0.blocked; c.fillRect(x(e.t0), TOP, Math.max(2, x(e.t1) - x(e.t0)), h); }
    for (const e of evs()) { c.fillStyle = e.cause ? colorOf(e.cause) : p0[e.g]; const x0 = x(e.t0), x1 = x(e.t1); c.globalAlpha = lots ? 0.18 : 0.6; if (x1 - x0 > 2) c.fillRect(x0, y(e.us) - (lots ? 0.5 : 1), x1 - x0, lots ? 1 : 2); if (lots) { c.globalAlpha = 0.5; c.beginPath(); c.arc(x0, y(e.us), 1.3, 0, 7); c.fill(); } }
    c.globalAlpha = 1; c.fillStyle = p0.line; c.fillRect(L, H - 4, w - L - R, 1);
  };
  /** What moves is on a canvas of its own, so that a drag does not draw thousands of dots again. */
  const over = (c: CanvasRenderingContext2D, w: number) => {
    W = w; const p0 = P(), sel = chosen(), pale = (x0: number, x1: number, k: number) => { c.globalAlpha = k; c.fillStyle = p0.page; c.fillRect(L, TOP, x0 - L, h); c.fillRect(x1, TOP, w - R - x1, h); c.globalAlpha = 1; };
    if (zoomed()) {
      const [t0, t1] = shown(), x0 = x(t0), x1 = Math.max(x0 + 3, x(t1)); pale(x0, x1, sel ? 0.4 : 0.62); c.strokeStyle = sel ? p0.faint : p0.accent; c.lineWidth = sel ? 1 : 1.5;
      if (!sel && (grab() || near())) { c.globalAlpha = grab() ? 0.16 : 0.09; c.fillStyle = p0.accent; c.fillRect(x0, TOP, x1 - x0, h); c.globalAlpha = 1; } c.strokeRect(x0, TOP + 0.75, x1 - x0, h - 1.5);
    }
    if (sel) { const x0 = x(sel.t0), x1 = Math.max(x0 + 3, x(sel.t1)); if (!zoomed()) pale(x0, x1, 0.55); c.globalAlpha = 0.16; c.fillStyle = p0.accent; c.fillRect(x0, TOP, x1 - x0, h); c.globalAlpha = 1; c.fillStyle = sel.cause ? colorOf(sel.cause) : p0[sel.g]; c.fillRect(x0, y(sel.us) - 1.5, x1 - x0, 3); c.beginPath(); c.arc(x0, y(sel.us), 4, 0, 7); c.fill(); c.strokeStyle = p0.accent; c.lineWidth = 2; c.stroke(); }
  };
  let box!: HTMLButtonElement, start: { x: number; t0: number; len: number } | undefined, moved = false;
  const place = (e: PointerEvent) => e.clientX - box.getBoundingClientRect().left;
  /** A narrow zoom can still be taken: 6 pixels to each side of it count. */
  const inside = (px: number) => { const [t0, t1] = shown(), s = Math.max(0, 6 - (x(t1) - x(t0)) / 2); return !one() && zoomed() && px >= x(t0) - s - 2 && px <= x(t1) + s + 2; };
  const down = (e: PointerEvent) => { moved = false; if (e.button || !inside(place(e))) return; settle(); const [t0, t1] = shown(); start = { x: e.clientX, t0, len: t1 - t0 }; box.setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent) => {
    if (!start) return void setNear(inside(place(e)));
    if (!moved && Math.abs(e.clientX - start.x) < 4) return;
    moved = true; setGrab(true); slide(start.t0 + (e.clientX - start.x) / (W - L - R) * END(), start.len);
  };
  const up = () => { if (!start) return; start = undefined; setGrab(false); settle(); };
  const click = () => { if (moved) { moved = false; return; } hideTip(); if (one()) toTimeline(); else go({ t: undefined }); };
  return <button ref={box} class="strip" classList={{ grab: near() && !grab(), grabbing: grab() }} onClick={click} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setNear(false)} aria-label={one() ? 'Back to the timeline' : 'Show the whole time. Drag the marked part to move it.'}>
    <span class="stripback"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 3.5 5 7l3.5 3.5" /></svg><span>{one() ? 'Back to' : 'Full'}<br />timeline</span></span>
    <Canvas h={H} draw={draw} label="The whole recording" /><Canvas h={H} draw={over} label="" class="overstrip" /></button>;
}
