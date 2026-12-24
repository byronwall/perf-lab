/** Who delays whom. Each instant that a root spends in a queue, or waits for a lock, a pool or another root's work, goes to the
 *  root that ran or held at that instant. Holders of a recorded resource share an instant equally. */
import type { Id } from '../recording.ts';
import { holders, spot, stackOf, type Graph } from './graph.ts';
import type { Ledger } from './ledger.ts';

export type How = 'loop' | 'lock' | 'pool' | 'threadpool' | 'shared' | 'request' | 'process';
export type BlameRow = {
  victim: Id;
  /** The root to blame. -1: code of no root, or nothing recorded. A root can delay itself. */
  culprit: Id;
  how: How; resource: Id;
  /** A node of the culprit in the largest piece: where to look. */
  node: Id;
  us: number;
};
export type BlameGroup = { name: string; how: How; resource: Id; /** Frame of the culprit's code. */ site: Id; us: number; victims: Id[]; culprits: Id[]; worst: BlameRow };
export type Blame = {
  /** One row for each victim, culprit, mechanism and resource. A victim's rows sum to its time in `self`, `queued`, `lock`, `pool`,
   *  `shared` and `request`, plus its time in a thread pool's queue. */
  rows: BlameRow[];
  /** Time that each root made other roots wait. */
  inflicted: Float64Array;
  /** Rows of other roots' delay by the culprit's name, mechanism and place in the code, largest first. */
  groups: BlameGroup[];
};

export function blame(g: Graph, ledgers: Ledger[]): Blame {
  const { roots, nodes } = g.rec, rows = new Map<string, BlameRow & { top: number }>(), inflicted = new Float64Array(roots.length);
  const add = (victim: Id, culprit: Id, how: How, resource: Id, node: Id, us: number) => {
    const k = `${victim}|${culprit}|${how}|${resource}`, r = rows.get(k);
    if (!r) rows.set(k, { victim, culprit, how, resource, node, us, top: us });
    else { r.us += us; if (us > r.top) { r.top = us; r.node = node; } }
  };
  for (const L of ledgers) for (const s of L.segs) {
    const dt = s.t1 - s.t0;
    if (s.via) add(L.root, s.root >= 0 && s.root !== L.root ? s.root : s.via.root, s.cause as How, s.by.resource, s.node, dt);
    else if (s.cause === 'self' || s.cause === 'queued') add(L.root, s.by.root, 'loop', -1, s.by.node, dt);
    else if (s.by.resource >= 0 && (s.cause === 'lock' || s.cause === 'pool' || s.cause === 'threadpool')) {
      const hs = holders(g, s.by.resource, s.t0, s.t1, g.nodeHold[s.node]).filter(h => g.holds[h].grant <= s.t0 && (g.holds[h].release < 0 || g.holds[h].release >= s.t1));
      if (!hs.length) add(L.root, -1, s.cause, s.by.resource, -1, dt);
      for (const h of hs) add(L.root, g.holds[h].root, s.cause, s.by.resource, g.holdNode[h], dt / hs.length);
    }
  }
  const groups = new Map<string, BlameGroup>(), out: BlameRow[] = [];
  for (const { top: _, ...r } of rows.values()) {
    out.push(r);
    if (r.culprit === r.victim) continue;
    if (r.culprit >= 0) inflicted[r.culprit] += r.us;
    const at = r.node >= 0 ? spot(g, stackOf(g, r.node))?.frame ?? -1 : -1, name = r.culprit >= 0 ? roots[r.culprit].name : '', k = `${name}|${r.how}|${r.resource}|${at}`;
    let x = groups.get(k);
    if (!x) groups.set(k, x = { name, how: r.how, resource: r.resource, site: at, us: 0, victims: [], culprits: [], worst: r });
    x.us += r.us;
    if (!x.victims.includes(r.victim)) x.victims.push(r.victim);
    if (r.culprit >= 0 && !x.culprits.includes(r.culprit)) x.culprits.push(r.culprit);
    if (r.us > x.worst.us) x.worst = r;
  }
  return { rows: out, inflicted, groups: [...groups.values()].sort((a, b) => b.us - a.us) };
}
