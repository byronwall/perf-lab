/** Which event added the entries of a Python list, dict, set or deque. The recorder reads its length before and after each run, so this is a count and
 *  not a guess. It is a change of length: what came in and went out inside one run is not seen. */
import { size, type Keeps } from './memory.ts';
import type { Id, Recording, Variable } from './recording.ts';

/** Whether the question makes sense: a recording of one command has no events to tell apart. */
export const tellsEvents = (rec: Recording) => rec.roots.some(r => r.kind !== 'command');

type Why = 'both' | 'between' | 'unread' | 'other' | 'later' | 'before';
export type Count = { name: string; /** One of them, or -1. */ root: Id; added: number; removed: number; /** In how many events of this name, of all. */ in: number; all: number };
export type Counted = {
  /** That it has at the end. */ entries: number; of: Count[]; /** Entries of which no event is known. */ lost: { why: Why; added: number; removed: number }[];
  /** Each entry of now was seen to come in, and no run made it shorter. So the counts are of what is in it, and not only of how its length changed. */ exact: boolean;
  /** The only event that added to it, when no run made it shorter and what the entries hold is still the same. Then it has the bytes of the variable. */ one?: Count;
};

const memo = new WeakMap<Recording, (n: Id) => 'other' | 'later' | undefined>();
/** Why a step does not count for its event: it also works for another one, such as a queue worker, or it ran after its event had ended. */
function doubtOf(rec: Recording) {
  const { nodes, roots } = rec, first = new Map<Id, number>(), known = new Map<Id, boolean>(); for (const r of rec.runs) first.set(r.node, Math.min(r.t0, first.get(r.node) ?? Infinity));
  const isIn = (root: Id, outer: Id) => { for (let r = root, n = 0; r >= 0 && n < 50; n++) { const f = roots[r].first, c = f < 0 ? -1 : nodes[f].creator; r = c < 0 ? -1 : nodes[c].root; if (r === outer) return true; } return false; };
  /** Another event ended its wait, or gave it something through a queue. To get a lock from another event does not count. */
  const fed = (i: Id) => {
    const n = nodes[i]; if (n.took) return true; if ((n.hold ?? -1) >= 0) return false;
    const s = n.trigger >= 0 ? nodes[n.trigger].settler : n.settler, r = s < 0 ? -1 : nodes[s].root;
    return r >= 0 && r !== n.root && roots[r].kind !== 'command' && roots[r].name !== roots[n.root]?.name && !isIn(r, n.root);
  };
  /** Also when that was at an earlier step of the same work. */
  const other = (i: Id) => { const way: Id[] = []; let c = i, is = false; while (c >= 0 && nodes[c].root === nodes[i].root && way.length < 1e6) { const k = known.get(c); if (k !== undefined) { is = k; break; } way.push(c); if (fed(c)) { is = true; break; } c = nodes[c].creator; } for (const x of way) known.set(x, is); return is; };
  const after = (i: Id) => { const { root } = nodes[i]; return root >= 0 && roots[root].t1 >= 0 && i !== roots[root].last && (first.get(i) ?? 0) >= roots[root].t1; };
  /** A task or thread that lives on after its event is a worker, also in the steps that it ran before that. The task in which the event ended is not one. */
  const worker = new Set<Id>();
  for (const i of first.keys()) if (after(i)) { const { root } = nodes[i], way: Id[] = []; for (let c = i; c >= 0 && nodes[c].root === root && !worker.has(c); c = nodes[c].creator) { way.push(c); if (nodes[c].kind === 'tick') break; } if (!way.includes(roots[root].last)) for (const c of way) worker.add(c); }
  return (i: Id) => other(i) ? 'other' : worker.has(i) || after(i) ? 'later' : undefined;
}

export function counted(rec: Recording, pid: number, v: Pick<Variable, 'counts' | 'largest' | 'times'>): Counted | undefined {
  const c = v.counts, entries = v.largest.entries; if (!c || entries === undefined) return;
  let doubt = memo.get(rec); if (!doubt) memo.set(rec, doubt = doubtOf(rec));
  const by = new Map<string, Count & { roots: Set<Id> }>(), lost = new Map<Why, { why: Why; added: number; removed: number }>();
  const lose = (why: Why, added: number, removed: number) => { const x = lost.get(why) ?? { why, added: 0, removed: 0 }; x.added += added; x.removed += removed; lost.set(why, x); };
  let n = c.before; if (n) lose('before', n, 0);
  for (const [step, added, removed] of c.steps) {
    n += added - removed; const why = step === -1 ? 'between' : step === -2 ? 'both' : step === -3 ? 'unread' : doubt(step); if (why) { lose(why, added, removed); continue; }
    const { root } = rec.nodes[step], name = root < 0 ? '' : rec.roots[root].name; let x = by.get(name); if (!x) by.set(name, x = { name, root, added: 0, removed: 0, in: 0, all: 0, roots: new Set() }); x.added += added; x.removed += removed; x.roots.add(root);
  }
  if (n !== entries) lose('between', Math.max(0, entries - n), Math.max(0, n - entries)); // after the last reading
  const threads = new Set(rec.threads.flatMap((t, i) => t.pid === pid ? [i] : [])), here = new Set<Id>(); for (const r of rec.runs) if (threads.has(r.thread)) here.add(rec.nodes[r.node].root);
  const all = new Map<string, number>(); for (const r of here) if (r >= 0) all.set(rec.roots[r].name, (all.get(rec.roots[r].name) ?? 0) + 1);
  const of = [...by.values()].map(({ roots, ...x }) => ({ ...x, in: roots.size, all: all.get(x.name) ?? 0 })).sort((a, b) => b.added - a.added || b.removed - a.removed), out = [...lost.values()].sort((a, b) => b.added - a.added);
  const exact = c.same && ![...of, ...out].some(x => x.removed);
  return { entries, of, lost: out, exact, one: exact && c.whole && v.times === 1 && of.length === 1 && !out.length ? of[0] : undefined };
}

