/** Which event likely fills a variable, and what each event left behind. The event is the one that ran the code that adds to the variable:
 *  seen in the CPU samples, or as the code that began async work. Memory that rises when an event runs is only counted beside it, and never
 *  picks an event: two events that always run together rise together. */
import type { Id, Kept, Recording, Us, Variable } from './recording.ts';
import type { Place, Places } from './places.ts';

export type Filler = { /** The name of the event. Empty: code outside of any event. */ name: string; /** One of them, or -1. */ root: Id; /** How often the code was seen in events of this name. */ hits: number;
  /** In how many different ones, of all that this process had. */ in: number; all: number; /** Its part of the hits. Only when the answer is good enough to give one. */ share?: number };
export type Filled = {
  /** seen: on the CPU. began: it began async work. few: seen fewer than 5 times. maybe: seen in a function that can also run without adding. around: only the
   *  function that holds the variable was seen. none: nothing was seen, or the code cannot be told apart. */
  how: 'seen' | 'began' | 'few' | 'maybe' | 'around' | 'none';
  hits: number; of: Filler[];
  /** Events that ran a function that can add, where nothing shows that it did. */ also: Filler[];
  /** Lines that add, and were never seen to run. */ unseen: number[];
  /** Code outside of the file can add to it too. Then there is no share. */ outside: boolean;
};
/** Fewer than this say too little for a share. */
export const ENOUGH = 5;

const plain = (f: string) => { try { return decodeURI(f); } catch { return f; } };
const last = (name: string) => name.split(/[. ]/).at(-1)!;

export function filledBy(rec: Recording, pid: number, v: Pick<Variable, 'file' | 'line'>, code: Places | undefined): Filled {
  const none: Filled = { how: 'none', hits: 0, of: [], also: [], unseen: code?.places.map(p => p.line) ?? [], outside: !!code?.outside }, th = rec.threads.findIndex(t => t.pid === pid && t.name === 'main');
  if (!code || th < 0) return none;
  const mine = rec.frames.map(f => plain(f.file) === v.file), runs = rec.runs.filter(r => r.thread === th);
  /** The event that ran at a time. Code of the program always lies in a run, so a sample just beside one belongs to the nearest. */
  const rootAt = (t: Us) => {
    let lo = 0, hi = runs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (runs[m].t1 <= t) lo = m + 1; else hi = m; }
    const far = (r: typeof runs[0] | undefined) => r ? Math.max(0, r.t0 - t, t - r.t1) : Infinity, r = far(runs[lo]) <= far(runs[lo - 1]) ? runs[lo] : runs[lo - 1]; return far(r) < 500 ? rec.nodes[r.node].root : -1;
  };
  const here = rec.roots.map(() => false); for (const r of runs) { const o = rec.nodes[r.node].root; if (o >= 0) here[o] = true; }
  const all = new Map<string, number>(); rec.roots.forEach((r, i) => { if (here[i]) all.set(r.name, (all.get(r.name) ?? 0) + 1); });

  /** In a CPU sample, a frame has the line where its function begins. */
  const isStart = (f: Id, p: Place) => { const x = rec.frames[f], n = last(x.name); return mine[f] && !p.unclear && x.line >= p.begins[0] && x.line <= p.begins[1] && (p.top ? x.name === '(anonymous)' : p.name ? n === p.name || !p.beside.length : !p.beside.includes(n)); };
  /** In the stack of async work, a frame has the line that ran. */
  const isLine = (f: Id, p: Place) => { const { line, name } = rec.frames[f]; return mine[f] && line >= p.lines[0] && line <= p.lines[1] && (!p.inner.some(([a, b]) => line >= a && line <= b) || !!p.name && last(name) === p.name); };
  const inOnly = (line: number, p: Place) => !!p.only && line >= p.only.lines[0] && line <= p.only.lines[1];
  type Seen = 0 | 1 | 2; // not, it ran, it ran the part that adds
  const cpu = (s: Id[], p: Place): Seen => { let out: Seen = 0; s.forEach((f, i) => { if (!isStart(f, p)) return; const next = s[i + 1]; out = !p.only || next !== undefined && (p.only.calls.includes(last(rec.frames[next].name)) || mine[next] && inOnly(rec.frames[next].line, p)) ? 2 : out || 1; }); return out; };
  const began = (s: Id[], p: Place): Seen => { let out: Seen = 0; for (const f of s) if (isLine(f, p)) out = !p.only || inOnly(rec.frames[f].line, p) ? 2 : out || 1; return out; };

  type Votes = { by: Map<string, { root: Id; hits: number; roots: Set<Id> }>; hits: number };
  const votes = (): Votes => ({ by: new Map(), hits: 0 }), vote = (v: Votes, root: Id) => { const name = root < 0 ? '' : rec.roots[root].name; let x = v.by.get(name); if (!x) v.by.set(name, x = { root, hits: 0, roots: new Set() }); x.hits++; x.roots.add(root); v.hits++; };
  const list = (v: Votes, shares = false): Filler[] => [...v.by].map(([name, x]) => ({ name, root: x.root, hits: x.hits, in: name ? x.roots.size : 0, all: all.get(name) ?? 0, ...(shares ? { share: x.hits / v.hits } : {}) })).sort((a, b) => b.hits - a.hits);
  const samples = rec.samples.filter(s => s.thread === th), nodes = new Set(runs.map(r => r.node)), starts = rec.nodes.filter((n, i) => n.stack >= 0 && (nodes.has(i) || nodes.has(n.creator)));
  /** Each sample and each async step counts once, however many places its stack has. */
  const look = (places: Place[], how: typeof cpu, from: { stack: Id; root: () => Id }[]) => {
    const memo = new Map<Id, [Seen, number[]]>(), sure = votes(), maybe = votes(), lines = new Set<number>();
    for (const x of from) { let m = memo.get(x.stack); if (!m) { const s = rec.stacks[x.stack] ?? [], r = places.map(p => how(s, p)); memo.set(x.stack, m = [Math.max(0, ...r) as Seen, places.filter((_, i) => r[i] === 2).map(p => p.line)]); } if (m[0]) vote(m[0] === 2 ? sure : maybe, x.root()); for (const l of m[1]) lines.add(l); }
    return { sure, maybe, lines };
  };
  const cpuFrom = samples.map(s => ({ stack: s.stack, root: () => rootAt(s.t - s.us) })), asyncFrom = starts.map(n => ({ stack: n.stack, root: () => n.root }));
  const a = look(code.places, cpu, cpuFrom), b = look(code.places, began, asyncFrom), best = a.sure.hits >= ENOUGH || a.sure.hits >= b.sure.hits ? a : b;
  const may = votes(); for (const m of [a.maybe, b.maybe]) for (const [, x] of m.by) for (let i = 0; i < x.hits; i++) vote(may, x.root);
  // The names that only may have added, beside those that did.
  const also = list(may).filter(x => !best.sure.by.has(x.name)), unseen = code.places.map(p => p.line).filter(l => !a.lines.has(l) && !b.lines.has(l));
  if (best.sure.hits) {
    // When others ran such a function more often than anything was seen to add, a share would say too much.
    const enough = best.sure.hits >= ENOUGH, share = enough && !code.outside && also.reduce((s, x) => s + x.hits, 0) <= best.sure.hits;
    return { how: enough ? best === a ? 'seen' : 'began' : 'few', hits: best.sure.hits, of: list(best.sure, share), also, unseen, outside: code.outside };
  }
  if (may.hits) return { ...none, how: 'maybe', hits: may.hits, also: list(may), unseen };
  if (code.around) { const p = { ...code.around, only: undefined }, c = look([p], cpu, cpuFrom).sure, d = look([p], began, asyncFrom).sure, w = c.hits >= d.hits ? c : d; if (w.hits) return { ...none, how: 'around', hits: w.hits, also: list(w) }; }
  return none;
}

