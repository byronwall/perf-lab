/** The function that made a call whose stack the recorder could not see: after an `await` the runtime calls the user's code from an empty
 *  stack. The CPU samples of that same run, up to the call, show which function ran. The template writer and the page both use this. */
import type { Analysis } from '../../src/engine/index.ts';
import type { Id } from '../../src/recording.ts';

export function near({ rec, graph: g }: Analysis, node: Id): Id {
  const n = rec.nodes[node], c = n?.creator ?? -1; if (c < 0) return -1;
  for (let j = g.nrAt[c]; j < g.nrAt[c + 1]; j++) {
    const r = rec.runs[g.nr[j]]; if (r.t0 > n.init || r.t1 < n.init) continue;
    let best = -1, at = -Infinity;
    for (const s of rec.samples) if (s.thread === r.thread && s.t >= r.t0 && s.t <= n.init && s.t > at) { const f = rec.stacks[s.stack]?.find(f => rec.frames[f].kind === 'own'); if (f !== undefined) { best = f; at = s.t; } }
    return best;
  }
  return -1;
}
