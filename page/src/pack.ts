/** A list of like objects as columns. A recording has up to a million steps: as objects its JSON is ten times larger, and reading it is what makes the page slow to open. */
type Column = { /** Whole numbers: as they are, as the step from the row before, or as the distance from the column `from`. */ n?: number[]; how?: 'step' | 'from'; from?: string; /** Anything else: each value once, and where each row finds its own. 0 is "none". */ d?: unknown[]; i?: number[] };
export type Packed = { size: number; cols: Record<string, Column> };

const cost = (v: number[]) => { let s = 0; for (const x of v) s += x === 0 ? 1 : Math.log10(Math.abs(x) + 1) + (x < 0 ? 2 : 1); return s; };
export function pack(list: object[], base?: string): Packed {
  const rows = list as Record<string, unknown>[], keys = new Set<string>(), cols: Packed['cols'] = {};
  for (const r of rows) for (const k in r) keys.add(k);
  for (const k of keys) {
    if (rows.every(r => Number.isInteger(r[k]))) {
      const raw = rows.map(r => r[k] as number), step = raw.map((x, i) => i ? x - raw[i - 1] : x), best: [number, Column][] = [[cost(raw), { n: raw }], [cost(step), { n: step, how: 'step' }]];
      if (base && k !== base) { const far = rows.map((r, i) => raw[i] - (r[base] as number)); best.push([cost(far), { n: far, how: 'from', from: base }]); }
      cols[k] = best.sort((x, y) => x[0] - y[0])[0][1];
    } else {
      const seen = new Map<string, number>(), d: unknown[] = [null];
      cols[k] = { d, i: rows.map(r => { if (r[k] === undefined) return 0; const s = JSON.stringify(r[k]); let at = seen.get(s); if (at === undefined) { seen.set(s, at = d.length); d.push(r[k]); } return at; }) };
    }
  }
  return { size: rows.length, cols };
}
/** The rows are made by one function with every key in place, so that they all have one shape and the engine reads them fast. */
export function unpack<T>(p: Packed): T[] {
  const keys = Object.keys(p.cols), plain: Record<string, ArrayLike<unknown>> = {}, order = [...keys].sort((x, y) => +(p.cols[x].how === 'from') - +(p.cols[y].how === 'from'));
  for (const k of order) {
    const c = p.cols[k];
    if (c.d) { const d = c.d, i = c.i!, v = new Array<unknown>(p.size); for (let r = 0; r < p.size; r++) v[r] = i[r] ? d[i[r]] : undefined; plain[k] = v; continue; }
    const n = c.n!;
    if (c.how === 'step') for (let r = 1; r < p.size; r++) n[r] += n[r - 1];
    else if (c.how === 'from') { const b = plain[c.from!] as number[]; for (let r = 0; r < p.size; r++) n[r] += b[r]; }
    plain[k] = n;
  }
  // A literal written for these keys: a loop over the keys takes six times as long for half a million rows.
  if (!keys.length) return [];
  const make = new Function('c', 'n', `const o = new Array(n), ${keys.map((k, i) => `c${i} = c[${JSON.stringify(k)}]`).join(', ')}; for (let r = 0; r < n; r++) o[r] = { ${keys.map((k, i) => `${JSON.stringify(k)}: c${i}[r]`).join(', ')} }; return o;`);
  return make(plain, p.size) as T[];
}
/** The long lists of a recording, and the column that their other times are near. */
export const LISTS = { nodes: 'init', runs: 't0', spans: 't0', samples: 't', recorder: 't', pauses: 't0', holds: 'request', memory: 't', allocs: 'stack' } as const;
