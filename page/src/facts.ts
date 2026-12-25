/** Small facts about one event, for the inspector. */
import { count, data, elapsed, once, quantile } from './data.ts';
import type { Id, IoKind } from '../../src/recording.ts';

const NAME: Record<IoKind, string> = { net: 'network', fs: 'file', db: 'database', dns: 'DNS', child: 'process', threadpool: 'thread pool', other: 'other' };
const calls = once(() => { const out: Partial<Record<IoKind, number>>[] = data.rec.roots.map(() => ({})); for (const n of data.rec.nodes) if (n.io && n.root >= 0) out[n.root][n.io.kind] = (out[n.root][n.io.kind] ?? 0) + 1; return out; });
/** "3 network, 1 file" */
export const callsOf = (i: Id) => (Object.entries(calls()[i]) as [IoKind, number][]).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${count(n)} ${NAME[k]}`).join(', ');

const lengths = once(() => { const m = new Map<string, number[]>(); data.rec.roots.forEach((r, i) => (m.get(r.name) ?? m.set(r.name, []).get(r.name)!).push(elapsed(i))); for (const l of m.values()) l.sort((x, y) => x - y); return m; });
/** How long it took beside the others of its name. With fewer than 5 there is no middle worth a name. */
export const versus = (i: Id) => { const l = lengths().get(data.rec.roots[i].name)!; if (l.length < 5) return ''; const k = elapsed(i) / (quantile(l, 0.5) || 1), slower = l.filter(x => x > elapsed(i)).length; return `${k >= 10 ? Math.round(k) : k.toFixed(1)}× the median of its name, ${slower ? `${count(slower)} of ${count(l.length)} took longer` : `the slowest of ${count(l.length)}`}`; };
