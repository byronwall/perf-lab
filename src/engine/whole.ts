/** Where the time of a whole recording is, beside the findings, which explain one path. It says where time is and never what a change saves.
 *  Each line and number is as the recording has it: what the recording does not say is '' or left out, not guessed. */
import { frameText, offCpu, type Graph } from './graph.ts';
import type { Id, Recording, Span, Us } from '../recording.ts';

export type Place = {
  /** The user's code, such as `read (a.ts:12)`. '' when the recording does not say. Python has one name for all lambdas of a scope, so more than one line can be more than one lambda. */ where: string; file: string; line: number;
  /** The next code of the user above it, the one with the most time. '' when there is none. */ from: string; /** Its part of `us`, 0 when there is none. */ fromShare: number; /** How many there are. Absent when the recording does not have the caller of some of the time. */ callers?: number;
  us: Us; share: number;
};
/** `us`: the time in which at least one was open. Calls overlap, so their times do not add up. */
export type Calls = Place & {
  /** Such as readFile, or the name of a program. */ what: string; calls: number;
  /** How many different files or commands. Absent when the recording cut a name short. */ different?: number;
  /** How many began while another of them was open. */ overlap: number;
  /** Python tells of each wait for a program, not of its start. */ waits: boolean;
  /** The root whose code asks, when `where` is ''. */ by: string;
  /** The processes that asked, when one of them is not the command itself. `own`: the command itself is one too. */ inside?: { name: string; n: number; own: boolean };
};
/** `code`: of the time in the samples, `sampled`, in which code ran or a call blocked its thread. `unnamed`: the part with no code of the user. */
export type Whole = { end: Us; sampled: Us; unnamed: Us; code: Place[]; files: Calls[]; commands: Calls[] };

const NO_NAME = /<(lambda|genexpr|listcomp|setcomp|dictcomp)>$/;
const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$/, LONGEST = 300; // the recorder cuts a command there

/** For each frame, the first one that is the same place. Node writes one file as a path, and after an await as an address. */
function places(rec: Recording): Id[] {
  const first = new Map<string, Id>();
  return rec.frames.map((f, i) => {
    const k = `${f.name}\n${f.file.replace(/^(async )?(file:\/\/)?/, '')}\n${f.line}`; if (!first.has(k)) first.set(k, i); return first.get(k)!;
  });
}
/** The innermost code of the user in a stack, and the next one above it that is another place: a function of the same name can be another function. `ours`: the recorder itself works there, not code that it calls. */
function code(rec: Recording, same: Id[], stack: Id): { at: Id; from: Id; ours: boolean } {
  const s = rec.stacks[stack] ?? []; let at = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    const f = rec.frames[s[i]];
    if (RECORDER.test(f.file)) { if (at < 0) return { at, from: -1, ours: true }; continue; }
    if (f.kind !== 'own' || f.file.startsWith('async node:') || f.file === 'v8/gc') continue; // v8/gc: how the recorder starts a collection
    if (at < 0) at = same[s[i]]; else if (same[s[i]] !== at) return { at, from: same[s[i]], ours: false };
  }
  return { at, from: -1, ours: false };
}
/** What the names have in common, in whole words. */
export function common(names: string[]): string { let w = names[0].split(' '); for (const n of names) { const v = n.split(' '); let i = 0; while (i < w.length && w[i] === v[i]) i++; w = w.slice(0, i); } return w.length === names[0].split(' ').length ? names[0] : `${w.join(' ')} …`; }
const most = <K>(m: Map<K, Us>): K => [...m].reduce((a, b) => b[1] > a[1] ? b : a)[0];
/** The time in which at least one of these was open, and how many began while another was. */
function union(open: [Us, Us][]) {
  let us = 0, to = -1, overlap = 0;
  for (const [a, b] of open.sort((x, y) => x[0] - y[0])) { if (a < to) overlap++; if (b > to) { us += b - Math.max(a, to); to = b; } }
  return { us, overlap };
}

