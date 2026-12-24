/** The pinned overview: lanes on one time axis. Each request at its start and elapsed time, how many waited, and what each thread did.
 *  The five events that made others wait the longest go through every lane, with the function that ran. */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { brief, a, count, data, elapsed, main, ms, noun, once, pct, S, threadName } from './data.ts';
import { bareName, eventOf, lit, runs, whoRan, type Event } from './events.ts';
import { colorOf, GROUP_OF, GROUP_TEXT, GROUPS, P } from './look.ts';
import { at, go, range, view } from './state.ts';
import { Canvas, hideTip, openRoot, RootCard, threadOf, ticks, tip } from './ui.tsx';
import { queue, type Steps } from './views/Threads.tsx';
import type { Id } from '../../src/recording.ts';

const L = 88, R = 14, NAMES = 16, PLOT = 70, QUEUE = 24, STRIP = 12, AXIS = 16, N = 1600;

/** Time of each of N columns that a list of spans covers, as a share. */
const cover = (into: Float32Array, t0: number, t1: number, w: number, by = 1) => { for (let k = Math.max(0, Math.floor(t0 / w)); k < N && k * w < t1; k++) into[k] += by * (Math.min(t1, (k + 1) * w) - Math.max(t0, k * w)) / w; };
const width = () => (data.rec.meta.end || 1) / N;
/** For each thread: the share of each column that it ran, and that it collected garbage. */
const busy = once(() => { const { rec, graph: g } = a, w = width(); return rec.threads.map((_, th) => {
  const run = new Float32Array(N), gc = new Float32Array(N); for (let j = g.trAt[th]; j < g.trAt[th + 1]; j++) cover(run, rec.runs[j].t0, rec.runs[j].t1, w);
  for (let j = g.tpAt[th]; j < g.tpAt[th + 1]; j++) if (rec.pauses[j].kind === 'gc') cover(gc, rec.pauses[j].t0, rec.pauses[j].t1, w);
  return { run, gc, total: run.reduce((x, y) => x + y, 0) / N };
}); });
/** The recorder's log was full: from this time a thread of that process has no runs. */
export const lost = once((): { t: number; threads: Id[] } | undefined => {
  const m = data.rec.meta.gaps.map(g => /Nothing after ([\d,]+) ms is recorded/.exec(g)).find(Boolean); if (!m) return undefined;
  const t = +m[1].replace(/,/g, '') * 1000, g = a.graph; return { t, threads: data.rec.threads.flatMap((x, i) => x.runtime !== 'browser' && g.trAt[i] < g.trAt[i + 1] && data.rec.runs[g.trAt[i + 1] - 1].t1 <= t + 1000 ? [i] : []) };
});
/** The log of the request's own thread was full. */
export const blind = (i: Id) => !!lost()?.threads.includes(threadOf(i));
/** From this time on, nothing is known of the server side of a request: its log was full. */
export const darkFrom = (i: Id): number | undefined => { const g = lost(), r = data.rec.roots, open = (k: Id) => r[k].t1 < 0 || r[k].t1 > (g?.t ?? 0); return g && open(i) && (g.threads.includes(threadOf(i)) || (a.graph.kids.get(i) ?? []).some(k => open(k) && g.threads.includes(threadOf(k)))) ? g.t : undefined; };
const bins = (q: Steps) => { const mean = new Float32Array(N), w = width(); for (let i = 0; i + 1 < q.t.length; i++) if (q.n[i]) cover(mean, q.t[i], q.t[i + 1], w, q.n[i]); return mean; };
const waiting = (ids?: Set<Id>) => { const of = (g: string) => queue(s => GROUP_OF[s.cause] === g, ids), b = of('blocked'), h = of('held'); return { blocked: bins(b), held: bins(h), b, h }; };
const all = once(() => waiting());
const depth = (q: Steps, t: number) => { let lo = 0, hi = q.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (q.t[m] <= t) lo = m + 1; else hi = m; } return lo ? q.up[lo - 1] : 0; };

