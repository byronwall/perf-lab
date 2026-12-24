/** The model of the Request view: the ledger as blocks that can be read, and the async steps as a tree of the user's own functions. */
import { blind, darkFrom } from './overview.tsx';
import { CAUSE_TEXT, ready, stackOf, steps as lines, type Cause, type Deep, type Ledger, type Seg } from '../../src/engine/index.ts';
import type { Id } from '../../src/recording.ts';
import { a, callName, addTotals, blamed, data, fileOf, fnName, isOwn, placeOf, type Totals } from './data.ts';
import { GROUP_OF } from './look.ts';

/** One line of the engine's display ledger, with the roots it blames counted. Blocks tile the same time as the segments. */
export type Block = { t0: number; t1: number; cause: Cause; totals: Totals; /** The root it blames most, or -1. */ root: Id; /** How many roots it blames. */ roots: number; /** Its largest segment of that cause. */ seg: Seg; /** The request in which the time passed: this one, or one that it asked. */ at: Id; /** How much of it is an estimate. */ est: number; /** How much of it is short waits added up, and the time in which they lay. */ loose: number; of: [number, number] };
type Line = { t0: number; t1: number; cause: Cause; node: Id; segs: Seg[]; totals: Totals };
/** A line of many short pieces, cut where the time goes to another request. A cut shorter than `min` stays with the one before it. */
function apart(x: Line, min: number): Line[] {
  if ((x.totals[x.cause] ?? 0) >= (x.t1 - x.t0) * 0.75) return [x];
  const cuts: { r: Id; segs: Seg[] }[] = [], long = (c: { segs: Seg[] }) => c.segs[c.segs.length - 1].t1 - c.segs[0].t0 >= min;
  for (const s of x.segs) { const r = (s as Deep).in?.[0] ?? -1, l = cuts[cuts.length - 1]; if (l && l.r === r) l.segs.push(s); else cuts.push({ r, segs: [s] }); }
  const out: typeof cuts = [];
  for (const c of cuts) { const l = out[out.length - 1]; if (l && (l.r === c.r || !long(c) || !long(l))) { if (!long(l)) l.r = c.r; for (const s of c.segs) l.segs.push(s); } else out.push(c); }
  if (out.length < 2) return [x];
  return out.map(({ segs }) => { const totals: Totals = {}; for (const s of segs) totals[s.cause] = (totals[s.cause] ?? 0) + s.t1 - s.t0; const cause = (Object.keys(totals) as Cause[]).reduce((p, q) => totals[q]! > totals[p]! ? q : p); let top = segs.find(s => s.cause === cause)!; for (const s of segs) if (s.cause === cause && s.t1 - s.t0 > top.t1 - top.t0) top = s; return { t0: segs[0].t0, t1: segs[segs.length - 1].t1, cause, node: top.node, segs, totals }; });
}
/** The ledger as blocks. What is shorter than `min` joins the block before it. */
const cut_ = new WeakMap<Ledger, Map<number, Block[]>>();
/** `least` is rounded to steps of a fifth, so that the parts of a view that ask for nearly the same blocks share them. */
export function blocks(L: Ledger, least: number): Block[] {
  const step = Math.round(Math.log(Math.max(1, least)) / Math.log(1.2)); let had = cut_.get(L); if (!had) cut_.set(L, had = new Map());
  let out = had.get(step); if (!out) { if (had.size > 12) had.clear(); had.set(step, out = make(L, 1.2 ** step)); } return out;
}
function make(L: Ledger, min: number): Block[] {
  const out: Block[] = [];
  for (const x of lines(L, min / (L.t1 - L.t0 || 1)).flatMap(x => apart(x, min))) {
    const by = new Map<Id, number>(); let seg = x.segs[0], best = -1;
    for (const s of x.segs) { if (s.cause !== x.cause) continue; if (s.node === x.node && s.t1 - s.t0 > best) { best = s.t1 - s.t0; seg = s; } const b = blamed(s); if (b >= 0) by.set(b, (by.get(b) ?? 0) + s.t1 - s.t0); }
    let root = -1, est = 0, less = 0; const of: [number, number] = [x.t0, x.t1]; for (const s of x.segs) { if (guess(s)) est += s.t1 - s.t0; if (loose(s)) { less += s.t1 - s.t0; of[0] = Math.min(of[0], s.span![0]); of[1] = Math.max(of[1], s.span![1]); } }
    const at = (seg as Deep).in?.at(-1) ?? L.root; for (const [r, us] of by) if (root < 0 || us > by.get(root)!) root = r;
    // One wait after another for the same root, such as the turns of one holder of a pool, is one block.
    const l = out[out.length - 1];
    if (l && l.cause === x.cause && root >= 0 && l.root === root && l.roots === 1 && by.size === 1 && l.at === at) { l.t1 = x.t1; l.est += est; l.loose += less; l.of = [Math.min(l.of[0], of[0]), Math.max(l.of[1], of[1])]; addTotals(l.totals, x.totals); if (seg.t1 - seg.t0 > l.seg.t1 - l.seg.t0) l.seg = seg; }
    else out.push({ t0: x.t0, t1: x.t1, cause: x.cause, totals: { ...x.totals }, root, roots: by.size, seg, at, est, loose: less, of });
  }
  return out;
}

