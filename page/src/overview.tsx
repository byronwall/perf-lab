/** The pinned overview: every request over the time of the recording, and how busy each thread was. */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { a, count, data, elapsed, main, ms, noun, pct, S, threadName } from './data.ts';
import { colorOf, GROUP_TEXT, GROUPS, P } from './look.ts';
import { at, go, range, view } from './state.ts';
import { Canvas, hideTip, openRoot, RootCard, ticks, tip } from './ui.tsx';
import type { Id } from '../../src/recording.ts';

const L = 84, R = 14, TOP = 8, PLOT = 104, STRIP = 13, AXIS = 18, LONG = 50_000;

/** For each thread, in 1,200 columns: the share of time it ran and the share it collected garbage. And its blocks over 50 ms. */
const busy = createMemoOnce(() => {
  const { rec, graph: g } = a, N = 1200, end = rec.meta.end || 1, w = end / N;
  return rec.threads.map((_, th) => {
    const run = new Float32Array(N), gc = new Float32Array(N), long: [number, number][] = [];
    const add = (into: Float32Array, t0: number, t1: number) => { for (let k = Math.max(0, Math.floor(t0 / w)); k < N && k * w < t1; k++) into[k] += (Math.min(t1, (k + 1) * w) - Math.max(t0, k * w)) / w; };
    let b0 = -1, b1 = -1;
    for (let j = g.trAt[th]; j < g.trAt[th + 1]; j++) { const r = rec.runs[j]; add(run, r.t0, r.t1); if (r.t0 - b1 <= 100) b1 = r.t1; else { if (b1 - b0 >= LONG) long.push([b0, b1]); b0 = r.t0; b1 = r.t1; } }
    if (b1 - b0 >= LONG) long.push([b0, b1]);
    for (let j = g.tpAt[th]; j < g.tpAt[th + 1]; j++) if (rec.pauses[j].kind === 'gc') add(gc, rec.pauses[j].t0, rec.pauses[j].t1);
    return { run, gc, long, total: run.reduce((x, y) => x + y, 0) / N };
  });
});
function createMemoOnce<T>(f: () => T) { let v: T | undefined; return () => v ??= f(); }

