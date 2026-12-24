/** Samples as a flame graph. One tree per set of weights; functions are joined over their lines. */
import { createMemo, createSignal, For, Show } from 'solid-js';
import { noun, a, data, fileOf, fnName, isOwn, ms, S } from './data.ts';
import { colorOf, inkOn, mix, P } from './look.ts';
import { at, go } from './state.ts';
import { hideTip, Seg, tip } from './ui.tsx';
import type { Id } from '../../src/recording.ts';
import { createRoot } from 'solid-js';

export type Weight = { /** All CPU. */ all: number; /** On the path of the request that ran it. */ own: number; /** While another request was ready and waited. */ other: number; /** How long the others waited in that time, all of them added up. */ cost: number };
type Win = [number, number][];
const joined = (w: Win): Win => { w.sort((x, y) => x[0] - y[0]); const out: Win = []; for (const x of w) { const l = out[out.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push([x[0], x[1]]); } return out; };
/** For each sample: how much of it was on the path of its own request, and how much of it made another request wait. */
export const delaying = createMemoLater(() => {
  const { samples, threads } = data.rec, own: Win[] = threads.map(() => []), other: Win[] = threads.map(() => []), edges: [number, number][][] = threads.map(() => []);
  for (const i of S.scope().ids) for (const s of a.ledger(i).segs) if (s.thread >= 0 && s.by.node >= 0) { if (s.cause === 'queued') { other[s.thread].push([s.t0, s.t1]); edges[s.thread].push([s.t0, 1], [s.t1, -1]); } else if (s.cause === 'run' || s.cause === 'self' || s.doing === 'run') own[s.thread].push([s.t0, s.t1]); }
  const O = own.map(joined), X = other.map(joined), out = { own: new Float64Array(samples.length), other: new Float64Array(samples.length), cost: new Float64Array(samples.length) };
  // The waiting time up to each instant: the number of those that wait, added up over time.
  const upTo = edges.map(l => { l.sort((x, y) => x[0] - y[0]); const t = new Float64Array(l.length), sum = new Float64Array(l.length), n = new Int32Array(l.length); let d = 0, s = 0; l.forEach(([at, by], i) => { if (i) s += d * (at - l[i - 1][0]); d += by; t[i] = at; sum[i] = s; n[i] = d; }); return (at: number) => { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= at) lo = m + 1; else hi = m; } return lo ? sum[lo - 1] + n[lo - 1] * (at - t[lo - 1]) : 0; }; });
  const over = (w: Win, at: number[], th: number, t0: number, t1: number) => { while (at[th] < w.length && w[at[th]][1] <= t0) at[th]++; let o = 0; for (let k = at[th]; k < w.length && w[k][0] < t1; k++) o += Math.min(w[k][1], t1) - Math.max(w[k][0], t0); return o; };
  const p = threads.map(() => 0), q = threads.map(() => 0);
  samples.forEach((s, i) => { out.own[i] = over(O[s.thread], p, s.thread, s.t - s.us, s.t); out.other[i] = over(X[s.thread], q, s.thread, s.t - s.us, s.t); out.cost[i] = upTo[s.thread](s.t) - upTo[s.thread](s.t - s.us); });
  return out;
});
function createMemoLater<T>(f: () => T) { let m: (() => T) | undefined; return () => (m ??= createRootMemo(f))(); }
const createRootMemo = <T,>(f: () => T) => createRoot(() => createMemo(f));

/** A sample of a thread that slept is not CPU. */
const offCpu = (stack: Id) => { const s = data.rec.stacks[stack]; return !!s?.length && data.rec.frames[s[s.length - 1]].name === '(off CPU)'; };
/** Weights by stack, for the samples in a window on some threads. */
export function weigh(win?: [number, number], thread?: Id): Map<Id, Weight> {
  const d = delaying(), out = new Map<Id, Weight>();
  data.rec.samples.forEach((s, i) => {
    if (offCpu(s.stack)) return;
    if (thread !== undefined && s.thread !== thread) return;
    const t0 = s.t - s.us, k = win ? Math.max(0, Math.min(s.t, win[1]) - Math.max(t0, win[0])) / (s.us || 1) : 1; if (!k) return;
    const w = out.get(s.stack) ?? { all: 0, own: 0, other: 0, cost: 0 }; w.all += s.us * k; w.own += d.own[i] * k; w.other += d.other[i] * k; w.cost += d.cost[i] * k; out.set(s.stack, w);
  });
  return out;
}
type Fl = Weight & { key: string; f: Id; kids: Map<string, Fl>; depth: number };
export const fnKey = (f: Id) => { const x = data.rec.frames[f]; const n = data.names[f]; return n ? `${n}|${x.file}` : x.name === '(anonymous)' ? `${x.name}|${x.file}|${x.line}` : `${x.name}|${x.file}`; };
/** A stack without the library: the user's functions, and the library function that each one calls. A stack with none of the user's
 *  code keeps its first frame. */