/** How much of a block is its named cause. Under 75% the block is a mix of short pieces, and must say so. */
export const share = (b: Block) => (b.totals[b.cause] ?? 0) / (b.t1 - b.t0 || 1);
export const mixed = (b: Block) => share(b) < 0.75;
/** The time is an estimate: the answer of an I/O had no recorded time. */
export const guess = (s: Seg) => (s.est ?? 0) > 1;
/** Many short waits as one: the length is exact, the place is only somewhere in `span`. */
export const loose = (s: Seg) => !!s.span && s.span[1] - s.span[0] > (s.t1 - s.t0) * 1.1 + 20;
/** Drawn hatched: the length or the place is not exact. */
export const inexact = (b: Block) => Math.max(b.est, b.loose) > (b.t1 - b.t0) * 0.3;
/** The ledger with each call that another recorded process answered opened: each instant is at the deepest request that explains it. */
const opened = new Map<Id, Ledger>();
export const whole = (i: Id): Ledger => { let L = opened.get(i); if (!L) { const g = darkFrom(i), segs = g !== undefined && blind(i) ? a.deep(i).flatMap((s): Deep[] => s.t1 <= g ? [s] : [...(s.t0 < g ? [{ ...s, t1: g }] : []), { ...s, t0: Math.max(s.t0, g), cause: 'unknown', by: { root: -1, resource: -1, node: -1, stack: -1 }, via: undefined, est: undefined, stall: 0, known: 'none' }]) : a.deep(i), totals: Totals = {}; for (const s of segs) totals[s.cause] = (totals[s.cause] ?? 0) + s.t1 - s.t0; opened.set(i, L = { ...a.ledger(i), segs, totals }); if (opened.size > 60) opened.delete(opened.keys().next().value!); } return L; };

export type Piece = { t0: number; t1: number; cause: Cause; est: boolean };
export type Row = {
  key: string; depth: number; kind: 'root' | 'fn' | 'wait' | 'child' | 'span';
  label: string; sub: string; place: Id; cause?: Cause;
  /** When the step was open, when its code ran, and its parts of the critical path. */
  open: [number, number][]; runs: [number, number][]; path: Piece[]; onUs: number;
  /** Between the answer and the code that waited for it: ready, but not running. */
  late: Piece[];
  t0: number; t1: number; times: number;
  /** For a wait that the path did not need: how much later it could end. */
  slack: number; /** The row that shows it as well. */ joined?: Row;
  child?: Id; /** Its steps are in the rows below. */ open_?: boolean; node: Id;
};
type Fn = { key: string; name: string; place: Id; kids: Map<string, Fn>; nodes: Id[]; waits: Row[]; depth: number; row?: Row };

