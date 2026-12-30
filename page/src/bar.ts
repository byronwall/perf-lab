/** The pieces of a bar for a list of segments that can be much smaller than a pixel. A wide segment is drawn as it is. A run of small ones is
 *  divided into cells of about a pixel. Each cell has the kind, of those in it, that has the most time not drawn yet. So the length of each kind in
 *  the bar is its part of the time, and no part of the bar is blank because its segments are small. `k`: pixels for each microsecond. */
export function bar<C extends string>(segs: [t0: number, t1: number, cause: C][], k: number): [t0: number, t1: number, cause: C][] {
  const out: [number, number, C][] = [], owed = new Map<C, number>();
  const push = (a: number, b: number, c: C) => { const l = out.at(-1); if (l && l[2] === c && a - l[1] < 1e-6) l[1] = b; else out.push([a, b, c]); };
  for (let i = 0; i < segs.length;) {
    if ((segs[i][1] - segs[i][0]) * k >= 1) { push(...segs[i++]); continue; }
    let j = i + 1; while (j < segs.length && (segs[j][1] - segs[j][0]) * k < 1 && segs[j][0] - segs[j - 1][1] < 1) j++; // next to each other
    const t0 = segs[i][0], t1 = segs[j - 1][1], n = Math.max(1, Math.round((t1 - t0) * k)), w = (t1 - t0) / n;
    for (let c = 0; c < n; c++) {
      const a = t0 + c * w, b = a + w, here = new Set<C>();
      for (; i < j; i++) { const us = Math.min(segs[i][1], b) - Math.max(segs[i][0], a); if (us > 0) { here.add(segs[i][2]); owed.set(segs[i][2], (owed.get(segs[i][2]) ?? 0) + us); } if (segs[i][1] > b) break; }
      let best: C | undefined; for (const x of here) if (best === undefined || owed.get(x)! > owed.get(best)!) best = x;
      if (best !== undefined) { owed.set(best, owed.get(best)! - w); push(a, b, best); }
    }
    i = j;
  }
  return out;
}