const num = (n: number) => n.toLocaleString('en'), noun = (n: number) => `${num(n)} ${n === 1 ? 'entry' : 'entries'}`, list = (l: string[]) => l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0];
/** What one event did, such as `540 of 540 entries`, or `+100 −20`. */
export const change = (c: Counted, x: { added: number; removed: number }) => c.exact ? `${num(x.added)} of ${noun(c.entries)}` : [x.added ? `+${num(x.added)}` : '', x.removed ? `−${num(x.removed)}` : ''].filter(Boolean).join(' ');
export const unknown = (c: Counted) => c.lost.reduce((s, x) => ({ added: s.added + x.added, removed: s.removed + x.removed }), { added: 0, removed: 0 });
export const countedBy = (c: Counted) => c.of.length ? `${list(c.of.slice(0, 3).map(x => `${x.name || 'code outside any event'} (${change(c, x)})`))}${c.of.length > 3 ? ` and ${c.of.length - 3} more` : ''}` : '';

const WHY: Record<Why, string> = {
  before: 'were in it when the count began', both: 'came or went while two threads ran', between: 'came or went outside of the runs that perfly sees', unread: 'came or went while perfly did not count, to keep its cost low',
  other: 'came or went in a step that also worked for another event, such as a queue worker', later: 'came or went in work that went on after its event had ended',
};
/** What the counts rest on. */
export function countedWords(c: Counted): string {
  const u = unknown(c), out: string[] = [];
  if (!c.of.length) out.push(u.added || u.removed ? '' : 'Not known. It was empty all the time.');
  else out.push('perfly read its length before and after each run.');
  if (u.added || u.removed) out.push(`Not known: ${list(c.lost.map(x => `${num(x.added + x.removed)} ${WHY[x.why]}`))}.`);
  if (c.of.length && !c.exact) out.push(`Its length changed as shown, and it has ${noun(c.entries)} now. An entry that came in the place of another one inside one run is not seen, so which event put in what it has now is not known.`);
  else if (c.of.length === 1 && !c.lost.length && !c.one) out.push('Only its own entries count. What the entries hold can have changed later, so no event gets the bytes.');
  return out.filter(Boolean).join(' ');
}

/** What events left behind in the Python variables: the bytes of those that only one event filled. No bytes are split by a count of entries. */
export function leftByCount(rec: Recording, k: Pick<Keeps, 'variables'>) {
  const by = new Map<string, { name: string; root: Id; bytes: number; variables: string[] }>();
  for (const v of k.variables) { const x = counted(rec, v.pid, v)?.one; if (!x) continue; const had = by.get(x.name) ?? { name: x.name, root: x.root, bytes: 0, variables: [] }; had.bytes += v.bytes; if (!had.variables.includes(v.name)) had.variables.push(v.name); by.set(x.name, had); }
  return [...by.values()].sort((a, b) => b.bytes - a.bytes);
}

/** One variable in one line, for the terminal and for an agent. */
export const countedLine = (v: { name: string }, c: Counted) => `${v.name}: ${c.of.length ? `${c.exact ? 'filled by' : 'its length changed in'} ${countedBy(c)}. ` : ''}${countedWords(c)}`;

/** The lines for the terminal, under the variables. */
export function countedText(rec: Recording, k: Keeps): string[] {
  if (!tellsEvents(rec) || !k.variables.some(v => v.counts)) return [];
  const rows = k.variables.slice(0, 3).flatMap(v => { const c = counted(rec, v.pid, v); return c ? [`  ${countedLine(v, c)}`] : []; });
  const left = leftByCount(rec, k), sum = left.reduce((s, x) => s + x.bytes, 0);
  return [...rows, `  Left behind: ${[...left.slice(0, 3).map(x => `${x.name || 'code outside any event'} ${size(x.bytes)}`), ...(left.length > 3 ? [`others ${size(left.slice(3).reduce((s, x) => s + x.bytes, 0))}`] : []), `not known ${size(k.total - sum)}`].join(', ')}, of ${size(k.total)} in variables`];
}