const union = (list: [number, number][], gap: number): [number, number][] => {
  const out: [number, number][] = [];
  for (const [x, y] of list.sort((p, q) => p[0] - q[0])) { const l = out[out.length - 1]; if (l && x <= l[1] + gap) l[1] = Math.max(l[1], y); else out.push([x, y]); }
  return out;
};
const pushPiece = (row: Row, s: Seg) => { const l = row.path[row.path.length - 1], est = guess(s) || loose(s); row.onUs += s.t1 - s.t0; if (l && l.cause === s.cause && l.est === est && s.t0 - l.t1 < 1) l.t1 = s.t1; else row.path.push({ t0: s.t0, t1: s.t1, cause: s.cause, est }); };
/** When a step began, when what it waited for was there (between `lo` and `hi`), and when its code ran. */
export function moments(n: Id): { start: number; lo: number; hi: number; ran: number; est: boolean } | undefined {
  const g = a.graph, x = g.nrAt[n]; if (n < 0 || x >= g.nrAt[n + 1]) return undefined;
  const r = g.nr[x], [lo, hi] = ready(g, n, r); return { start: data.rec.nodes[n].init, lo, hi, ran: data.rec.runs[r].t0, est: g.ioHow[n] > 1 };
}

export type Steps = { rows: Row[]; hidden: number; /** The row of a segment. */ rowOf: (s: Seg) => Row };

/** The steps of one root, with its part of the path: `segs`. Steps under a share of `E` are left out, and counted. A request that another
 *  recorded process answered, and that the path went through, has its own steps under the call. */
