import type { Span } from './recording.ts';

type Group = { name: string; attrs: Record<string, string | number | null>; count: number; incomplete: number; us: number };

/** One observation per recorded span. A span can cover multiple operations. */
export function spanGroups(spans: Span[], keys: string[]): Group[] {
  const groups = new Map<string, Group>();
  for (const { name, attrs, t0, t1, atEnd } of spans) {
    const values = keys.map(k => Object.hasOwn(attrs, k) ? attrs[k] : null);
    const id = JSON.stringify([name, ...values]);
    let g = groups.get(id);
    if (!g) {
      g = { name, attrs: Object.fromEntries(keys.map((k, i) => [k, values[i]])), count: 0, incomplete: 0, us: 0 };
      groups.set(id, g);
    }
    if (t1 < 0 || atEnd) g.incomplete++;
    else { g.count++; g.us += t1 - t0; }
  }
  return [...groups.values()].sort((a, b) => b.us - a.us);
}
