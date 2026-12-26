/** Which event likely fills a variable, and what each event left behind. The event is the one that ran the code that adds to the variable:
 *  seen in the CPU samples, or as the code that began async work. Memory that rises when an event runs is only counted beside it, and never
 *  picks an event: two events that always run together rise together. */
import type { Id, Kept, Place, Recording, Us, Variable } from './recording.ts';

export type Filler = { /** The name of the event. Empty: code outside of any event. */ name: string; /** One of them, or -1. */ root: Id; /** How often the code was seen in events of this name. */ hits: number;
  /** In how many different ones, of all that this process had. */ in: number; all: number };
export type Filled = {
  /** seen: on the CPU. began: it began async work. maybe: seen in a function that can also run without adding. around: only the function that holds the variable
   *  was seen. shared: the code that added also did work for another event. unknown: its file uses the variable in a way that is not followed. none: nothing was seen. */
  how: 'seen' | 'began' | 'maybe' | 'around' | 'shared' | 'unknown' | 'none';
  hits: number; of: Filler[];
  /** Events that ran a function that can add, where nothing shows that it did. */ also: Filler[];
  /** Lines that add, and were never seen to run. */ unseen: number[];
  /** Only one event was seen, often enough, and nothing says that another one added too. Then the bytes of the variable count for it. How often code was
   *  seen measures time and not bytes, so the bytes are never split. */ one: boolean;
};
/** Fewer than this say too little to give an event the bytes. */
export const ENOUGH = 5;

const plain = (f: string) => { try { return decodeURI(f); } catch { return f; } };
const last = (name: string) => name.split(/[. ]/).at(-1)!;