function steps(L: Ledger, segs: Deep[], all: Deep[], E: number, cap: number, deeper: Map<Id, Steps>): Steps {
  /** By function: the rows of equal waits, so that a repeated wait finds its row at once. */
  const twins = new Map<unknown, Map<string, Row[]>>();
  const { rec, graph: g } = a, i = L.root, end = L.t1, least = 0.006;
  const top: Fn = { key: '', name: rec.roots[i].name, place: -1, kids: new Map(), nodes: [], waits: [], depth: 0 };
  const seen = new Map<string, Fn>(), known = new Map<Id, Fn>(), slack = new Map(L.off.map(o => [o.node, o.slack]));
  const fnOf = (n: Id): Fn => {
    const had = known.get(n); if (had) return had;
    const nd = rec.nodes[n], st = stackOf(g, n), own = st < 0 ? [] : rec.stacks[st].filter(f => isOwn(rec.frames[f]));
    let at = top;
    // No code of the user's own on the stack: it is part of the step that made it.
    if (!own.length) at = nd.creator >= 0 && nd.creator !== n && rec.nodes[nd.creator].root === i ? fnOf(nd.creator) : top;
    else for (const f of own) {
      const fr = rec.frames[f], named = fr.name && fr.name !== '(anonymous)';
      if (!named && at !== top) continue;
      const k = `${named ? fr.name : ''}|${fr.file}`;
      if (at.key.endsWith('>' + k)) continue; // a function that calls itself is one step
      let next = at.kids.get(k);
      // V8 cuts an async stack where the caller has no await yet. The rest of the stack still names the step: join it there.
      if (!next && at === top && seen.has(k)) next = seen.get(k)!;
      if (!next) at.kids.set(k, next = { key: `${at.key}>${k}`, name: fnName(f), place: f, kids: new Map(), nodes: [], waits: [], depth: 0 });
      if (!seen.has(k)) seen.set(k, next);
      at = next;
    }
    known.set(n, at); return at;
  };
  const waitRow = new Map<Id, Row>(), holdsOn: { t0: number; t1: number; fn: Fn; deep: number }[] = [];
  const deepOf = (f: Fn) => f.key.split('>').length;
  for (let j = g.rnAt[i]; j < g.rnAt[i + 1]; j++) {
    const n = g.rn[j], nd = rec.nodes[n];
    if (nd.init > end) continue;
    const fn = fnOf(n); fn.nodes.push(n);
    const x = g.nrAt[n], first = x < g.nrAt[n + 1] ? rec.runs[g.nr[x]] : undefined, held = g.nodeHold[n] >= 0;
    if (nd.kind === 'reaction' && first && first.t0 - nd.init >= E * 0.002) holdsOn.push({ t0: nd.init, t1: first.t0, fn, deep: deepOf(fn) });
    if (nd.kind !== 'timer' && nd.kind !== 'io' && !held) continue;
    const t1 = Math.min(first ? first.t1 : end, end), s = slack.get(n) ?? 0;
    if (t1 - nd.init < E * 0.01) continue;
    if (!first && nd.kind === 'timer' && !(slack.has(n))) continue;
    if (!first && nd.kind === 'io' && !held && !placeName(n) && !nd.io?.detail && !g.spanOf.has(n)) continue; // a handle of the runtime, open to the end
    if (!first && nd.kind === 'timer' && !placeName(n)) continue; // a guard timer of the runtime that never fired
    const cause: Cause = held && !nd.io ? (a.resources[g.holds[g.nodeHold[n]].resource].kind === 'lock' ? 'lock' : a.resources[g.holds[g.nodeHold[n]].resource].kind === 'pool' ? 'pool' : 'threadpool') : nd.kind === 'timer' ? 'timer' : nd.io ? (nd.io.kind === 'other' ? 'io' : nd.io.kind) : 'unknown';
    const label = held && !nd.io ? a.resources[g.holds[g.nodeHold[n]].resource].name : (g.spanOf.has(n) ? rec.spans[g.spanOf.get(n)!].name : '') || callName(nd.io);
    const run: [number, number][] = first ? [[first.t0, Math.min(first.t1, end)]] : [];
    // The same wait again, later: one row. At the same time: a row of its own.
    const tk = `${cause}|${label}`, kin = (twins.get(fn) ?? twins.set(fn, new Map()).get(fn)!), alike = kin.get(tk) ?? kin.set(tk, []).get(tk)!, twin = alike.find(w => w.t1 <= nd.init + 1);
    const m = first ? moments(n) : undefined, late: Piece[] = m && m.ran - m.hi > E * 0.002 ? [{ t0: m.hi, t1: Math.min(m.ran, end), cause: 'queued', est: m.est || m.hi - m.lo > (m.ran - m.hi) * 0.5 }] : [];
    if (twin) { twin.late.push(...late); twin.open.push([nd.init, t1]); twin.runs.push(...run); twin.t1 = t1; twin.times++; waitRow.set(n, twin); continue; }
    const row: Row = { key: `${fn.key}~${n}`, depth: 0, kind: 'wait', label, sub: CAUSE_TEXT[cause], place: placeOf(nd.stack), cause, open: [[nd.init, t1]], runs: run, late: [], path: [], onUs: 0, t0: nd.init, t1, times: 1, slack: s, node: n };
    if (alike.length < 16) alike.push(row); row.late = late; fn.waits.push(row); waitRow.set(n, row);
  }
  /** The deepest function that waited all through [t0, t1]. */
  const cover = (t0: number, t1: number): Fn | undefined => { let b: typeof holdsOn[number] | undefined; for (const h of holdsOn) if (h.t0 <= t0 + 1 && h.t1 >= t1 - 1 && (!b || h.deep > b.deep || (h.deep === b.deep && h.t0 > b.t0))) b = h; return b?.fn; };
  const under = (f: Fn, up: Fn) => f.key.startsWith(up.key);

  // Rows for the functions, before the path is laid on them.
  const mk = (f: Fn): Row => f.row ??= { key: f.key || 'root', depth: 0, kind: f === top ? 'root' : 'fn', label: f.name, sub: f.place >= 0 ? `${fileOf(rec.frames[f.place])}:${rec.frames[f.place].line}` : '', place: f.place, open: [], runs: [], late: [], path: [], onUs: 0, t0: Infinity, t1: -Infinity, times: 1, slack: 0, node: -1 };
  const segFn = (s: Seg): Row => {
    const mine = s.node >= 0 && rec.nodes[s.node].root === i;
    if (mine && waitRow.has(s.node) && (GROUP_OF[s.cause] !== 'work')) return waitRow.get(s.node)!;
    let f = mine ? fnOf(s.node) : top;
    const bare = !mine || placeOf(stackOf(g, s.node)) < 0;
    if (bare && s.t1 - s.t0 >= E * 0.002) { const c = cover(s.t0, s.t1); if (c && under(c, f)) f = c; }
    return mk(f);
  };
  for (const s of segs) pushPiece(segFn(s), s);

  const rows: Row[] = []; let hidden = 0;
  // Spans of the SDK, and roots that this one caused in another process.
  const extra = (row: Row) => { const f = cover(row.t0, row.t1) ?? (row.node >= 0 && rec.nodes[row.node].root === i ? fnOf(row.node) : top); f.waits.push(row); };
  for (const s of rec.spans) {
    if (s.root !== i || s.attrs.io !== undefined || s.t1 - s.t0 < E * 0.01) continue;
    const f = s.node >= 0 && rec.nodes[s.node].root === i ? fnOf(s.node) : top;
    f.waits.push({ key: `span${s.t0}`, depth: 0, kind: 'span', label: s.name, sub: 'span', place: -1, open: [], runs: [[s.t0, Math.min(s.t1, end)]], late: [], path: [], onUs: 0, t0: s.t0, t1: Math.min(s.t1, end), times: 1, slack: 0, node: s.node });
  }
  rec.roots.forEach((r, c) => { if (r.parent === i) { const t1 = Math.min(r.t1 < 0 ? rec.meta.end : r.t1, end); if (r.t0 > end) return;
    const mine = all.filter(s => s.in.at(-1) === c), sub = all.some(s => s.in.includes(c)) && !deeper.has(c) ? steps(a.ledger(c), mine, all, E, 14, deeper) : undefined; if (sub) deeper.set(c, sub);
    const row: Row = { key: `child${c}`, depth: 0, kind: 'child', label: r.name, sub: `#${c}`, place: -1, open: [[r.t0, t1]], runs: [], late: [], path: [], onUs: 0, t0: r.t0, t1, times: 1, slack: 0, child: c, node: -1 };
    if (sub) { const top = Object.assign(sub.rows[0], { ...row, open_: true, path: sub.rows[0].path, onUs: sub.rows[0].onUs }); hidden += sub.hidden; extra(top); } else extra(row); } });

  // Fold the tree: a function with one child and nothing of its own joins that child.
  const size = (r: Row) => Math.max(r.onUs, r.t1 - r.t0);
  const fill = (f: Fn): void => {
    const r = mk(f), kids = [...f.kids.values()];
    kids.forEach(fill);
    for (const n of f.nodes) {
      const nd = rec.nodes[n]; let last = nd.init;
      for (let j = g.nrAt[n]; j < g.nrAt[n + 1]; j++) { const x = rec.runs[g.nr[j]]; if (x.t0 > end) break; last = Math.min(x.t1, end); r.runs.push([x.t0, last]); }
      r.open.push([nd.init, last]);
    }
    for (const k of kids) r.open.push(...k.row!.open.map(o => [...o] as [number, number]));
    for (const w of f.waits) r.open.push([w.t0, w.t1]);
    r.open = union(r.open, E * 0.002); r.runs = union(r.runs, E * 0.0005);
    r.t0 = Math.min(r.open[0]?.[0] ?? Infinity, r.path[0]?.t0 ?? Infinity); r.t1 = Math.max(r.open[r.open.length - 1]?.[1] ?? -Infinity, r.path[r.path.length - 1]?.t1 ?? -Infinity);
    if (f === top) { r.t0 = L.t0; r.t1 = L.t1; r.open = [[L.t0, L.t1]]; }
  };
  fill(top);
  const fns = [...known.values()], need = (min: number) => new Set(fns.map(f => f.row!).filter(r => size(r) >= min)).size;
  let min = E * least; while (need(min) > cap) min *= 1.6;
  const out = (f: Fn, depth: number, lead: string): void => {
    const r = f.row!, kids = [...f.kids.values()].filter(k => { const ok = size(k.row!) >= min; if (!ok) hidden++; return ok; });
    const items: { t: number; go: () => void }[] = [], waits = f.waits.sort((x, y) => +(y.kind === 'child' && deeper.has(y.child!)) - +(x.kind === 'child' && deeper.has(x.child!)) || y.onUs - x.onUs || (y.t1 - y.t0) - (x.t1 - x.t0));
    const alone = f !== top && !f.waits.length && kids.length === 1 && r.onUs < min && f.nodes.length === 0;
    if (alone) { out(kids[0], depth, `${lead}${f.name} › `); return; }
    // A function that only makes one wait, such as sleep(): one row says both.
    const w0 = waits[0];
    if (f !== top && f.waits.length === 1 && !kids.length && r.onUs < min && w0.kind === 'wait') { rows.push(Object.assign(w0, { depth, label: `${lead}${f.name}`, sub: `${w0.sub}${w0.label ? ` ${w0.label}` : ''}`, place: f.place, path: merge(w0.path, r.path), onUs: w0.onUs + r.onUs })); Object.assign(r, { joined: w0 }); return; }
    r.depth = depth; r.label = lead + r.label; rows.push(r);
    // The same call many times at once, none of them on the path: one row for all.
    const like = new Map<string, Row>(), few = waits.filter(w => { if (w.onUs >= E * 0.002 || w.kind !== 'wait') return true; const k = `${w.cause}|${w.label.split(' ')[0]}`, o = like.get(k); if (!o) { like.set(k, w); return true; } o.times += w.times; o.t0 = Math.min(o.t0, w.t0); if (w.t1 > o.t1) o.t1 = w.t1; o.slack = Math.min(o.slack, w.slack); if (o.open.length < 200) o.open.push(...w.open); w.joined = o; if (o.label !== w.label) o.label = o.label.split(' ')[0]; return false; });
    const shown = few.slice(0, 12); hidden += few.length - shown.length;
    for (const w of shown) items.push({ t: w.t0, go: () => { w.depth = depth + 1; rows.push(w); const sub = w.child !== undefined ? deeper.get(w.child) : undefined; if (sub?.rows[0] === w) for (const r of sub.rows.slice(1)) { r.depth += depth + 1; rows.push(r); } } });
    for (const k of kids) items.push({ t: k.row!.t0, go: () => out(k, depth + 1, '') });
    for (const x of items.sort((p, q) => p.t - q.t)) x.go();
  };
  out(top, 0, '');
  const shown = new Set(rows), rowOf = (s: Seg): Row => {
    let r = segFn(s) as Row & { joined?: Row }; r = r.joined ?? r;
    if (shown.has(r)) return r;
    for (let k = r.key.replace(/~.*/, ''); k; k = k.slice(0, Math.max(0, k.lastIndexOf('>')))) { const up = rows.find(x => x.key === k); if (up) return up; }
    return rows[0];
  };
  // Path time of the rows that are left out goes to the row above them, so that the column still sums to the elapsed time.
  const lost = new Map<Row, Piece[]>();
  for (const s of segs) { const o = segFn(s) as Row & { joined?: Row }, r = rowOf(s); if (r !== o && r !== o.joined) { if (!lost.has(r)) lost.set(r, []); lost.get(r)!.push({ t0: s.t0, t1: s.t1, cause: s.cause, est: guess(s) || loose(s) }); } }
  for (const [r, ps] of lost) { r.path = merge(r.path, ps); r.onUs += ps.reduce((x, p) => x + p.t1 - p.t0, 0); }
  return { rows, hidden, rowOf };
}
const models = new Map<Id, Steps>();
/** The requests with the longest ledgers take the longest to open: build them while nothing else happens. */
export function warm(): void {
  const g = a.graph, size = (i: Id) => a.ledger(i).segs.length + g.rnAt[i + 1] - g.rnAt[i], list = data.rec.roots.map((_, i) => i).sort((x, y) => size(y) - size(x)).slice(0, 12);
  const next = () => { const i = list.shift(); if (i === undefined) return; model(i); const L = whole(i); blocks(L, (L.t1 - L.t0) * 0.005); setTimeout(next, 60); }; next();
}
/** The rows of a request and of every request that its path went through. */
export function model(i: Id): Steps {
  let m = models.get(i); if (m) return m;
  const L = whole(i), all = L.segs as Deep[], deeper = new Map<Id, Steps>(), top = steps(a.ledger(i), all.filter(s => !s.in.length), all, L.t1 - L.t0 || 1, 40, deeper);
  m = { ...top, rowOf: s => { const at = (s as Deep).in?.at(-1), sub = at === undefined ? top : deeper.get(at), r = (sub ?? top).rowOf(s); return top.rows.includes(r) ? r : top.rows.find(x => x.child === at) ?? top.rows[0]; } };
  models.set(i, m); if (models.size > 40) models.delete(models.keys().next().value!);
  return m;
}
const merge = (x: Piece[], y: Piece[]) => { const out: Piece[] = []; for (const p of [...x, ...y].sort((p, q) => p.t0 - q.t0)) { const l = out[out.length - 1]; if (l && l.cause === p.cause && l.est === p.est && p.t0 - l.t1 < 1) l.t1 = Math.max(l.t1, p.t1); else out.push({ ...p }); } return out; };
const placeName = (n: Id) => placeOf(data.rec.nodes[n].stack) >= 0;

