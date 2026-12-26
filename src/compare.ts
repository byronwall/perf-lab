/** Two recordings of one program: what changed for each kind of request, which cause it came from, and which findings are gone or new. */
import { mid, times, type Asked } from './engine/again.ts';
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Cause, type Finding } from './engine/index.ts';

export type Change = {
  name: string;
  /** Roots that ended without a failure. */
  count: [number, number];
  p50: [number, number]; p95: [number, number];
  /** 95% range of after / before for the median. Absent with fewer than 8 roots on a side. */
  range?: [number, number];
  verdict: 'faster' | 'slower' | 'no clear difference' | 'machine not the same' | 'machine not measured' | 'too few to say' | 'only before' | 'only after';
  /** Mean time per root by cause, before and after, largest change first. They add up to the mean time of a root. */
  causes: { cause: Cause; was: number; now: number }[];
  mean: [number, number];
};
export type Comparison = {
  /** How much longer the same piece of work took on the machine in the second recording. 1 is the same, 0 is not measured. */
  pace: number;
  changes: Change[]; gone: Finding[]; fresh: Finding[]; still: [Finding, Finding][] };

/** Above this, the machine alone can explain a change. */
const DRIFT = 1.15;
const LEAST = 8, ROUNDS = 1000;
const at = (d: number[], p: number) => d.length ? d[Math.min(d.length - 1, Math.ceil(p * d.length) - 1)] : 0;

/** The range of the ratio of two medians, by drawing each side again many times. The draws are always the same. */
function range(a: number[], b: number[]): [number, number] {
  let seed = 1; const draw = (d: number[]) => { const o = d.map(() => d[Math.floor((seed = seed * 48271 % 2147483647) / 2147483647 * d.length)]); return at(o.sort((x, y) => x - y), 0.5); };
  const r = Array.from({ length: ROUNDS }, () => draw(b) / draw(a)).sort((x, y) => x - y);
  return [at(r, 0.025), at(r, 0.975)];
}

