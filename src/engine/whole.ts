/** Where the time of a whole recording is, beside the findings, which explain one path. It says where time is and never what a change saves. */
import { offCpu, spot, type Graph } from './graph.ts';
import type { Id, Span, Us } from '../recording.ts';

/** `us`: for code, the CPU time of its samples. For calls, the time in which at least one was open: calls overlap, so their times do not add up. */
export type Place = { /** Where in the user's code. '' when the recording does not say. */ where: string; us: Us; share: number };
export type Calls = Place & { /** Such as readFile, or the name of a program. */ what: string; calls: number; different: number; /** At least two calls, and for 95% of their time only one was open. */ oneByOne: boolean; /** The root whose code asks, when `where` is ''. */ by: string };
export type Whole = { /** Length of the recording. */ end: Us; /** CPU time in samples. `unnamed`: the part with no code of the user. */ cpu: Us; unnamed: Us; code: Place[]; files: Calls[]; commands: Calls[] };

const RECORDER = /\/record\/(node\.mjs|python\/perfly_record\.py)$/;

export function whole(g: Graph): Whole {
  /** A place in the user's code. Node's own loader, which waits for the first file of a program, is not. */
  const text = (stack: Id, wait = false) => { const p = spot(g, stack, wait); return p && !g.rec.frames[p.frame].file.startsWith('async node:') ? p.text : ''; };
  const { rec } = g, end = rec.meta.end, byCode = new Map<string, Us>();
  let cpu = 0, unnamed = 0;
  for (const s of rec.samples) {
    if (offCpu(rec, s.stack)) continue;
    const st = rec.stacks[s.stack] ?? [], p = text(s.stack);
    if (st.some(x => RECORDER.test(rec.frames[x].file))) continue; // the recorder's own work
    cpu += s.us;
    if (p) byCode.set(p, (byCode.get(p) ?? 0) + s.us); else unnamed += s.us;
  }
  // A call knows only the code that ran when it began, and that has the line of the await before it. The node that the call made has the stack of the call itself.
  const made = new Map<Id, Id[]>(); // the calls that each node made, in time
  rec.nodes.forEach((n, i) => { if (n.io && (n.io.kind === 'fs' || n.io.kind === 'child')) { const l = made.get(n.creator); if (l) l.push(i); else made.set(n.creator, [i]); } });
  for (const l of made.values()) l.sort((a, b) => rec.nodes[a].init - rec.nodes[b].init || a - b);
  const line = (s: Span, until: Us): string => {
    const l = made.get(s.node) ?? [], of = (i: Id) => rec.nodes[i].io!.kind === s.attrs.io;
    // The node of a command is made just before the call, and it has the command as its detail. That of a file is made in the call, so before the next one.
    const i = s.attrs.io === 'child' ? l.findLast(i => of(i) && rec.nodes[i].init <= s.t0 && rec.nodes[i].io!.detail === s.name) : l[after(l, s.t0)];
    return i === undefined || !of(i) || (s.attrs.io === 'fs' && rec.nodes[i].init > Math.min(until, s.t1)) ? '' : text(rec.nodes[i].stack, true);
  };
  const after = (l: Id[], t: Us) => { let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (rec.nodes[l[m]].init < t) lo = m + 1; else hi = m; } return lo; };
  const calls = (kind: string): Calls[] => {
    const own = rec.spans.filter(s => s.attrs.io === kind), next = new Map<Id, Us>(), until = own.map(() => Infinity);
    for (let i = own.length - 1; i >= 0; i--) { until[i] = next.get(own[i].node) ?? Infinity; next.set(own[i].node, own[i].t0); }
    const by = new Map<string, { where: string; what: string; by: string; at: [Us, Us][]; names: Set<string> }>();
    const add = (name: string, t0: Us, t1: Us, root: Id, where: string) => {
      const verb = name.split(' ')[0].split('/').pop()!, owner = where || root < 0 ? '' : rec.roots[root].name;
      const k = `${verb}\n${where}\n${owner}`; let e = by.get(k); if (!e) by.set(k, e = { where, what: verb, by: owner, at: [], names: new Set() });
      e.at.push([t0, t1]); e.names.add(name);
    };
    // Python has no call beside the node: the node has the command and its end.
    for (const n of rec.nodes) if (n.io?.kind === kind && n.io.detail && n.io.done !== undefined && n.io.done >= n.init) add(n.io.detail, n.init, n.io.done, n.root, text(n.stack, true));
    own.forEach((s, i) => {
      // A call that blocks makes no node, so its line is not known.
      add(s.name, s.t0, s.t1, s.root, /^\w+Sync /.test(s.name) ? '' : line(s, until[i]));
    });
    return [...by.values()].map(({ at, names, ...e }) => {
      at.sort((a, b) => a[0] - b[0]);
      let us = 0, sum = 0, to = -1;
      for (const [a, b] of at) { sum += b - a; if (b > to) { us += b - Math.max(a, to); to = b; } }
      return { ...e, calls: at.length, different: names.size, oneByOne: at.length > 1 && sum - us <= 0.05 * us, us, share: us / (end || 1) };
    // One program that runs all the time, such as a wrapper or a worker, has its own rows.
    }).filter(x => !(kind === 'child' && x.calls === 1 && x.share > 0.95)).sort((a, b) => b.us - a.us);
  };
  return { end, cpu, unnamed, code: [...byCode].map(([where, us]) => ({ where, us, share: us / cpu })).sort((a, b) => b.us - a.us), files: calls('fs'), commands: calls('child') };
}