/** What one thread did in a window, as bars: neighbouring runs of one root closer than `gap` are one bar. */
export type Bar = { t0: number; t1: number; root: Id; node: Id; us: number };
export function lane(th: Id, t0: number, t1: number, gap: number): Bar[] {
  const { rec, graph: g } = a, out: Bar[] = [];
  let lo = g.trAt[th], hi = g.trAt[th + 1];
  while (lo < hi) { const m = (lo + hi) >> 1; if (rec.runs[m].t1 <= t0) lo = m + 1; else hi = m; }
  for (let j = lo; j < g.trAt[th + 1] && rec.runs[j].t0 < t1; j++) {
    const r = rec.runs[j], root = rec.nodes[r.node].root, x = Math.max(r.t0, t0), y = Math.min(r.t1, t1), l = out[out.length - 1];
    if (l && l.root === root && x - l.t1 <= gap) { l.t1 = y; l.us += y - x; } else out.push({ t0: x, t1: y, root, node: r.node, us: y - x });
  }
  return out;
}
/** The root whose code kept the thread busy in a wait that ended late or may have: the wait can hide a queue. The engine gives the
 *  most that the queue can be (`stall`); this names who ran in it. */
export function hidden(s: Seg): { root: Id; us: number; stall: number } | undefined {
  if (GROUP_OF[s.cause] !== 'outside' || s.stall < 1000 || s.stall < (s.t1 - s.t0) * 0.2) return undefined;
  const run = s.node >= 0 && a.graph.nrAt[s.node] < a.graph.nrAt[s.node + 1] ? data.rec.runs[a.graph.nr[a.graph.nrAt[s.node]]].thread : s.thread; if (run < 0) return undefined;
  const by = new Map<Id, number>(); for (const b of lane(run, s.t0, s.t1, 0)) by.set(b.root, (by.get(b.root) ?? 0) + b.us);
  const top = [...by].sort((x, y) => y[1] - x[1])[0]; return top && top[1] > s.stall * 0.3 ? { root: top[0], us: Math.min(top[1], s.stall), stall: s.stall } : undefined;
}
/** Own functions that samples saw on a thread in a window, with their time. */
export function sampled(th: Id, t0: number, t1: number): { f: Id; us: number }[] {
  const { samples } = data.rec, by = new Map<Id, number>();
  let lo = 0, hi = samples.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].thread < th || (samples[m].thread === th && samples[m].t <= t0)) lo = m + 1; else hi = m; }
  for (; lo < samples.length && samples[lo].thread === th && samples[lo].t - samples[lo].us < t1; lo++) { const s = samples[lo], f = placeOf(s.stack); if (f >= 0) by.set(f, (by.get(f) ?? 0) + Math.min(s.t, t1) - Math.max(s.t - s.us, t0)); }
  return [...by].map(([f, us]) => ({ f, us })).sort((x, y) => y.us - x.us);
}
export { addTotals };
