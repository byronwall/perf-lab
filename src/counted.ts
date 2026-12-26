/** Which event added the entries of a Python list, dict, set or deque. The recorder reads its length where an event begins and ends and where a thread waits, so this is
 *  a count and not a guess. It is a change of length: an entry that came in the place of another one is not seen. */
import type { Keeps } from './memory.ts';
import type { Id, Recording, Variable } from './recording.ts';

type Change = { added: number; removed: number };
export type Count = Change & { name: string; /** One of them. */ root: Id };
export type Counted = { of: Count[]; /** Not in the task or thread in which an event began, or not in an event. */ other: Change; /** Nobody can say who did it. */ lost: (Change & { why: string })[] };

const WHY: Record<number, string> = {
  [-2]: 'came or went while more than one thread could run', [-3]: 'came or went while perfly did not count, to keep its cost low',
  [-4]: 'came or went when perfly could not say which code ran, as with a thread of a C library, gevent, trio or uvloop',
};

export function counted(rec: Recording, v: Pick<Variable, 'counts' | 'largest'>): Counted | undefined {
  const c = v.counts, entries = v.largest.entries; if (!c || entries === undefined) return;
  const by = new Map<string, Count>(), other = { added: 0, removed: 0 }, lost: Counted['lost'] = []; let n = c.before;
  const add = (to: Change, added: number, removed: number) => { to.added += added; to.removed += removed; };
  if (n) lost.push({ why: 'were in it when the count began', added: n, removed: 0 });
  for (const [root, added, removed] of c.steps) {
    n += added - removed; if (root === -1) add(other, added, removed); else if (root < 0) lost.push({ why: WHY[root], added, removed });
    else { const { name } = rec.roots[root]; let x = by.get(name); if (!x) by.set(name, x = { name, root, added: 0, removed: 0 }); add(x, added, removed); }
  }
  if (n !== entries) lost.push({ why: 'came or went after the count had ended', added: Math.max(0, entries - n), removed: Math.max(0, n - entries) });
  return { of: [...by.values()].sort((a, b) => b.added - a.added || b.removed - a.removed), other, lost };
}

const num = (n: number) => n.toLocaleString('en'), list = (l: string[]) => l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0];
export const OTHER = 'Work that an event started, or other code';
/** Such as `+540 entries`, or `+100 −20 entries`. */
export const change = (x: Change) => `${[x.added ? `+${num(x.added)}` : '', x.removed ? `−${num(x.removed)}` : ''].filter(Boolean).join(' ')} ${x.added + x.removed === 1 ? 'entry' : 'entries'}`;
export const any = (x: Change) => x.added + x.removed > 0;
export const unknown = (c: Counted) => c.lost.reduce((s, x) => ({ added: s.added + x.added, removed: s.removed + x.removed }), { added: 0, removed: 0 });
/** What the counts rest on. */
export function countedWords(c: Counted): string {
  const seen = c.of.length > 0 || any(c.other);
  return [...(c.lost.length ? [`Not known: ${list(c.lost.map(x => `${num(x.added + x.removed)} ${x.why}`))}.`] : []),
    seen || c.lost.length ? 'perfly counts by the length, so entries that came in the place of others are not seen.' : 'perfly saw no change of its length.'].join(' ');
}

/** One variable in one line, for the terminal and for an agent. */
export function countedLine(v: { name: string }, c: Counted) {
  const rows = [...c.of.slice(0, 3).map(x => `${x.name} ${change(x)}`), ...(c.of.length > 3 ? [`${c.of.length - 3} more events`] : []), ...(any(c.other) ? [`${OTHER.toLowerCase()} ${change(c.other)}`] : [])];
  return `${v.name}: ${rows.length ? `${rows.join('; ')}. ` : ''}${countedWords(c)}`;
}

/** The lines for the terminal, under the variables. */
/** Whether the question makes sense: a recording of one command has no events to tell apart. */
export const hasEvents = (rec: Recording) => rec.roots.some(r => r.kind !== 'command');
export const countedText = (rec: Recording, k: Keeps) => hasEvents(rec) ? k.variables.slice(0, 3).flatMap(v => { const c = counted(rec, v); return c ? [`  ${countedLine(v, c)}`] : []; }) : [];