/** What each event left behind at the end: the bytes of the variables, split by the shares. What has no share is not known. Whole numbers, which add up to `total`. */
export function leftBehind(k: Pick<Kept, 'variables' | 'smaller'>, of: Filled[]): { rows: { name: string; root: Id; bytes: number; variables: string[] }[]; unknown: number; total: number } {
  const by = new Map<string, { root: Id; bytes: number; variables: string[] }>(); let unknown = k.smaller.bytes;
  k.variables.forEach((v, i) => {
    const l = of[i].of.filter(x => x.share !== undefined); if (!l.length) { unknown += v.bytes; return; }
    let sum = 0, before = 0; for (const x of l) { sum += x.share!; const upTo = x === l.at(-1) ? v.bytes : Math.round(v.bytes * sum), had = by.get(x.name) ?? { root: x.root, bytes: 0, variables: [] }; had.bytes += upTo - before; before = upTo; if (!had.variables.includes(v.name)) had.variables.push(v.name); by.set(x.name, had); }
  });
  return { rows: [...by].map(([name, x]) => ({ name, ...x })).sort((x, y) => y.bytes - x.bytes), unknown, total: k.smaller.bytes + k.variables.reduce((s, v) => s + v.bytes, 0) };
}

export type Rise = { name: string; /** Times between two full collections in which it ran, and in how many of them what stays rose. */ ran: number; rose: number; /** The same without it. */ idle: number; idleRose: number };
/** Beside the code, and never instead of it: did what stays rise when an event ran? */
export function rises(rec: Recording, pid: number, least = 2e5): Rise[] {
  const th = rec.threads.findIndex(t => t.pid === pid && t.name === 'main'), full = rec.pauses.filter(p => p.thread === th && p.kind === 'gc' && p.detail === 'major' && p.after >= 0).sort((x, y) => x.t1 - y.t1);
  const parts = full.slice(1).map((g, i) => ({ t0: full[i].t1, t1: g.t1, up: g.after - full[i].after > least, names: new Set<string>() })); let i = 0;
  for (const r of rec.runs) { if (r.thread !== th) continue; while (i < parts.length && parts[i].t1 <= r.t0) i++; if (i < parts.length && r.t1 > parts[i].t0) { const o = rec.nodes[r.node].root; if (o >= 0) parts[i].names.add(rec.roots[o].name); } }
  return [...new Set(parts.flatMap(p => [...p.names]))].map(name => { const on = parts.filter(p => p.names.has(name)), off = parts.filter(p => !p.names.has(name)), up = (l: typeof parts) => l.filter(p => p.up).length; return { name, ran: on.length, rose: up(on), idle: off.length, idleRose: up(off) }; }).sort((x, y) => y.rose - x.rose);
}
