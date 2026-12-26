/** Where the time of a whole recording is, beside the findings, which explain one path. It says where time is and never what a change saves.
 *  Each line and number is as the recording has it: what the recording does not say is '' or left out, not guessed. */
import { frameText, offCpu, type Graph } from './graph.ts';
import type { Id, Recording, Span, Us } from '../recording.ts';

export type Place = {
  /** The user's code, such as `read (a.ts:12)`. '' when the recording does not say. Python has one name for all lambdas of a scope, so more than one line can be more than one lambda. */ where: string; file: string; line: number;
  /** The next code of the user above it, the one with the most time. '' when there is none. */ from: string; /** Its part of `us`, and how many there are. */ fromShare: number; callers: number;
  us: Us; share: number;
};
/** `us`: the time in which at least one was open. Calls overlap, so their times do not add up. */
export type Calls = Place & {
  /** Such as readFile, or the name of a program. */ what: string; calls: number;
  /** How many different files or commands. Absent when the recording cut a name short. */ different?: number;
  /** How many began while another of them was open. */ overlap: number;
  /** Python tells of each wait for a program, not of its start. */ waits: boolean;
  /** The root whose code asks, when `where` is ''. */ by: string;
};
/** `code`: of the time in the samples, `sampled`, in which code ran or a call blocked its thread. `unnamed`: the part with no code of the user. */
export type Whole = { end: Us; sampled: Us; unnamed: Us; code: Place[]; files: Calls[]; commands: Calls[] };

const NO_NAME = /<(lambda|genexpr|listcomp|setcomp|dictcomp)>$/;
const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$/, LONGEST = 300; // the recorder cuts a command there

/** The innermost code of the user in a stack, and the next one above it that is another place: a function of the same name can be another function. `ours`: the recorder itself works there, not code that it calls. */
function code(rec: Recording, stack: Id): { at: Id; from: Id; ours: boolean } {
  const s = rec.stacks[stack] ?? []; let at = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    const f = rec.frames[s[i]];
    if (RECORDER.test(f.file)) { if (at < 0) return { at, from: -1, ours: true }; continue; }
    if (f.kind !== 'own' || f.file.startsWith('async node:') || f.file === 'v8/gc') continue; // v8/gc: how the recorder starts a collection
    if (at < 0) at = s[i]; else if (f.line !== rec.frames[at].line || frameText(rec, s[i]) !== frameText(rec, at)) return { at, from: s[i], ours: false };
  }
  return { at, from: -1, ours: false };
}
const most = <K>(m: Map<K, Us>): K => [...m].reduce((a, b) => b[1] > a[1] ? b : a)[0];
/** The time in which at least one of these was open, and how many began while another was. */
function union(open: [Us, Us][]) {
  let us = 0, to = -1, overlap = 0;
  for (const [a, b] of open.sort((x, y) => x[0] - y[0])) { if (a < to) overlap++; if (b > to) { us += b - Math.max(a, to); to = b; } }
  return { us, overlap };
}

