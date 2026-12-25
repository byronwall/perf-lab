/** Where the recording has a hole: the log of the recorder was full. */
import { a, data, once } from './data.ts';
import { threadOf } from './ui.tsx';
import type { Id } from '../../src/recording.ts';

/** The recorder's log was full: from this time a thread of that process has no runs. */
const lost = once((): { t: number; threads: Id[] } | undefined => {
  const m = data.rec.meta.gaps.map(g => /Nothing after ([\d,]+) ms is recorded/.exec(g)).find(Boolean); if (!m) return undefined;
  const t = +m[1].replace(/,/g, '') * 1000, g = a.graph; return { t, threads: data.rec.threads.flatMap((x, i) => x.runtime !== 'browser' && g.trAt[i] < g.trAt[i + 1] && data.rec.runs[g.trAt[i + 1] - 1].t1 <= t + 1000 ? [i] : []) };
});
/** The log of the request's own thread was full. */
export const blind = (i: Id) => !!lost()?.threads.includes(threadOf(i));
/** From this time on, nothing is known of the server side of a request: its log was full. */
export const darkFrom = (i: Id): number | undefined => { const g = lost(), r = data.rec.roots, open = (k: Id) => r[k].t1 < 0 || r[k].t1 > (g?.t ?? 0); return g && open(i) && (g.threads.includes(threadOf(i)) || (a.graph.kids.get(i) ?? []).some(k => open(k) && g.threads.includes(threadOf(k)))) ? g.t : undefined; };