/** `node`: the step that ran the code. `root` -2: two events are too close to tell which one ran. */
type Seen = { stack: Id; at: () => { root: Id; node: Id } };
type Ran = { cpu: Seen[]; began: Seen[]; /** The frames of a stack that belong to its event. */ own: (stack: Id, root: Id) => Id[]; /** Whether a step, or what followed from it, ended the wait of an event with another name. */ serves: (node: Id) => boolean; /** How many events of each name this process had. */ all: Map<string, number> };
/** How far the time of a sample can be off. */
const CLOCK: Us = 100;
const known = new WeakMap<Recording, Map<number, Ran | undefined>>();
/** What ran on the main thread of a process. It is the same for all its variables. */
function ranOf(rec: Recording, pid: number): Ran | undefined {
  let by = known.get(rec); if (!by) known.set(rec, by = new Map()); if (by.has(pid)) return by.get(pid);
  const th = rec.threads.findIndex(t => t.pid === pid && t.name === 'main'); if (th < 0) { by.set(pid, undefined); return; }
  const runs = rec.runs.filter(r => r.thread === th);

  const nameOf = (root: Id) => root < 0 ? '' : rec.roots[root].name;
  /** What ran at a time. The clock of the samples is not exact, so where an event with another name ran in the same 0.1 ms, it is not known. */
  const ranAt = (t: Us) => {
    let lo = 0, hi = runs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (runs[m].t1 <= t) lo = m + 1; else hi = m; }
    const far = (r: typeof runs[0] | undefined) => r ? Math.max(0, r.t0 - t, t - r.t1) : Infinity, i = far(runs[lo]) <= far(runs[lo - 1]) ? lo : lo - 1, r = runs[i]; if (far(r) >= 500) return { root: -2, node: -1 };
    const { root } = rec.nodes[r.node], other = (j: number) => nameOf(rec.nodes[runs[j].node].root) !== nameOf(root); let mixed = false;
    for (let j = i - 1; j >= 0 && far(runs[j]) < CLOCK; j--) mixed ||= other(j); for (let j = i + 1; j < runs.length && far(runs[j]) < CLOCK; j++) mixed ||= other(j);
    return { root: mixed ? -2 : root, node: r.node };
  };
  const here = rec.roots.map(() => false); for (const r of runs) { const o = rec.nodes[r.node].root; if (o >= 0) here[o] = true; }
  const all = new Map<string, number>(); rec.roots.forEach((r, i) => { if (here[i]) all.set(r.name, (all.get(r.name) ?? 0) + 1); });
  const nodes = new Set(runs.map(r => r.node)), mine = rec.nodes.map((n, i) => nodes.has(i) || nodes.has(n.creator));

  // An event that starts inside a function has that function in its stacks. It did not run it: its own frames begin after the last one of the SDK.
  const isSdk = (f: Id) => /\/sdk\/js\/index\.js$/.test(rec.frames[f].file), keyOf = (f: Id) => `${rec.frames[f].file}:${rec.frames[f].line} ${rec.frames[f].name}`, callers = new Map<Id, Set<string>>();
  rec.nodes.forEach((n, i) => { if (!mine[i] || n.root < 0) return; const s = rec.stacks[n.stack] ?? [], k = s.findIndex(isSdk); if (k > 0) { let c = callers.get(n.root); if (!c) callers.set(n.root, c = new Set()); for (const f of s.slice(0, k)) c.add(keyOf(f)); } });
  const own = (stack: Id, root: Id) => { const s = rec.stacks[stack] ?? [], k = s.findLastIndex(isSdk), c = callers.get(root); return k >= 0 ? s.slice(k + 1) : c ? s.filter(f => !c.has(keyOf(f))) : s; };

  // A queue, a batch or a shared promise: a step of one event ends the wait of another. Then all steps that led to it did work for both.
  const serving = new Set<Id>(), up = (i: Id, root: Id) => { for (const todo = [i]; todo.length;) { const j = todo.pop()!; if (j < 0 || serving.has(j) || rec.nodes[j].root !== root) continue; serving.add(j); todo.push(rec.nodes[j].creator, rec.nodes[j].settler); } };
  /** Whether an event runs inside another one, which waits for it. */
  const isIn = (root: Id, outer: Id) => { for (let r = root, n = 0; r >= 0 && n < 50; n++) { const f = rec.roots[r].first, c = f < 0 ? -1 : rec.nodes[f].creator; r = c < 0 ? -1 : rec.nodes[c].root; if (r === outer) return true; } return false; };
  rec.nodes.forEach((n, i) => { if (!mine[i] || n.root < 0 || n.settler < 0) return; const { root } = rec.nodes[n.settler]; if (nameOf(root) !== nameOf(n.root) && !isIn(root, n.root)) up(n.settler, root); });

  const out: Ran = { all, own, serves: i => serving.has(i), cpu: rec.samples.filter(s => s.thread === th).map(s => ({ stack: s.stack, at: () => ranAt(s.t - s.us) })),
    began: rec.nodes.flatMap((n, i) => n.stack >= 0 && mine[i] ? [{ stack: n.stack, at: () => ({ root: n.root, node: n.creator }) }] : []) };
  by.set(pid, out); return out;
}