const folds = new Map<Id, Id[]>();
const fold = (s: Id): Id[] => { let had = folds.get(s); if (!had) { const st = data.rec.stacks[s] ?? [], own = st.map(f => isOwn(data.rec.frames[f])); folds.set(s, had = own.includes(true) ? st.filter((_, i) => own[i] || own[i - 1]) : st.slice(0, 1)); } return had; };
function tree(ws: Map<Id, Weight>, full: boolean): Fl {
  const root: Fl = { key: '', f: -1, kids: new Map(), depth: 0, all: 0, own: 0, other: 0, cost: 0 }, add = (n: Fl, w: Weight) => { n.all += w.all; n.own += w.own; n.other += w.other; n.cost += w.cost; };
  for (const [s, w] of ws) { let n = root; add(n, w); for (const f of full ? data.rec.stacks[s] ?? [] : fold(s)) { const k = fnKey(f); let c = n.kids.get(k); if (!c) n.kids.set(k, c = { key: k, f, kids: new Map(), depth: n.depth + 1, all: 0, own: 0, other: 0, cost: 0 }); add(c, w); n = c; } }
  return root;
}
/** Time of each of the user's functions: its own code and the library code that it calls, but not the user's functions that it calls. */
export function functions(ws: Map<Id, Weight>): (Weight & { f: Id })[] {
  const by = new Map<string, Weight & { f: Id }>();
  for (const [s, w] of ws) { const f = (data.rec.stacks[s] ?? []).findLast(f => isOwn(data.rec.frames[f])); if (f !== undefined) { const k = fnKey(f), x = by.get(k); if (x) { x.all += w.all; x.own += w.own; x.other += w.other; x.cost += w.cost; } else by.set(k, { f, ...w }); } }
  return [...by.values()];
}
/** For each root that waited: how long it waited while the function itself, or the library code that it calls, ran. */
const paid = new Map<string, Map<Id, number>>();
export function payers(f: Id): Map<Id, number> {
  const k = fnKey(f), id = `${k}|${S.scope().range}|${S.scope().kind}`, had = paid.get(id); if (had) return had;
  const { samples, stacks, threads } = data.rec, is = stacks.map(s => { const o = s.findLast(x => isOwn(data.rec.frames[x])); return o !== undefined && fnKey(o) === k; }), win: Win[] = threads.map(() => []), out = new Map<Id, number>();
  for (const s of samples) if (is[s.stack]) win[s.thread].push([s.t - s.us, s.t]);
  const W = win.map(joined);
  for (const i of S.scope().ids) { let us = 0; for (const s of a.ledger(i).segs) if (s.cause === 'queued' && s.thread >= 0 && s.by.node >= 0) { const w = W[s.thread]; let lo = 0, hi = w.length; while (lo < hi) { const m = (lo + hi) >> 1; if (w[m][1] <= s.t0) lo = m + 1; else hi = m; } for (; lo < w.length && w[lo][0] < s.t1; lo++) us += Math.min(w[lo][1], s.t1) - Math.max(w[lo][0], s.t0); } if (us > 0) out.set(i, us); }
  paid.set(id, out); return out;
}
export const delayOf = (w: Weight) => Math.min(w.all, w.own + w.other);

