/** Which events were seen adding to a variable: a CPU sample shows that their run came to a line that adds. It says nothing about the others. An event can
 *  add too quickly to be seen, and how often code is seen measures time, not bytes. */
import type { Id, Place, Recording, Us, Variable } from './recording.ts';

export type Adder = { /** The name of the event. Empty: code outside of any event. */ name: string; /** One of them, or -1. */ root: Id; /** The number of samples. */ hits: number };

const plain = (f: string) => { try { return decodeURI(f); } catch { return f; } };
const last = (name: string) => name.split(/[. ]/).at(-1)!;

/** `own`: the frames of the event, outermost first. */
type Seen = { root: Id; own: Id[] };
/** How far the time of a sample can be off. */
const CLOCK: Us = 100;
const known = new WeakMap<Recording, Map<number, Seen[]>>();
/** The samples of the main thread of a process, each with the event of the step that ran, as everywhere else. The same for all its variables. */
function seenOf(rec: Recording, pid: number): Seen[] {
  let by = known.get(rec); if (!by) known.set(rec, by = new Map()); let out = by.get(pid); if (out) return out; by.set(pid, out = []);
  const th = rec.threads.findIndex(t => t.pid === pid && t.name === 'main'), runs = rec.runs.filter(r => r.thread === th), nameOf = (root: Id) => root < 0 ? '' : rec.roots[root].name;

  // An event that starts inside a function has that function in its stacks. It did not run it: its own frames begin after the last one of the SDK.
  const isSdk = (f: Id) => /\/sdk\/js\/index\.js$/.test(rec.frames[f].file), keyOf = (f: Id) => `${rec.frames[f].file}:${rec.frames[f].line} ${rec.frames[f].name}`, callers = new Map<Id, Set<string>>();
  for (const n of rec.nodes) { if (n.root < 0) continue; const s = rec.stacks[n.stack] ?? [], k = s.findIndex(isSdk); if (k > 0) { let c = callers.get(n.root); if (!c) callers.set(n.root, c = new Set()); for (const f of s.slice(0, k)) c.add(keyOf(f)); } }
  const ownOf = (stack: Id, root: Id) => { const s = rec.stacks[stack] ?? [], k = s.findLastIndex(isSdk), c = callers.get(root); return k >= 0 ? s.slice(k + 1) : c ? s.filter(f => !c.has(keyOf(f))) : s; };

  let i = 0;
  for (const s of rec.samples) {
    if (s.thread !== th) continue; const t = s.t - s.us; while (i < runs.length && runs[i].t1 <= t - CLOCK) i++;
    // Where an event with another name ran in the same 0.1 ms, nothing says whose sample it is.
    const near: Id[] = []; for (let j = i; j < runs.length && runs[j].t0 < t + CLOCK; j++) near.push(rec.nodes[runs[j].node].root);
    if (near.length && near.every(r => nameOf(r) === nameOf(near[0]))) out.push({ root: near[0], own: ownOf(s.stack, near[0]) });
  }
  return out;
}

export function seenAdding(rec: Recording, pid: number, v: Pick<Variable, 'file' | 'code'>): Adder[] {
  const places = v.code ?? []; if (!places.length) return [];
  const mine = rec.frames.map(f => f.file === v.file || plain(f.file) === v.file), by = new Map<string, Adder>();
  /** A frame has the line where its function begins. */
  const isIn = (f: Id, p: Place) => { const x = rec.frames[f], n = last(x.name); return mine[f] && !p.unclear && x.line >= p.begins[0] && x.line <= p.begins[1] && (p.top ? x.name === '(anonymous)' : p.name ? n === p.name || !p.beside.length : !p.beside.includes(n)); };
  /** The function comes to the line each time, or this is a call from that line. */
  const ran = (s: Id[], p: Place) => s.some((f, i) => isIn(f, p) && (!p.only || i + 1 < s.length && (p.only.calls.includes(last(rec.frames[s[i + 1]].name)) || mine[s[i + 1]] && rec.frames[s[i + 1]].line >= p.only.lines[0] && rec.frames[s[i + 1]].line <= p.only.lines[1])));
  for (const { root, own } of seenOf(rec, pid)) {
    if (!own.some(f => mine[f]) || !places.some(p => ran(own, p))) continue;
    const name = root < 0 ? '' : rec.roots[root].name, had = by.get(name); if (had) had.hits++; else by.set(name, { name, root, hits: 1 });
  }
  return [...by.values()].sort((a, b) => b.hits - a.hits);
}

/** What the count leaves out, or why there is none. Empty when no line that adds is known, such as for Python. */
export const limitOf = (of: Adder[], v: Pick<Variable, 'adds' | 'code'>) => of.length ? 'Other code can add too, too quickly to be seen or through another name.' : v.code?.length ? 'The lines that add to it were not seen running.' : v.code && v.adds.length ? 'The lines that put something in it can also add nothing, or only a number. So no event is shown.' : '';
/** Whether the question makes sense: a recording of one command has no events to tell apart. */
export const hasEvents = (rec: Recording) => rec.roots.some(r => r.kind !== 'command');
