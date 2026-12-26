/** Where the time of a whole recording is, beside the findings, which explain one path. It says where time is and never what a change saves.
 *  Each line and number is as the recording has it: what the recording does not say is '' or left out, not guessed. */
import { frameText, offCpu, type Graph } from './graph.ts';
import type { Id, Recording, Span, Us } from '../recording.ts';

export type Place = {
  /** The user's code, such as `read (a.ts:12)`. '' when the recording does not say. */ where: string; file: string; line: number;
  /** The code that called it for most of `us`. '' when there is none. */ from: string;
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

const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$/, LONGEST = 300; // the recorder cuts a command there

/** The innermost code of the user in a stack, and the code that called it. `ours`: the recorder itself works there, not code that it calls. */
function code(rec: Recording, stack: Id): { at: Id; from: Id; ours: boolean } {
  const s = rec.stacks[stack] ?? []; let at = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    const f = rec.frames[s[i]];
    if (RECORDER.test(f.file)) { if (at < 0) return { at, from: -1, ours: true }; continue; }
    if (f.kind !== 'own' || f.file.startsWith('async node:')) continue;
    if (at < 0) at = s[i]; else if (f.name !== rec.frames[at].name || f.file !== rec.frames[at].file) return { at, from: s[i], ours: false };
  }
  return { at, from: -1, ours: false };
}
const most = (m: Map<Id, Us>) => { let id = -1, us = -1; for (const [k, v] of m) if (v > us) { id = k; us = v; } return id; };
const add = (m: Map<Id, Us>, k: Id, us: Us) => m.set(k, (m.get(k) ?? 0) + us);

export function whole(g: Graph): Whole {
  const { rec } = g, end = rec.meta.end, fns = new Map<string, { us: Us; at: Map<Id, Us>; from: Map<Id, Us> }>();
  const place = (at: Id, from: Id) => { const f = rec.frames[at]; return { where: frameText(rec, at), file: f?.file ?? '', line: f?.line ?? 0, from: frameText(rec, from) }; };
  let sampled = 0, unnamed = 0;
  for (const s of rec.samples) {
    if (offCpu(rec, s.stack)) continue;
    const c = code(rec, s.stack); if (c.ours) continue;
    sampled += s.us; if (c.at < 0) { unnamed += s.us; continue; }
    // A sample has the line of the function in Node and Chrome, and the line that ran in Python.
    const f = rec.frames[c.at], k = `${f.file}\n${f.name}${rec.threads[s.thread]?.runtime === 'python' ? '' : `\n${f.line}`}`;
    let e = fns.get(k); if (!e) fns.set(k, e = { us: 0, at: new Map(), from: new Map() });
    e.us += s.us; add(e.at, c.at, s.us); add(e.from, c.from, s.us);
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
    const by = new Map<string, { at: Id; from: Map<Id, Us>; what: string; by: string; waits: boolean; open: [Us, Us][]; names: Set<string>; cut: boolean }>();
    const put = (name: string, t0: Us, t1: Us, root: Id, stack: Id, waits: boolean) => {
      const c = code(rec, stack), f = rec.frames[c.at], what = name.split(' ')[0].split('/').pop()!, owner = f || root < 0 ? '' : rec.roots[root].name, k = [what, f?.file, f?.name, f?.line, owner, waits].join('\n');
      let e = by.get(k); if (!e) by.set(k, e = { at: c.at, from: new Map(), what, by: owner, waits, open: [], names: new Set(), cut: false });
      e.open.push([t0, t1]); e.names.add(name); add(e.from, c.from, t1 - t0); if (name.length >= LONGEST) e.cut = true;
    };
    for (const n of rec.nodes) if (kind === 'child' && n.type === 'subprocess' && n.io?.done !== undefined && n.io.done >= n.init) put(n.io.detail, n.init, n.io.done, n.root, n.stack, true);
    // A call that blocks makes no node, so its line is not known.
    own.forEach((s, i) => put(s.name, s.t0, s.t1, s.root, /^\w+Sync /.test(s.name) ? -1 : stackAt(s, until[i]), false));
    return [...by.values()].map(({ at, from, open, names, cut, ...e }) => {
      open.sort((a, b) => a[0] - b[0]);
      let us = 0, to = -1, overlap = 0;
      for (const [a, b] of open) { if (a < to) overlap++; if (b > to) { us += b - Math.max(a, to); to = b; } }
      return { ...place(at, most(from)), ...e, calls: open.length, ...(cut ? {} : { different: names.size }), overlap, us, share: us / (end || 1) };
    }).sort((a, b) => b.us - a.us);
  };
  return { end, sampled, unnamed, code: [...fns.values()].map(e => ({ ...place(most(e.at), most(e.from)), us: e.us, share: e.us / sampled })).sort((a, b) => b.us - a.us), files: calls('fs'), commands: calls('child') };
}