export function whole(g: Graph): Whole {
  const { rec } = g, end = rec.meta.end, fns = new Map<string, Map<Id, Map<Id, Us>>>(); // function, caller, line of the function
  const place = (at: Id, from: Map<Id, Us>, us: Us) => { const f = rec.frames[at], k = most(from); return { where: frameText(rec, at), file: f?.file ?? '', line: f?.line ?? 0, from: frameText(rec, k), fromShare: from.get(k)! / (us || 1), callers: from.size }; };
  let sampled = 0, unnamed = 0;
  for (const s of rec.samples) {
    if (offCpu(rec, s.stack)) continue;
    const c = code(rec, s.stack); if (c.ours) continue;
    sampled += s.us; if (c.at < 0) { unnamed += s.us; continue; }
    // A sample has the line of the function in Node and Chrome, and the line that ran in Python.
    const f = rec.frames[c.at], k = `${f.file}\n${f.name}${rec.threads[s.thread]?.runtime === 'python' ? '' : `\n${f.line}`}`;
    let e = fns.get(k); if (!e) fns.set(k, e = new Map());
    let at = e.get(c.from); if (!at) e.set(c.from, at = new Map());
    at.set(c.at, (at.get(c.at) ?? 0) + s.us);
  }
  // A call knows only the code that ran when it began, and that has the line of the await before it. The node that the call made has the stack of the call itself.
  const made = new Map<Id, Id[]>(); // the calls that each node made, in time
  rec.nodes.forEach((n, i) => { if (n.io?.kind === 'fs' || n.io?.kind === 'child') { const l = made.get(n.creator); if (l) l.push(i); else made.set(n.creator, [i]); } });
  for (const l of made.values()) l.sort((a, b) => rec.nodes[a].init - rec.nodes[b].init || a - b);
  const after = (l: Id[], t: Us) => { let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (rec.nodes[l[m]].init < t) lo = m + 1; else hi = m; } return lo; };
  const stackAt = (s: Span, until: Us): Id => {
    const l = made.get(s.node) ?? [], of = (i: Id) => rec.nodes[i].io!.kind === s.attrs.io;
    // The node of a command is made just before the call, and it has the command as its detail. That of a file is made in the call, so before the next one.
    const i = s.attrs.io === 'child' ? l.findLast(i => of(i) && rec.nodes[i].init <= s.t0 && rec.nodes[i].io!.detail === s.name) : l[after(l, s.t0)];
    return i === undefined || !of(i) || (s.attrs.io === 'fs' && rec.nodes[i].init > Math.min(until, s.t1)) ? -1 : rec.nodes[i].stack;
  };
  const calls = (kind: string): Calls[] => {
    const own = rec.spans.filter(s => s.attrs.io === kind), next = new Map<Id, Us>(), until = own.map(() => Infinity);
    for (let i = own.length - 1; i >= 0; i--) { until[i] = next.get(own[i].node) ?? Infinity; next.set(own[i].node, own[i].t0); }
    const by = new Map<string, { at: Id; from: Map<Id, [Us, Us][]>; what: string; by: string; waits: boolean; open: [Us, Us][]; names: Set<string>; cut: boolean }>();
    const put = (name: string, t0: Us, t1: Us, root: Id, stack: Id, waits: boolean) => {
      const c = code(rec, stack), f = rec.frames[c.at], what = name.split(' ')[0].split('/').pop()!, owner = f || root < 0 ? '' : rec.roots[root].name, k = [what, f?.file, f?.name, f?.line, owner, waits].join('\n');
      let e = by.get(k); if (!e) by.set(k, e = { at: c.at, from: new Map(), what, by: owner, waits, open: [], names: new Set(), cut: false });
      e.open.push([t0, t1]); e.names.add(name); const l = e.from.get(c.from); if (l) l.push([t0, t1]); else e.from.set(c.from, [[t0, t1]]); if (name.length >= LONGEST) e.cut = true;
    };
    for (const n of rec.nodes) if (kind === 'child' && n.type === 'subprocess' && n.io?.done !== undefined && n.io.done >= n.init) put(n.io.detail, n.init, n.io.done, n.root, n.stack, true);
    // A call that blocks makes no node, so its line is not known.
    own.forEach((s, i) => put(s.name, s.t0, s.t1, s.root, /^\w+Sync /.test(s.name) ? -1 : stackAt(s, until[i]), false));
    return [...by.values()].map(({ at, from, open, names, cut, ...e }) => {
      const { us, overlap } = union(open);
      return { ...place(at, new Map([...from].map(([k, l]) => [k, union(l).us])), us), ...e, calls: open.length, ...(cut ? {} : { different: names.size }), overlap, us, share: us / (end || 1) };
    }).sort((a, b) => b.us - a.us);
  };
  const rows = [...fns.values()].map(e => {
    const from = new Map([...e].map(([k, at]) => [k, [...at.values()].reduce((a, b) => a + b, 0)])), us = [...from.values()].reduce((a, b) => a + b, 0);
    const row = place(most(e.get(most(from))!), from, us); // a line that this caller ran
    const lines = [...new Set([...e.values()].flatMap(at => [...at.keys()].map(i => rec.frames[i].line)))].sort((a, b) => a - b);
    if (lines.length > 1 && NO_NAME.test(rec.frames[most(e.get(most(from))!)].name)) row.where = row.where.replace(/:\d+\)$/, `, lines ${lines[0]} to ${lines.at(-1)})`);
    return { ...row, us, share: us / sampled };
  });
  return { end, sampled, unnamed, code: rows.sort((a, b) => b.us - a.us), files: calls('fs'), commands: calls('child') };
}