export function filledBy(rec: Recording, pid: number, v: Pick<Variable, 'file' | 'code'>): Filled {
  const { code } = v, none: Filled = { how: 'none', hits: 0, of: [], also: [], unseen: code?.places.map(p => p.line) ?? [], one: false }, ran = code && ranOf(rec, pid);
  if (!code || !ran) return none; if (code.why) return { ...none, how: 'unknown' };
  const { all, cpu: cpuFrom, began: asyncFrom, own, serves } = ran, files = new Map<string, boolean>(), isMine = (f: string) => { let is = files.get(f); if (is === undefined) files.set(f, is = plain(f) === v.file); return is; }, mine = rec.frames.map(f => isMine(f.file));

  /** In a CPU sample, a frame has the line where its function begins. */
  const isStart = (f: Id, p: Place) => { const x = rec.frames[f], n = last(x.name); return mine[f] && !p.unclear && x.line >= p.begins[0] && x.line <= p.begins[1] && (p.top ? x.name === '(anonymous)' : p.name ? n === p.name || !p.beside.length : !p.beside.includes(n)); };
  /** In the stack of async work, a frame has the line that ran. */
  const isLine = (f: Id, p: Place) => { const { line, name } = rec.frames[f]; return mine[f] && line >= p.lines[0] && line <= p.lines[1] && last(name) === (p.name || '(anonymous)') && !p.mixed.includes(line) && (!!p.name || !p.inner.some(([a, b]) => line >= a && line <= b)); };
  const inOnly = (line: number, p: Place) => !!p.only && line >= p.only.lines[0] && line <= p.only.lines[1];
  type Sure = 0 | 1 | 2; // not, it ran, it ran the part that adds
  const cpu = (s: Id[], p: Place): Sure => { let out: Sure = 0; s.forEach((f, i) => { if (!isStart(f, p)) return; const next = s[i + 1]; out = !p.only || next !== undefined && (p.only.calls.includes(last(rec.frames[next].name)) || mine[next] && inOnly(rec.frames[next].line, p)) ? 2 : out || 1; }); return out; };
  const began = (s: Id[], p: Place): Sure => { let out: Sure = 0; for (const f of s) if (isLine(f, p)) out = !p.only || inOnly(rec.frames[f].line, p) ? 2 : out || 1; return out; };

  type Votes = { by: Map<string, { root: Id; hits: number; roots: Set<Id> }>; hits: number };
  const votes = (): Votes => ({ by: new Map(), hits: 0 }), vote = (v: Votes, root: Id) => { const name = root < 0 ? '' : rec.roots[root].name; let x = v.by.get(name); if (!x) v.by.set(name, x = { root, hits: 0, roots: new Set() }); x.hits++; x.roots.add(root); v.hits++; };
  const list = (v: Votes): Filler[] => [...v.by].map(([name, x]) => ({ name, root: x.root, hits: x.hits, in: name ? x.roots.size : 0, all: all.get(name) ?? 0})).sort((a, b) => b.hits - a.hits);
  /** Each sample and each async step counts once, however many places its stack has. */
  const look = (places: Place[], how: typeof cpu, from: Seen[]) => {
    const memo = new Map<string, [Sure, number[]]>(), has = new Map<Id, boolean>(), sure = votes(), maybe = votes(), lines = new Set<number>(); let shared = false;
    for (const x of from) {
      let any = has.get(x.stack); if (any === undefined) has.set(x.stack, any = (rec.stacks[x.stack] ?? []).some(f => mine[f])); if (!any) continue;
      const { root, node } = x.at(), key = `${x.stack} ${root}`; if (root === -2) continue;
      let m = memo.get(key); if (!m) { const s = own(x.stack, root), r = places.map(p => how(s, p)); memo.set(key, m = [Math.max(0, ...r) as Sure, places.filter((_, i) => r[i] === 2).map(p => p.line)]); }
      if (m[0]) vote(m[0] === 2 ? sure : maybe, root); if (m[0] && node >= 0 && serves(node)) shared = true; for (const l of m[1]) lines.add(l);
    }
    return { sure, maybe, lines, shared };
  };
  const a = look(code.places, cpu, cpuFrom), b = look(code.places, began, asyncFrom), best = a.sure.hits >= ENOUGH || a.sure.hits >= b.sure.hits ? a : b;
  const may = votes(); for (const m of [a.maybe, b.maybe]) for (const [name, x] of m.by) { const had = may.by.get(name); may.hits += x.hits; if (had) { had.hits += x.hits; for (const r of x.roots) had.roots.add(r); } else may.by.set(name, { ...x, roots: new Set(x.roots) }); }
  // The names that only may have added, beside those that did.
  const also = list(may).filter(x => !best.sure.by.has(x.name)), unseen = code.places.map(p => p.line).filter(l => !a.lines.has(l) && !b.lines.has(l));
  if (a.shared || b.shared) return { ...none, how: 'shared', unseen };
  if (best.sure.hits) { const of = list(best.sure), names = new Set([...a.sure.by.keys(), ...b.sure.by.keys()]); for (const x of list(best === a ? b.sure : a.sure)) if (!best.sure.by.has(x.name)) of.push(x); return { how: best === a ? 'seen' : 'began', hits: best.sure.hits, of, also, unseen, one: names.size === 1 && best.sure.hits >= ENOUGH && !also.length && !unseen.length }; }
  if (may.hits) return { ...none, how: 'maybe', hits: may.hits, also: list(may), unseen };
  if (code.around) { const p = { ...code.around, only: undefined }, c = look([p], cpu, cpuFrom).sure, d = look([p], began, asyncFrom).sure, w = c.hits >= d.hits ? c : d; if (w.hits) return { ...none, how: 'around', hits: w.hits, also: list(w) }; }
  return none;
}