const ROW = 20;
export function Flame(p: { ws: Map<Id, Weight>; /** Width: all CPU, or only the CPU that delayed someone. */ mode: 'all' | 'delay'; width: number; rows?: number }) {
  const [zoom, setZoom] = createSignal<string[]>([]);
  const root = createMemo(() => tree(p.ws, at('l') === 'all')), val = (n: Weight) => p.mode === 'all' ? n.all : delayOf(n);
  const cells = createMemo(() => {
    const out: { n: Fl; x: number; w: number; path: string[]; up: boolean }[] = [];
    let base = root(); const lead: Fl[] = [];
    for (const k of zoom()) { const c = base.kids.get(k); if (!c || !val(c)) break; base = c; lead.push(c); }
    const W = p.width, all = val(base) || 1;
    lead.forEach((n, i) => out.push({ n, x: 0, w: W, path: zoom().slice(0, i + 1), up: true }));
    const walk = (n: Fl, x: number, path: string[]) => { for (const c of [...n.kids.values()].sort((q, r) => val(r) - val(q))) { const w = val(c) / all * W; if (w < 0.8) continue; const q = [...path, c.key]; out.push({ n: c, x, w, path: q, up: false }); walk(c, x, q); x += w; } };
    walk(base, 0, lead.map(n => n.key)); return out;
  });
  const depth = createMemo(() => Math.max(1, ...cells().map(c => c.n.depth)));
  const on = () => { const m = /^n:(\d+)$/.exec(at('s') ?? ''); return m ? fnKey(+m[1]) : undefined; };
  const fill = (n: Fl) => { const pal = P(), d = delayOf(n) / (n.all || 1), f = data.rec.frames[n.f]; if (d < 0.05) return pal.wait; const hue = n.cost > n.own ? colorOf('queued') : colorOf('run'); return mix(hue, pal.panel, isOwn(f) ? 0.05 : 0.5); };
  return <div class="flame">
    <Show when={root().all > 0} fallback={<p class="empty">No CPU samples here. {data.rec.samples.length ? 'Choose a wider range.' : 'The recording has none.'}</p>}>
      <svg width={p.width} height={depth() * ROW + 2} role="img" aria-label="Flame graph">
        <For each={cells()}>{c => <g class="hit" opacity={c.up ? 0.55 : 1} onPointerMove={e => tip(e, () => <><b class="mono wrap">{fnName(c.n.f)}</b><div class="sub mono wrap">{fileOf(data.rec.frames[c.n.f])}{data.rec.frames[c.n.f].line > 0 ? `:${data.rec.frames[c.n.f].line}` : ''}</div>
          <div class="kv"><span>CPU, with what it calls</span><span>{ms(c.n.all)}</span><span>On its own request's path</span><span>{ms(c.n.own)}</span><span>Made others wait</span><span>{ms(c.n.cost)}</span></div></>, 290)} onPointerLeave={hideTip} onClick={() => { hideTip(); go({ s: `n:${c.n.f}` }); }} onDblClick={() => { hideTip(); setZoom(c.up ? c.path.slice(0, -1) : c.path); }}>
          <rect x={c.x} y={(c.n.depth - 1) * ROW} width={Math.max(0.6, c.w - 0.8)} height={ROW - 1} fill={fill(c.n)} rx={c.w > 5 ? 2 : 0} stroke={on() === c.n.key ? P().accent : 'none'} stroke-width="2" />
          <Show when={c.w > 34}><text x={c.x + 5} y={(c.n.depth - 1) * ROW + ROW / 2} class="on mono" dominant-baseline="middle" fill={inkOn(fill(c.n))}>{cut(fnName(c.n.f), c.w)}</text></Show></g>}</For>
      </svg></Show>
  </div>;
}
const cut = (t: string, w: number) => { const n = Math.floor((w - 9) / 6.7); return n < 3 ? '' : t.length <= n ? t : t.slice(0, n - 1) + '…'; };
export function FlameKey() { return <div class="reqkey"><span><i class="dot" style={{ background: colorOf('queued') }} />Made another {noun(1)} wait</span><span><i class="dot" style={{ background: colorOf('run') }} />On the path of its own {noun(1)}</span><span><i class="dot" style={{ background: P().wait }} />Delayed nobody</span><span class="sub">Pale: library code. Double-click to zoom.</span></div>; }
export const FlameFrames = () => <Seg of={[['own', 'Your code'], ['all', 'All frames']]} on={at('l') === 'all' ? 'all' : 'own'} pick={l => go({ l: l === 'all' ? l : undefined }, 'replace')} />;