export function Overview() {
  const { rec } = data, end = rec.meta.end || 1, threads = rec.threads.map((t, i) => ({ t, i })).filter(x => busy()[x.i].total > 0).sort((x, y) => busy()[y.i].total - busy()[x.i].total).slice(0, 4);
  const H = TOP + PLOT + 6 + threads.length * (STRIP + 3) + AXIS;
  const all = rec.roots.map((_, i) => Math.max(elapsed(i), 10)), low = Math.log10(Math.min(...all, 1e3)) - 0.05, high = Math.log10(Math.max(...all, low + 1)) + 0.05;
  const y = (us: number) => TOP + PLOT - (Math.log10(Math.max(us, 10)) - low) / (high - low || 1) * PLOT;
  let W = 1000; const x = (t: number) => L + t / end * (W - L - R), T = (px: number) => Math.max(0, Math.min(end, (px - L) / (W - L - R) * end));
  const lit = createMemo(() => { const f = S.finding(); return f && f.roots.length && (view() === 'findings' || view() === 'request') ? new Set(f.roots) : undefined; });
  const [hover, setHover] = createSignal<Id>(-1), [drag, setDrag] = createSignal<[number, number]>();

  const draw = (c: CanvasRenderingContext2D, w: number) => {
    W = w; const p = P(), sc = S.scope(), on = lit(), sel = view() === 'request' ? S.root() : -1, hue = GROUPS.map(g => p[g]);
    c.fillStyle = p.subtle; c.strokeStyle = p.grid; c.lineWidth = 1; c.textAlign = 'right';
    for (let e = Math.ceil(low); e <= high; e++) { const v = y(10 ** e); c.beginPath(); c.moveTo(L, v + 0.5); c.lineTo(w - R, v + 0.5); c.stroke(); c.fillText(ms(10 ** e), L - 8, v); }
    // The largest group last would hide the others, so draw in time order with some see-through.
    for (const pass of [0, 1]) for (let i = 0; i < rec.roots.length; i++) {
      const shown = sc.has[i] && (!on || on.has(i));
      if (+shown !== pass) continue;
      c.globalAlpha = shown ? 0.82 : 0.13; c.fillStyle = shown ? hue[main[i]] : p.faint;
      c.beginPath(); c.arc(x(rec.roots[i].t0), y(all[i]), on && shown ? 3 : 2.6, 0, 7); c.fill();
    }
    c.globalAlpha = 1;
    for (const i of [sel, hover()]) if (i >= 0) { c.beginPath(); c.arc(x(rec.roots[i].t0), y(all[i]), 5.5, 0, 7); c.fillStyle = hue[main[i]]; c.fill(); c.lineWidth = 2; c.strokeStyle = i === sel ? p.accent : p.ink; c.stroke(); }
    threads.forEach(({ t, i }, k) => {
      const top = TOP + PLOT + 6 + k * (STRIP + 3), b = busy()[i], pw = w - L - R, n = Math.max(1, Math.round(pw / 2));
      c.fillStyle = p.grid; c.fillRect(L, top, pw, STRIP);
      for (let q = 0; q < n; q++) { const s0 = Math.floor(q / n * 1200), s1 = Math.max(s0 + 1, Math.floor((q + 1) / n * 1200)); let v = 0, gv = 0; for (let s = s0; s < s1; s++) { v += b.run[s]; gv += b.gc[s]; } v /= s1 - s0; gv /= s1 - s0; const h = Math.min(1, v) * STRIP; c.fillStyle = p.busy; c.fillRect(L + q / n * pw, top + STRIP - h, pw / n + 0.4, h); if (gv > 0.03) { c.fillStyle = colorOf('gc'); const gh = Math.min(1, gv) * STRIP; c.fillRect(L + q / n * pw, top + STRIP - gh, pw / n + 0.4, gh); } }
      c.fillStyle = p.blocked; for (const [s, e] of b.long) c.fillRect(x(s), top, Math.max(2, x(e) - x(s)), STRIP);
      c.fillStyle = p.subtle; c.textAlign = 'right'; c.fillText(threads.length > 1 ? `${threadName(i) === t.name ? t.name.replace(/^Thread-/, 'thr ').slice(0, 7) : t.pid} ${pct(b.total)}` : `busy ${pct(b.total)}`, L - 8, top + STRIP / 2 + 0.5);
    });
    c.fillStyle = p.subtle; for (const t of ticks(0, end, w / 130)) { c.textAlign = t === 0 ? 'left' : x(t) > w - 50 ? 'right' : 'center'; c.fillText(ms(t), x(t), H - 7); }
    const r = drag() ?? sc.range;
    if (r) { const x0 = x(r[0]), x1 = x(r[1]); c.fillStyle = p.page; c.globalAlpha = 0.55; c.fillRect(L, TOP - 4, x0 - L, H - AXIS - TOP + 4); c.fillRect(x1, TOP - 4, w - R - x1, H - AXIS - TOP + 4); c.globalAlpha = 1; c.strokeStyle = p.accent; c.lineWidth = 1.5; c.strokeRect(x0, TOP - 4, Math.max(2, x1 - x0), H - AXIS - TOP + 3); }
  };

  const near = (px: number, py: number) => { let b = -1, d = 81; const sc = S.scope(); for (let i = 0; i < all.length; i++) { if (!sc.has[i]) continue; const dx = x(rec.roots[i].t0) - px, dy = y(all[i]) - py, q = dx * dx + dy * dy; if (q < d) { d = q; b = i; } } return b; };
  const pos = (e: PointerEvent | MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  let from = -1;
  const down = (e: PointerEvent) => { if (e.button) return; from = pos(e)[0]; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent) => {
    const [px, py] = pos(e);
    if (from >= 0) { if (drag() || Math.abs(px - from) > 4) { hideTip(); setHover(-1); const p = T(from), q = T(px); setDrag([Math.min(p, q), Math.max(p, q)]); } return; }
    const i = near(px, py); setHover(i);
    if (i >= 0) tip(e, () => <RootCard i={i} />, 340);
    else { const k = Math.floor((py - TOP - PLOT - 6) / (STRIP + 3)), t = threads[k]; if (py > TOP + PLOT + 6 && t) { const b = busy()[t.i], g = b.long.find(([s, z]) => T(px - 2) <= z && T(px + 2) >= s); tip(e, () => <><b>Thread {threadName(t.i)}</b><div>{pct(b.total)} busy over the recording. {b.long.length ? `${b.long.length} blocks over 50 ms.` : 'No block over 50 ms.'}</div><Show when={g}><div>Here it ran for {ms(g![1] - g![0])} with no gap.</div></Show></>); } else hideTip(); }
  };
  const up = (e: PointerEvent) => {
    const d = drag(), was = from; from = -1; setDrag(undefined);
    if (d) { if (d[1] - d[0] > end / 2000) go({ t: range(d[0], d[1]), q: undefined }); return; }
    if (was < 0) return;
    const i = near(...pos(e) as [number, number]);
    if (i >= 0) openRoot(i); else if (at('t')) go({ t: undefined, q: undefined });
  };
  const cancel = (e: KeyboardEvent) => { if (e.key === 'Escape' && drag()) { from = -1; setDrag(undefined); } };
  onMount(() => { addEventListener('keydown', cancel); onCleanup(() => removeEventListener('keydown', cancel)); });
  const mix = createMemo(() => { const n = GROUPS.map(() => 0); for (const i of S.scope().ids) n[main[i]]++; return n; });

  return <section class="over">
    <div class="overkey"><span class="sub">Each dot is one {noun(1)}, at its start and its elapsed time. Its color is what it waited for most.</span>
      <For each={GROUPS}>{(g, i) => <span class="key" classList={{ zero: !mix()[i()] }}><i class="dot" style={{ background: P()[g] }} />{GROUP_TEXT[g]} <b class="num" style={{ 'min-width': `${count(data.rec.roots.length).length}ch` }}>{count(mix()[i()])}</b></span>}</For>
      <span class="grow" /><span class="sub">Drag to choose a time range.</span></div>
    <Canvas h={H} draw={draw} label={`${count(rec.roots.length)} ${noun()} over ${ms(end)}`} class="overplot" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { setHover(-1); hideTip(); }} />
  </section>;
}