const NO_EVENT = 'code outside any event', times = (n: number) => n === 1 ? 'once' : `${n.toLocaleString('en')} times`;
const those = (l: Filler[]) => { const w = l.slice(0, 3).map(x => `${x.name || NO_EVENT} (${times(x.hits)})`); if (l.length > 3) w.push(`${l.length - 3} more`); return w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w.at(-1)}` : w[0]; };
/** What the answer rests on, in words, for the page and the terminal. When no event is known, it begins with "Not known". */
export function restsOn(f: Filled, v: Pick<Variable, 'line' | 'code'>): string {
  const code = 'the code that adds to it', seen = f.how === 'began' ? 'was seen to begin async work' : 'was seen running';
  if (f.of.length > 1) return `${upper(code)} was seen in all of these. How often says nothing about how much each one added.`;
  if (f.of.length) return `${upper(code)} ${seen} ${times(f.hits)}${f.one ? f.of[0].name ? ', and in no other event.' : ', and never in an event.' : f.hits < ENOUGH ? '. That is too few to say how much it added.' : f.also.length ? `. How much it added is not known: ${those(f.also)} ran the same function.` : `. How much it added is not known: line ${f.unseen.slice(0, 3).join(', ')} can add too, and was not seen.`}`;
  if (f.how === 'unknown') return `Not known. ${v.code!.why}.`;
  if (f.how === 'shared') return 'Not known. The code that adds to it did work for more than one event, such as a queue or a shared call.';
  if (f.how === 'maybe') return `Not known. ${upper(those(f.also))} ran a function that can add to it. Nothing shows that ${f.also.length > 1 ? 'they' : 'it'} did.`;
  if (f.how === 'around') return `Not known. Only the function around it was seen running, in ${those(f.also)}.`;
  return v.line && !v.code ? 'Not known. For Python, nothing here says which event ran the code that adds to it.' : !v.code ? 'Not known, because its line is not known.' : v.code.places.length ? `Not known. ${upper(code)} was never seen running.` : 'Not known. No line in its file was found that adds to it.';
}
const upper = (t: string) => t[0].toUpperCase() + t.slice(1);
/** The events in words, such as `GET /note/:id (28 times)`. Empty when none is known. */
export const fillers = (f: Filled) => f.of.length ? those(f.of) : '';
/** Whether the question makes sense: a recording of one command has no events to tell apart. */
export const hasEvents = (rec: Recording) => rec.roots.some(r => r.kind !== 'command');

/** What each event left behind at the end: the bytes of the variables that only this event was seen to fill. The others are not known. The sum is `total`. */
export function leftBehind(k: Pick<Kept, 'variables' | 'smaller'>, of: Filled[]): { rows: { name: string; root: Id; bytes: number; variables: string[] }[]; unknown: number; total: number } {
  const by = new Map<string, { root: Id; bytes: number; variables: string[] }>(); let unknown = k.smaller.bytes;
  k.variables.forEach((v, i) => {
    if (!of[i].one) { unknown += v.bytes; return; }
    const [{ name, root }] = of[i].of, had = by.get(name) ?? { root, bytes: 0, variables: [] }; had.bytes += v.bytes; if (!had.variables.includes(v.name)) had.variables.push(v.name); by.set(name, had);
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
