/** What the CPU time of processes of the same kind was for: to start, to import, and their own work. And what each of them did again. */
import type { Id, Us } from './recording.ts';
import { frameText } from './engine/graph.ts';
import { cpuStack, packOf } from './engine/hot.ts';
import { ms, type Analysis } from './engine/index.ts';
import { coresUse, type Crew } from './cores.ts';

export type Steps = { n: number; /** All of it, of all of them. The next four add up to it. */ cpu: Us; /** The start of the process: of Python, or the fork. */ start: Us; /** The start of perfly's recorder. */ recorder: Us; imports: Us; rest: Us;
  /** What was imported, by the first module of each import: a package, or a file of the program. */ libs: { name: string; us: Us }[];
  /** Functions of the program that took about the same CPU time in each of them. */ same: { frame: Id; us: Us }[];
  /** Commands that each of them ran, with the same words. */ commands: { what: string; /** In all of them. */ times: number; us: Us }[] };
const IMPORT = /^<frozen importlib\._bootstrap/;
/** A call of the program's own code, by the calls that led to it. */
type Path = { frame: Id; us: Float64Array; kids: Map<string, Path> };
/** A part of the CPU time of one process that is worth a line. */
const PART = 0.03;

/** Only for Python: Node compiles and runs the main program in its loader of modules, so no sample tells an import from work. */
export function steps(a: Analysis, c: Crew): Steps | undefined {
  const { rec } = a, n = c.pids.length, child = new Map(c.pids.map((p, i) => [p, i])), of = rec.threads.map(t => child.get(t.pid!) ?? -1);
  if (!rec.threads.every((t, i) => of[i] < 0 || t.runtime === 'python') || c.cores.some(x => x.before === undefined)) return;
  const sampled = new Float64Array(n), imports = new Float64Array(n), libs = new Map<string, Us>(), top: Path = { frame: -1, us: new Float64Array(n), kids: new Map() };
  const cpu = c.cores.map(x => x.cpu.at(-1)!), first = c.cores.map(x => x.cpu[0]), all = new Float64Array(n); for (const s of rec.samples) if (of[s.thread] >= 0 && cpuStack(rec, s.stack)) all[of[s.thread]] += s.us;
  for (const s of rec.samples) {
    const i = of[s.thread], stack = i < 0 ? undefined : cpuStack(rec, s.stack); if (!stack?.length || !all[i]) continue;
    // The samples say what ran, and the system says how much. What no sample saw has the same parts.
    const us = s.us / all[i] * (cpu[i] - first[i]), at = stack.findIndex(f => IMPORT.test(rec.frames[f].file)); sampled[i] += us;
    if (at >= 0) {
      imports[i] += us; const m = stack.slice(at).map(f => rec.frames[f]).find(f => f.name === '<module>'), pack = m && packOf(m), name = !m ? 'looking for modules' : pack === 'runtime' || pack === 'library' ? "Python's own" : pack || m.file.split('/').slice(-2).join('/');
      libs.set(name, (libs.get(name) ?? 0) + us); continue;
    }
    let here = top; for (const f of stack) {
      const x = rec.frames[f]; if (x.kind !== 'own' || x.name === '<module>') continue; const k = `${x.name}\n${x.file}`;
      here = here.kids.get(k) ?? here.kids.set(k, { frame: f, us: new Float64Array(n), kids: new Map() }).get(k)!; here.us[i] += us;
    }
  }
  const sum = (v: ArrayLike<number>) => Array.from(v).reduce((s, x) => s + x, 0), total = sum(cpu), start = sum(c.cores.map(x => x.before!)), rest = Math.max(0, total - sum(first) - sum(imports));
  // From the top down, the first call that took about the same in each. One that is nearly all of the work says little, so then what it calls.
  const same: Steps['same'] = [], big = (x: Path) => sum(x.us) >= PART * total, look = (x: Path): void => { for (const y of x.kids.values()) if (big(y)) { const us = sum(y.us); if (Math.min(...y.us) >= 0.7 * us / n && (us < 0.9 * rest || ![...y.kids.values()].some(big))) same.push({ frame: y.frame, us }); else look(y); } }; look(top);
  const runs = new Map<string, { in: Set<Id>; times: number; us: Us }>(), mine = new Set(c.roots), up = (r: Id): Id => { for (let i = r, left = 50; i >= 0 && left--; i = rec.roots[i].parent) if (mine.has(i)) return i; return -1; };
  for (const x of rec.nodes) { if (x.io?.kind !== 'child' || !x.io.detail) continue; const r = up(x.root); if (r < 0) continue; const e = runs.get(x.io.detail) ?? runs.set(x.io.detail, { in: new Set(), times: 0, us: 0 }).get(x.io.detail)!; e.in.add(r); e.times++; e.us += Math.max(0, (x.io.done ?? x.init) - x.init); }
  return { n, cpu: total, start, recorder: sum(first) - start, imports: sum(imports), rest, libs: [...libs].map(([name, us]) => ({ name, us })).sort((x, y) => y.us - x.us), same: same.sort((x, y) => y.us - x.us).slice(0, 3),
    commands: [...runs].filter(([, x]) => x.in.size === n).map(([what, x]) => ({ what, times: x.times, us: x.us })).sort((x, y) => y.us - x.us).slice(0, 3) };
}
/** What one process for all of them would not do again. */
export const once = (s: Steps) => (s.start + s.imports) * (s.n - 1) / s.n;

