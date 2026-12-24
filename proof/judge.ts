/** Compares what the engine predicted from the recordings before an edit with what the recordings after it measured. Reads no file. */
import type { Analysis, Verdict } from '../src/engine/index.ts';
import type { Pick } from './scenarios.ts';

export type Row = { name: string; before: number; after: number; min: number; max: number; low: number; now: number; verdict: string; pass: boolean; invalid: boolean; notes: string[] };

const mean = (l: number[]) => l.reduce((s, x) => s + x, 0) / l.length;
const f = (ms: number) => ms.toFixed(1);

/** The mean time in ms of all the roots of these names. */
function elapsed(a: Analysis, names: Set<string>) {
  const l = a.rec.roots.filter(r => names.has(r.name));
  if (!l.length || l.some(r => r.t1 < 0)) throw new Error(`a root of ${[...names]} is missing or did not end`);
  return mean(l.map(r => (r.t1 - r.t0) / 1000));
}

export function judge(name: string, pick: (a: Analysis) => Pick, befores: Analysis[], afters: Analysis[]): Row {
  const names = new Set<string>(), notes: string[] = [];
  const said = befores.map(a => {
    const p = pick(a), roots = [p.root].flat(), replay = a.replay(p.changes), l = roots.map(r => replay.of(r));
    for (const r of roots) names.add(a.rec.roots[r].name);
    // Several roots: the weakest verdict counts. A replay has no range.
    const verdict: Verdict = l.some(o => o.verdict === 'invalid') ? 'invalid' : l.some(o => o.verdict === 'bound') ? 'bound' : 'replay';
    return { verdict, now: mean(l.map(o => o.now)) / 1000, low: mean(l.map(o => o.verdict === 'bound' ? o.low : o.now)) / 1000, why: [...new Set(l.filter(o => o.verdict === verdict).map(o => o.why))].join(' | ') };
  });
  const before = mean(befores.map(a => elapsed(a, names))), each = afters.map(a => elapsed(a, names)), after = mean(each), tol = Math.max(0.1 * after, 3);
  // Recordings with the same verdict are judged together. All groups must pass.
  let pass = true;
  const kinds = [...new Set(said.map(s => s.verdict))];
  for (const v of kinds) {
    const l = said.filter(s => s.verdict === v), now = mean(l.map(s => s.now)), low = mean(l.map(s => s.low)), why = [...new Set(l.map(s => s.why))].filter(Boolean).join(' | ');
    const ok = v === 'replay' ? Math.abs(now - after) <= tol : v === 'bound' ? after >= low - tol && after <= now + tol : l.every(s => s.why);
    pass &&= ok;
    if (kinds.length > 1) notes.push(`${l.length} of ${said.length} say ${v}${v === 'invalid' ? '' : ` ${f(low)}-${f(now)}`}: ${ok ? 'ok' : 'wrong'}`);
    if (v === 'bound') notes.push(`bound is ${f(now - low)} ms wide`);
    if (v !== 'replay') notes.push(`why: ${why || '(empty)'}`);
  }
  const num = said.filter(s => s.verdict !== 'invalid');
  return { name, before, after, min: Math.min(...each), max: Math.max(...each), now: num.length ? mean(num.map(s => s.now)) : NaN, low: num.length ? mean(num.map(s => s.low)) : NaN, verdict: kinds.join('/'), pass, invalid: !num.length, notes };
}

export function table(rows: Row[]): string {
  const cells = [['scenario', 'before', 'after (min-max)', 'predicted (low-now)', 'verdict', 'result'], ...rows.map(r => [r.name, f(r.before), `${f(r.after)} (${f(r.min)}-${f(r.max)})`,
    r.invalid ? '-' : r.now - r.low < 0.05 ? f(r.now) : `${f(r.low)}-${f(r.now)}`, r.verdict, !r.pass ? 'FAIL' : r.invalid ? 'PASS (invalid)' : 'PASS'])];
  const wide = cells[0].map((_, i) => Math.max(...cells.map(c => c[i].length)));
  const lines = cells.map(c => c.map((x, i) => i && i < 4 ? x.padStart(wide[i]) : x.padEnd(wide[i])).join('  ').trimEnd());
  const out = [lines[0], ...rows.flatMap((r, i) => [lines[i + 1], ...r.notes.map(n => `    ${n}`)])];
  const failed = rows.filter(r => !r.pass).length, invalid = rows.filter(r => r.pass && r.invalid).length;
  return [...out, `${rows.length} rows: ${rows.length - failed - invalid} pass, ${invalid} invalid with a reason, ${failed} fail. Times in ms.`].join('\n');
}