export function compare(before: Analysis, after: Analysis): Comparison {
  const speed = (a: Analysis) => { const p = a.rec.meta.pace ?? []; return p.reduce((s, x) => s + x[1], 0) / (p.length || 1); }, pace = speed(before) && speed(after) / speed(before);
  const drift = pace > DRIFT || (pace > 0 && pace < 1 / DRIFT);
  const read = (a: Analysis) => {
    const by = new Map<string, { d: number[]; sum: Partial<Record<Cause, number>> }>();
    a.rec.roots.forEach((r, i) => {
      if (r.failed || r.t1 < 0) return;
      const x = by.get(r.name) ?? by.set(r.name, { d: [], sum: {} }).get(r.name)!, t = a.ledger(i).totals;
      x.d.push(r.t1 - r.t0);
      for (const c of CAUSES) if (t[c]) x.sum[c] = (x.sum[c] ?? 0) + t[c]!;
    });
    for (const x of by.values()) x.d.sort((p, q) => p - q);
    return by;
  };
  const A = read(before), B = read(after), none = { d: [] as number[], sum: {} as Partial<Record<Cause, number>> };
  const changes = [...new Set([...A.keys(), ...B.keys()])].map((name): Change => {
    const a = A.get(name) ?? none, b = B.get(name) ?? none, per = (x: typeof a, c: Cause) => (x.sum[c] ?? 0) / (x.d.length || 1);
    const few = Math.min(a.d.length, b.d.length) < LEAST, r = few ? undefined : range(a.d, b.d);
    const causes = CAUSES.map(cause => ({ cause, was: per(a, cause), now: per(b, cause) })).filter(c => c.was || c.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
    return { name, count: [a.d.length, b.d.length], p50: [at(a.d, 0.5), at(b.d, 0.5)], p95: [at(a.d, 0.95), at(b.d, 0.95)], range: r, causes,
      mean: [causes.reduce((s, c) => s + c.was, 0), causes.reduce((s, c) => s + c.now, 0)],
      verdict: !a.d.length ? 'only after' : !b.d.length ? 'only before' : !r ? 'too few to say' : !pace ? 'machine not measured' : drift ? 'machine not the same' : r[1] < 1 ? 'faster' : r[0] > 1 ? 'slower' : 'no clear difference' };
  });
  const weigh = (c: Change) => Math.abs(c.mean[1] * c.count[1] - c.mean[0] * c.count[0]);
  const fa = before.findings().filter(f => !f.minor), fb = after.findings().filter(f => !f.minor), kb = new Map(fb.map(f => [f.key, f])), ka = new Map(fa.map(f => [f.key, f]));
  return { pace, changes: changes.sort((x, y) => weigh(y) - weigh(x)), gone: fa.filter(f => !kb.has(f.key)), fresh: fb.filter(f => !ka.has(f.key)), still: fa.flatMap(f => kb.has(f.key) ? [[f, kb.get(f.key)!] as [Finding, Finding]] : []) };
}

const up = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
/** The text names something that the program made only in this recording, and in the other it made something else in the same folder. That can be
 *  one thing that gets a new name each time, so it says nothing. */
const chance = (text: string, here: Asked, there: Asked) => {
  const beside = new Set([...there.made].filter(p => !here.made.has(p)).map(up));
  return [text, ...text.split(/[\s'"=:,;()]+/)].some(t => { for (let p = t; p; p = up(p)) if (here.made.has(p) && !there.made.has(p) && beside.has(up(p))) return true; return false; });
};

/** Repeats that a change made fewer or more. The calls are counted in both recordings, also where they are no repeat, so what differs only in
 *  the caller, or in what else ran at that time, is no change. Half or double is. A kind of request that one recording does not have says nothing. */
export function repeats(before: Analysis, after: Analysis): { less: string[]; more: string[] } {
  const A = before.again(), B = after.again(), has = [before, after].map(a => new Set(a.rec.roots.map(r => r.name))), out = { less: [] as [number, string][], more: [] as [number, string][] };
  for (const k of new Set([...A.findings, ...B.findings].filter(f => !f.minor && has.every(h => h.has(f.name))).flatMap(f => f.labels))) {
    const a = A.counts.get(k), b = B.counts.get(k), was = a?.n ?? 0, now = b?.n ?? 0;
    if (!a && chance(b!.text, B, A) || !b && chance(a!.text, A, B)) continue;
    if (now * 2 <= was || was * 2 <= now) out[now < was ? 'less' : 'more'].push([Math.abs(now - was), `${mid(k)}: ${was ? times(was) : 'not at all'} in one request before, ${now ? times(now) : 'not at all'} now.`]);
  }
  const text = (l: [number, string][]) => l.sort((x, y) => y[0] - x[0]).map(x => x[1]);
  return { less: text(out.less), more: text(out.more) };
}

export function compareText(before: Analysis, after: Analysis): string {
  const c = compare(before, after), out: string[] = [`${before.rec.meta.title}  →  ${after.rec.meta.title}`, ''];
  if (c.changes.some(x => x.verdict === 'machine not the same')) out.push(`The same piece of work took ${c.pace.toFixed(2)} times as long on this machine in the second recording. So the times below do not tell what your change did. Record both again, one right after the other, when the machine is quiet.`, '');
  else if (!c.pace) out.push('The pace of the machine was not measured, so a busy machine can explain any change here. Record both again.', '');
  for (const x of c.changes.slice(0, 12)) {
    out.push(`${x.name}: ${x.verdict}${x.range ? ` (median ${x.range.map(r => r.toFixed(2)).join('–')} times the time before)` : ''}`);
    out.push(`    count ${x.count[0]} → ${x.count[1]}    p50 ${ms(x.p50[0])} → ${ms(x.p50[1])}    p95 ${ms(x.p95[0])} → ${ms(x.p95[1])}`);
    const moved = x.causes.filter(k => Math.abs(k.now - k.was) >= Math.max(...x.mean) * 0.03).slice(0, 4);
    if (moved.length && x.count[0] && x.count[1]) out.push(`    mean ${ms(x.mean[0])} → ${ms(x.mean[1])}: ${moved.map(k => `${CAUSE_TEXT[k.cause]} ${k.now > k.was ? '+' : '−'}${ms(Math.abs(k.now - k.was))}`).join(', ')}`);
  }
  if (c.changes.length > 12) out.push(`${c.changes.length - 12} more kinds`);
  const list = (title: string, fs: string[]) => { if (fs.length) out.push('', title, ...fs.slice(0, 8).map(s => `  ${s}`), ...(fs.length > 8 ? [`  ${fs.length - 8} more`] : [])); };
  list('Gone', c.gone.map(f => f.title)); list('New', c.fresh.map(f => f.title)); list('Still there', c.still.map(([, f]) => f.title));
  // Repeats are counts, so they say something also when the machine was busy.
  const { less, more } = repeats(before, after); list('Asked again less often', less); list('Asked again more often', more);
  return out.join('\n');
}