export function Overview() {
  const { rec } = data, end = rec.meta.end || 1, threads = rec.threads.map((t, i) => ({ t, i })).filter(x => busy()[x.i].total > 0).sort((x, y) => busy()[y.i].total - busy()[x.i].total).slice(0, 3);
  const Q = NAMES + PLOT + 5, TH = Q + QUEUE + 4, H = TH + threads.length * (STRIP + 3) + AXIS, threadY = (k: number) => TH + k * (STRIP + 3);
  const time = rec.roots.map((_, i) => Math.max(elapsed(i), 10)), low = Math.log10(Math.min(...time, 1e3)) - 0.08, high = Math.log10(time.reduce((x, y) => Math.max(x, y), low + 1)) + 0.08;
  const y = (us: number) => NAMES + PLOT - (Math.log10(Math.max(us, 10)) - low) / (high - low || 1) * PLOT;
  let W = 1000; const x = (t: number) => L + t / end * (W - L - R), T = (px: number) => Math.max(0, Math.min(end, (px - L) / (W - L - R) * end));
  const top = runs().filter(e => e.t1 - e.t0 >= 3000).slice(0, 5), wide = runs().filter(e => e.t1 - e.t0 >= end / 1000).slice(0, 200);
  // The order in which dots are drawn: requests that waited for others last, so that they are on top.
  const order = rec.roots.map((_, i) => i).sort((p, q) => main[q] - main[p]);
  const [hover, setHover] = createSignal<{ x: number; root: Id; e?: Event }>(), [drag, setDrag] = createSignal<[number, number]>();
  const chosen = () => eventOf(at('s'));
  /** The lanes of the lit requests alone. */
  const part = createMemo(() => { const l = lit(); if (!l) return undefined; const g = a.graph, own = rec.threads.map(() => new Float32Array(N)), w = width(); for (const i of l.ids) for (let j = g.rnAt[i]; j < g.rnAt[i + 1]; j++) for (let k = g.nrAt[g.rn[j]]; k < g.nrAt[g.rn[j] + 1]; k++) { const r = rec.runs[g.nr[k]]; cover(own[r.thread], r.t0, r.t1, w); } return { own, q: waiting(l.ids) }; });
  const mean = (b: Float32Array, q: number, n: number) => { const s0 = Math.floor(q / n * N), s1 = Math.max(s0 + 1, Math.floor((q + 1) / n * N)); let v = 0; for (let s = s0; s < s1; s++) v += b[s]; return v / (s1 - s0); };
  /** Where each name goes: over its event, pushed right or left so that no two touch. */
  let names: { e: Event; x: number; w: number; t: string }[] = [];
  const place = (c: CanvasRenderingContext2D) => {
    names = [...top].sort((p, q) => p.t0 - q.t0).map(e => { const n = brief(bareName(e)), t = `${n.length > 26 ? n.slice(0, 25) + '…' : n} ${ms(e.t1 - e.t0)}`; return { e, t, w: c.measureText(t).width + 8, x: x(e.t0) - 4 }; });
    for (let i = 1; i < names.length; i++) names[i].x = Math.max(names[i].x, names[i - 1].x + names[i - 1].w + 8);
    for (let i = names.length - 1, edge = W - 4; i >= 0; i--) { names[i].x = Math.min(names[i].x, edge - names[i].w); edge = names[i].x - 8; }
  };

  const draw = (c: CanvasRenderingContext2D, w: number) => {
    W = w; const p = P(), sc = S.scope(), l = lit(), sel = view() === 'request' ? S.root() : -1, hue = GROUPS.map(g => p[g]), pw = w - L - R, n = Math.max(1, Math.round(pw / 2)), step = pw / n, on = chosen();
    c.lineWidth = 1; c.textAlign = 'right';
    for (let e = Math.ceil(low), last = Infinity; e <= high; e++) { const v = y(10 ** e); c.strokeStyle = p.grid; c.beginPath(); c.moveTo(L, v + 0.5); c.lineTo(w - R, v + 0.5); c.stroke(); if (last - v >= 13) { c.fillStyle = p.subtle; c.fillText(ms(10 ** e), L - 8, v); last = v; } }
    // The five events, through every lane.
    place(c); const near = (e: Event) => !l || e === on || e.victims.some(v => l.ids.has(v.root)) || l.ids.has(e.root);
    const marks = on && on.resource < 0 && !top.includes(on) ? [...top, on] : top;
    for (const e of marks) { c.globalAlpha = e === on ? 0.34 : near(e) ? 0.17 : 0.06; c.fillStyle = p.blocked; c.fillRect(x(e.t0), NAMES, Math.max(2, x(e.t1) - x(e.t0)), H - AXIS - NAMES); }
    for (const m of names) { c.globalAlpha = near(m.e) ? 1 : 0.45; c.strokeStyle = p.blocked; const px = x(m.e.t0) + Math.max(2, x(m.e.t1) - x(m.e.t0)) / 2; c.beginPath(); c.moveTo(Math.max(m.x + 4, Math.min(m.x + m.w - 4, px)), NAMES - 3); c.lineTo(px, NAMES + 2); c.stroke(); c.textAlign = 'left'; c.fillStyle = m.e === on ? p.accent : p.ink; c.fillText(m.t, m.x + 4, 7); }
    // Requests.
    const thin = rec.roots.length <= 3000;
    for (const pass of [0, 1]) for (const i of order) {
      const shown = !!sc.has[i] && (!l || l.ids.has(i)); if (+shown !== pass) continue;
      const g = GROUPS[main[i]], strong = g === 'blocked' || g === 'held', px = x(rec.roots[i].t0), py = y(time[i]); c.fillStyle = shown ? hue[main[i]] : p.faint;
      if (thin) { c.globalAlpha = shown ? 0.3 : 0.08; const e = x(rec.roots[i].t0 + time[i]); if (e - px > 3) c.fillRect(px, py - 0.75, e - px, 1.5); }
      c.globalAlpha = !shown ? 0.16 : strong || l ? 0.95 : 0.5; c.beginPath(); c.arc(px, py, shown && (strong || l) ? 2.9 : 2.3, 0, 7); c.fill();
    }
    c.globalAlpha = 1;
    if (sel >= 0) { c.beginPath(); c.arc(x(rec.roots[sel].t0), y(time[sel]), 5.5, 0, 7); c.fillStyle = hue[main[sel]]; c.fill(); c.lineWidth = 2; c.strokeStyle = p.accent; c.stroke(); }
    // How many waited: behind other work, and for a holder on top of it.
    const q = all(), k = part()?.q, most = Math.max(1, ...Array.from({ length: n }, (_, i) => mean(q.blocked, i, n) + mean(q.held, i, n)));
    const stack = (z: typeof q, alpha: number) => { for (let i = 0; i < n; i++) { const b = mean(z.blocked, i, n) / most * (QUEUE - 2), h = mean(z.held, i, n) / most * (QUEUE - 2); c.globalAlpha = alpha; if (b) { c.fillStyle = p.blocked; c.fillRect(L + i * step, Q + QUEUE - b, step + 0.3, b); } if (h) { c.fillStyle = p.held; c.fillRect(L + i * step, Q + QUEUE - b - h, step + 0.3, h); } } };
    stack(q, k ? 0.18 : 0.9); if (k) stack(k, 0.95); c.globalAlpha = 1; c.fillStyle = p.line; c.fillRect(L, Q + QUEUE, pw, 1);
    c.fillStyle = p.subtle; c.textAlign = 'right'; c.fillText(q.b.max + q.h.max ? `up to ${Math.max(q.b.max, q.h.max)} wait` : 'none wait', L - 8, Q + QUEUE / 2 + 2);
    // Threads.
    threads.forEach(({ t, i }, z) => {
      const ty = threadY(z), b = busy()[i], own = part()?.own[i]; c.fillStyle = p.grid; c.fillRect(L, ty, pw, STRIP);
      for (let s = 0; s < n; s++) { const h = Math.min(1, mean(b.run, s, n)) * STRIP, gh = Math.min(1, mean(b.gc, s, n)) * STRIP; c.globalAlpha = own ? 0.5 : 1; c.fillStyle = p.busy; c.fillRect(L + s * step, ty + STRIP - h, step + 0.3, h); if (gh > 0.4) { c.fillStyle = colorOf('gc'); c.fillRect(L + s * step, ty + STRIP - gh, step + 0.3, gh); } if (own) { const o = Math.min(1, mean(own, s, n)) * STRIP; if (o > 0.2) { c.globalAlpha = 1; c.fillStyle = p.work; c.fillRect(L + s * step, ty + STRIP - o, step + 0.3, o); } } }
      for (const e of wide) if (e.thread === i) { c.globalAlpha = near(e) ? 1 : 0.25; c.fillStyle = p.blocked; c.fillRect(x(e.t0), ty, Math.max(1.5, x(e.t1) - x(e.t0)), STRIP); }
      c.globalAlpha = 1; const g = lost(); if (g?.threads.includes(i)) { const gx = x(g.t); c.fillStyle = p.page; c.fillRect(gx, ty, w - R - gx, STRIP); c.save(); c.beginPath(); c.rect(gx, ty, w - R - gx, STRIP); c.clip(); c.strokeStyle = p.strong; c.beginPath(); for (let v = gx - STRIP; v < w - R; v += 6) { c.moveTo(v, ty + STRIP); c.lineTo(v + STRIP, ty); } c.stroke(); c.restore(); const text = 'Not recorded: the log was full', tw = c.measureText(text).width; if (w - R - gx > tw + 16) { c.fillStyle = p.page; c.fillRect(gx + 8, ty, tw + 8, STRIP); c.fillStyle = p.subtle; c.textAlign = 'left'; c.fillText(text, gx + 12, ty + STRIP / 2 + 0.5); } }
      c.fillStyle = p.subtle; c.textAlign = 'right'; c.fillText(`${threadName(i) === t.name ? t.name.replace(/^Thread-/, 'thr ').slice(0, 7) : t.pid} ${pct(b.total)}`, L - 8, ty + STRIP / 2 + 0.5);
    });
    c.fillStyle = p.subtle; for (const t of ticks(0, end, w / 130)) { c.textAlign = t === 0 ? 'left' : x(t) > w - 50 ? 'right' : 'center'; c.fillText(ms(t), x(t), H - 7); }
    const r = drag() ?? sc.range;
    if (r) { const x0 = x(r[0]), x1 = x(r[1]), y0 = NAMES - 1; c.fillStyle = p.page; c.globalAlpha = 0.6; c.fillRect(L, y0, x0 - L, H - AXIS - y0); c.fillRect(x1, y0, w - R - x1, H - AXIS - y0); c.globalAlpha = 1; c.strokeStyle = p.accent; c.lineWidth = 1.5; c.strokeRect(x0, y0, Math.max(2, x1 - x0), H - AXIS - y0 - 1); }
  };
  /** The cursor is on a layer of its own, so that a move of the pointer does not draw 1,000 dots again. */
  const over = (c: CanvasRenderingContext2D) => {
    const h = hover(); if (!h || drag()) return; const p = P();
    if (h.e) { c.globalAlpha = 0.25; c.fillStyle = p.blocked; c.fillRect(x(h.e.t0), NAMES, Math.max(2, x(h.e.t1) - x(h.e.t0)), H - AXIS - NAMES); c.globalAlpha = 1; const m = names.find(m => m.e === h.e); if (m) { c.strokeStyle = p.ink; c.beginPath(); c.moveTo(m.x + 4, 13.5); c.lineTo(m.x + m.w - 4, 13.5); c.stroke(); } }
    c.strokeStyle = p.ink; c.globalAlpha = 0.45; c.beginPath(); c.moveTo(Math.round(h.x) + 0.5, NAMES); c.lineTo(Math.round(h.x) + 0.5, H - AXIS); c.stroke(); c.globalAlpha = 1;
    const t = ms(T(h.x)), tw = c.measureText(t).width + 8, tx = Math.max(L, Math.min(W - R - tw, h.x - tw / 2)); c.fillStyle = p.ink; c.fillRect(tx, H - AXIS + 1, tw, 14); c.fillStyle = p.panel; c.textAlign = 'left'; c.fillText(t, tx + 4, H - 7);
    if (h.root >= 0) { c.beginPath(); c.arc(x(rec.roots[h.root].t0), y(time[h.root]), 5.5, 0, 7); c.fillStyle = p[GROUPS[main[h.root]]]; c.fill(); c.lineWidth = 2; c.strokeStyle = p.ink; c.stroke(); }
  };

  const near = (px: number, py: number) => { let b = -1, d = 81; const sc = S.scope(); for (let i = 0; i < time.length; i++) { if (!sc.has[i]) continue; const dx = x(rec.roots[i].t0) - px, dy = y(time[i]) - py, q = dx * dx + dy * dy; if (q < d) { d = q; b = i; } } return b; };
  /** What is under the pointer: a name, a request, or a block on a thread. */
  const hit = (px: number, py: number): { root: Id; e?: Event; th?: Id } => {
    if (py < NAMES) { const m = names.find(m => px >= m.x && px <= m.x + m.w); return { root: -1, e: m?.e }; }
    if (py < Q) return { root: near(px, py) };
    if (py < TH) return { root: -1 };
    const t = threads[Math.floor((py - TH) / (STRIP + 3))]; return { root: -1, th: t?.i, e: t && wide.find(e => e.thread === t.i && T(px - 2) <= e.t1 && T(px + 2) >= e.t0) };
  };
  const pos = (e: PointerEvent | MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  let from = -1;
  const down = (e: PointerEvent) => { const p = pos(e); if (e.button || p[0] < L - 4 && p[1] > NAMES) return; from = p[0]; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent) => {
    const [px, py] = pos(e);
    if (from >= 0) { if (drag() || Math.abs(px - from) > 4) { hideTip(); setHover(undefined); const p = T(from), q = T(px); setDrag([Math.min(p, q), Math.max(p, q)]); } return; }
    if (px < L && py > NAMES) { setHover(undefined); return hideTip(); }
    const h = hit(px, py), t = T(px); setHover({ x: Math.min(W - R, Math.max(L, px)), root: h.root, e: h.e }); (e.currentTarget as HTMLElement).style.cursor = h.root >= 0 || h.e ? 'pointer' : 'crosshair';
    if (h.root >= 0) tip(e, () => <RootCard i={h.root} />, 340);
    else if (h.e) { const v = h.e; tip(e, () => <EventTip e={v} />, 320); }
    else if (h.th !== undefined) { const g = lost(), i = h.th; tip(e, () => <><b>Thread {threadName(i)}</b><div>{g?.threads.includes(i) && t > g.t ? 'Not recorded here: the log of the recorder was full.' : `${pct(busy()[i].total)} busy over the recording.`}</div></>); }
    else if (py >= Q) { const q = all(); tip(e, () => <><b>At {ms(t)}</b><div class="kv"><span>Ready, behind other work</span><span>{q.b.n.length && depth(q.b, t) ? 'up to ' : ''}{count(depth(q.b, t))}</span><span>For a lock, a pool or a shared call</span><span>{count(depth(q.h, t))}</span></div></>, 280); }
    else hideTip();
  };
  const up = (e: PointerEvent) => {
    const d = drag(), was = from; from = -1; setDrag(undefined);
    if (d) { if (d[1] - d[0] > end / 2000) go({ t: range(d[0], d[1]), q: undefined }); return; }
    if (was < 0) return;
    const [px, py] = pos(e), h = hit(px, py);
    if (h.root >= 0) openRoot(h.root); else if (h.e) { hideTip(); go({ v: 'who', s: `b:${h.e.i}`, p: undefined }); } else if (at('t')) go({ t: undefined, q: undefined });
  };
  const cancel = (e: KeyboardEvent) => { if (e.key === 'Escape' && drag()) { from = -1; setDrag(undefined); } };
  onMount(() => { addEventListener('keydown', cancel); onCleanup(() => removeEventListener('keydown', cancel)); });
  /** Left and right go through the named runs, Enter opens one. */
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter') { const v = hover()?.e; if (v) go({ v: 'who', s: `b:${v.i}`, p: undefined }); return !!v; }
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d || !names.length) return false;
    const k = names.findIndex(m => m.e === hover()?.e), n = names[k < 0 ? 0 : Math.max(0, Math.min(names.length - 1, k + d))]; setHover({ x: x((n.e.t0 + n.e.t1) / 2), root: -1, e: n.e }); return true;
  };
  const mix = createMemo(() => { const n = GROUPS.map(() => 0); for (const i of S.scope().ids) n[main[i]]++; return n; });

  return <section class="over">
    <div class="overkey"><span class="sub">Each dot is one {noun(1)}, by what it waited for. A queue or a holder counts first, from a quarter of the time.</span>
      <For each={GROUPS}>{(g, i) => <span class="key" classList={{ zero: !mix()[i()] }}><i class="dot" style={{ background: P()[g] }} />{GROUP_TEXT[g]} <b class="num" style={{ 'min-width': `${count(data.rec.roots.length).length}ch` }}>{count(mix()[i()])}</b></span>}</For>
      <span class="grow" /><span class="sub cut"><Show when={lit()} fallback="Drag to choose a time range.">{l => `In color: ${l().what}`}</Show></span></div>
    <div class="stack"><Canvas h={H} draw={draw} label={`${count(rec.roots.length)} ${noun()} over ${ms(end)}. The longest waits were behind ${top.map(e => `${bareName(e)}, ${ms(e.t1 - e.t0)}`).join('; ')}.`} />
      <Canvas h={H} draw={over} label="The recording over time. Left and right step through the longest runs, Enter opens one." class="overplot" keys={keys} onBlur={() => setHover(undefined)} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { setHover(undefined); hideTip(); }} /></div>
  </section>;
}
/** An event in a tip: who ran, for how long, and who waited. */
export const EventTip = (p: { e: Event }) => <><b>{p.e.name} <span class="right">{ms(p.e.t1 - p.e.t0)}</span></b><div class="sub">{whoRan(p.e)} · at {ms(p.e.t0)}</div><div>{count(p.e.victims.length)} {noun(p.e.victims.length)} waited {ms(p.e.waited)} in all.</div></>;