export function whole(g: Graph): Whole {
  const { rec } = g, same = places(rec), end = rec.meta.end, fns = new Map<string, Map<Id, Map<Id, Us>>>(); // function, caller, line of the function
  const place = (at: Id, from: Map<Id, Us>, us: Us) => { const f = rec.frames[at], known = new Map([...from].filter(([k]) => k >= 0)), k = known.size ? most(known) : -1; return { where: frameText(rec, at), file: f?.file ?? '', line: f?.line ?? 0, from: frameText(rec, k), fromShare: k < 0 ? 0 : from.get(k)! / (us || 1), ...(known.size < from.size ? {} : { callers: from.size }) }; };
  let sampled = 0, unnamed = 0;
  for (const s of rec.samples) {
    if (offCpu(rec, s.stack)) continue;
    const c = code(rec, same, s.stack); if (c.ours) continue;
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
  const threadOf = new Map<Id, Id>(), command = new Map<number, string>(); for (const r of rec.runs) if (!threadOf.has(r.node)) threadOf.set(r.node, r.thread);
  const pidOf = (node: Id, root: Id) => rec.threads[threadOf.get(node) ?? threadOf.get(rec.roots[root]?.first) ?? -1]?.pid;
  let itself: number | undefined; for (const r of rec.roots) if (r.kind === 'command') { const pid = pidOf(r.first, -1); if (pid !== undefined && !command.has(pid)) command.set(pid, r.name); if (r.parent < 0) itself ??= pid; }
  const inside = (pids: Set<number>): Calls['inside'] => { const names = [...pids].filter(p => p !== itself).map(p => command.get(p) ?? ''); return names.length && !names.includes('') && itself !== undefined ? { name: common(names), n: names.length, own: pids.has(itself) } : undefined; };
  const calls = (kind: string): Calls[] => {
    const own = rec.spans.filter(s => s.attrs.io === kind), next = new Map<Id, Us>(), until = own.map(() => Infinity);
    for (let i = own.length - 1; i >= 0; i--) { until[i] = next.get(own[i].node) ?? Infinity; next.set(own[i].node, own[i].t0); }
    const by = new Map<string, { at: Id; from: Map<Id, [Us, Us][]>; what: string; by: string; waits: boolean; open: [Us, Us][]; names: Set<string>; pids: Set<number>; cut: boolean }>();
    const put = (name: string, t0: Us, t1: Us, root: Id, node: Id, stack: Id, waits: boolean) => {
      const c = code(rec, same, stack), f = rec.frames[c.at], what = name.split(' ')[0].split('/').pop()!, owner = f || root < 0 ? '' : rec.roots[root].name, k = [what, f?.file, f?.name, f?.line, owner, waits].join('\n');
      let e = by.get(k); if (!e) by.set(k, e = { at: c.at, from: new Map(), what, by: owner, waits, open: [], names: new Set(), pids: new Set(), cut: false });
      e.open.push([t0, t1]); e.names.add(name); const pid = pidOf(node, root); if (pid !== undefined) e.pids.add(pid); const l = e.from.get(c.from); if (l) l.push([t0, t1]); else e.from.set(c.from, [[t0, t1]]); if (name.length >= LONGEST) e.cut = true;
    };
    for (const n of rec.nodes) if (kind === 'child' && n.type === 'subprocess' && n.io?.done !== undefined && n.io.done >= n.init) put(n.io.detail, n.init, n.io.done, n.root, n.creator, n.stack, true);
    // In an older recording a call has no stack of its own, and one that blocks makes no node, so its line is not known.
    own.forEach((s, i) => put(s.name, s.t0, s.t1, s.root, s.node, s.stack ?? (/^\w+Sync /.test(s.name) ? -1 : stackAt(s, until[i])), false));
    return [...by.values()].map(({ at, from, open, names, pids, cut, ...e }) => {
      const { us, overlap } = union(open), asked = inside(pids);
      return { ...place(at, new Map([...from].map(([k, l]) => [k, union(l).us])), us), ...e, ...(asked && { inside: asked }), calls: open.length, ...(cut ? {} : { different: names.size }), overlap, us, share: us / (end || 1) };
    }).sort((a, b) => b.us - a.us);
  };
  const rows = [...fns.values()].map(e => {
    const from = new Map([...e].map(([k, at]) => [k, [...at.values()].reduce((a, b) => a + b, 0)])), us = [...from.values()].reduce((a, b) => a + b, 0);
    const by = [...from].filter(([k]) => k >= 0), at = most(e.get(most(by.length ? new Map(by) : from))!); // a line that the caller with the most time ran
    const row = place(at, from, us);
    const lines = [...new Set([...e.values()].flatMap(at => [...at.keys()].map(i => rec.frames[i].line)))].sort((a, b) => a - b);
    if (lines.length > 1 && NO_NAME.test(rec.frames[at].name)) row.where = row.where.replace(/:\d+\)$/, `, lines ${lines[0]} to ${lines.at(-1)})`);
    return { ...row, us, share: us / sampled };
  });
  return { end, sampled, unnamed, code: rows.sort((a, b) => b.us - a.us), files: calls('fs'), commands: calls('child') };
}