const pct = (x: number) => `${Math.round(x * 100)}%`, brief = (s: string) => s.length > 60 ? `${s.slice(0, 59)}…` : s;
export function stepParts(s: Steps): { kind: 'start' | 'recorder' | 'imports' | 'own'; what: string; us: Us }[] {
  const libs = s.libs.filter(l => l.us >= PART * s.cpu).slice(0, 4).map(l => `${l.name} ${pct(l.us / s.cpu)}`);
  return [{ kind: 'start' as const, what: 'start of the process', us: s.start }, { kind: 'recorder' as const, what: "perfly's start", us: s.recorder }, { kind: 'imports' as const, what: `imports${libs.length ? ` (${libs.join(', ')})` : ''}`, us: s.imports }, { kind: 'own' as const, what: 'own work', us: s.rest }].filter(x => x.us >= 0.005 * s.cpu);
}
export const stepsText = (s: Steps) => `CPU ${ms(s.cpu)}, ${ms(s.cpu / s.n)} each: ${stepParts(s).map(x => x.kind === 'imports' ? x.what.replace(/^imports/, `imports ${pct(x.us / s.cpu)}`) : `${x.what} ${pct(x.us / s.cpu)}`).join(', ')}`;
export const onceText = (s: Steps) => once(s) >= 0.1 * s.cpu && once(s) >= 50_000 ? `Each starts Python and imports again. One process that imports first and then forks for each job would save up to ${ms(once(s))} of CPU` : '';
export const sameText = (a: Analysis, s: Steps) => [s.same.length ? `About the same in each, so perhaps the same work: ${s.same.map(x => `${frameText(a.rec, x.frame)} ${ms(x.us / s.n)}`).join(', ')}` : '', ...s.commands.length ? [`Each runs the same command: ${s.commands.map(c => `${brief(c.what)} ${+(c.times / s.n).toFixed(1)} times, ${ms(c.us / s.n)}`).join('; ')}`] : []].filter(Boolean).join('. ');
/** For a program that reads it: with the steps, and without the rows of each process. */
export function coresTold(a: Analysis) { const u = coresUse(a); return u && { ...u, crews: u.crews.map(({ cores: _, roots, ...c }) => ({ ...c, n: roots.length, steps: steps(a, { ...c, roots, cores: _ }) })) }; }
