/** Functions of the program that got the same arguments again. A recording has no arguments, so its command runs once more, with a count on the functions that took the most time. */
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ms } from './engine/index.ts';
import { load, processesOf } from './load.ts';
import { placesOf, type Place } from './names.ts';
import { quote, type Us } from './recording.ts';

type Fn = { file: string; line: number; col: number; place: Place; /** Time in it and in what it calls, in the recording. */ us: number; /** When the first process that ran it began. Its file was loaded after that, at a time that nobody knows. */ began: Us };
/** A sample: its time, and the functions that it was in, the outermost first. */
type In = [us: number, fns: Fn[]];
export type Repeat = { name: string; file: string; line: number; calls: number; again: number; /** Calls whose arguments could not be compared. */ unread: number; us: number; /** The time of the repeats, if each call took the same time, without what the repeats of a function that calls it already have. */ repeatUs: number; /** The count ended early, so it is of the first calls only. */ stopped: boolean };
export type Repeats = { command: string; total: number; code: number | null; /** How long the recorded run took, and this one, in microseconds. */ took: [Us, Us]; functions: Repeat[]; /** Functions with much time whose calls were not compared, and why. */ not: { name: string; file: string; line: number; us: number; why: string }[] };

/** A call shorter than this, in microseconds, costs about as much as to look up its answer. V8 does not optimize a function that is counted, so one with many calls would also take very long. */
const SHORT = 100;
/** The functions of the program with at least 3% of the time, the most first. */
function heavy(dir: string): { fns: Fn[]; total: number; end: Us; samples: In[] } {
  const { end } = load(dir, false).meta; // finds the places in the source, if nobody did
  const place = placesOf(dir), by = new Map<string, Fn>(), samples: In[] = []; let total = 0;
  for (const p of processesOf(dir)) for (const s of p.samples) {
    const on = new Set<Fn>(); total += s.us; samples.push([s.us, []]);
    for (const f of p.stacks[s.stack] ?? []) {
      const x = p.frames[f]; if (x.kind !== 'own' || x.def === undefined || x.col === undefined) continue;
      const k = `${x.file}\t${x.line}\t${x.col}`, fn = by.get(k) ?? by.set(k, { file: x.file, line: x.line, col: x.col, place: place(x), us: 0, began: Infinity }).get(k)!; fn.began = Math.min(fn.began, p.start);
      if (!on.has(fn)) { on.add(fn); fn.us += s.us; samples.at(-1)![1].push(fn); }
    }
  }
  return { total, end, samples, fns: [...by.values()].filter(f => f.us >= 0.03 * total).sort((a, b) => b.us - a.us).slice(0, 40) };
}

/** Runs the command of a recording again, or `cmd`. */
export async function repeats(dir: string, cmd: string[] | undefined, quiet: boolean, say: (text: string) => void): Promise<Repeats> {
  const { fns, total, end, samples } = heavy(dir), again = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')).again as { cwd: string; args: string[] } | undefined, dash = again?.args.indexOf('--') ?? -1;
  if (!fns.length) throw new Error('no function of the program has 3% of the time in this recording. This works for programs of Node.');
  if (!cmd) {
    if (!again || dash < 0 || again.args[0] !== 'why' || again.args.slice(0, dash).some(a => /^--(drive|url|port|seconds)\b/.test(a))) throw new Error(`this runs a command that ends by itself. Give one that does the same work: perfly repeats ${quote(dir)} -- CMD...`);
    cmd = again.args.slice(dash + 1);
  }
  // A function is found again by its line, so its file must be the one that was recorded.
  const edited = [...new Set(fns.filter(f => statSync(f.file, { throwIfNoEntry: false })?.mtimeMs! * 1000 > f.began).map(f => f.file))];
  if (edited.length) throw new Error(`${edited.map(f => f.split('/').at(-1)).join(', ')} changed after the recorded program began, so its functions can be others now. Record it again first: perfly why -- ${cmd.map(quote).join(' ')}. A program that writes this code itself, each time it runs, cannot be counted: build the code in a step of its own, then record the program that uses it.`);
  const tmp = mkdtempSync(join(tmpdir(), 'perfly-repeats-')), ask = join(tmp, 'ask');
  try {
    writeFileSync(ask, JSON.stringify({ out: tmp, functions: fns.map(({ file, line, col, us }) => ({ file, line, col, most: us / SHORT })) }));
    say(`Running it again, to compare arguments: ${cmd.map(quote).join(' ')}`);
    const began = performance.now(), code = await new Promise<number | null>((ok, no) => spawn(cmd[0], cmd.slice(1), { cwd: again?.cwd, stdio: ['inherit', quiet ? 2 : 'inherit', 'inherit'], env: { ...process.env, PERFLY_REPEATS: ask, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import "${resolve(import.meta.dirname, '../record/repeats.mjs')}"`.trim() } }).once('error', no).once('exit', ok));
    const took: [Us, Us] = [end, Math.round((performance.now() - began) * 1000)], got = readdirSync(tmp).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(tmp, f), 'utf8')) as { calls: number; again: number; unread: number; stopped: boolean; short: boolean; why: string; set: boolean }[]);
    if (!got.length) throw new Error('the second run wrote no counts. Did the program end by itself?');
    const functions: Repeat[] = [], rate = new Map<Fn, number>(), of = new Map<Fn, Repeat>(), not: Repeats['not'] = [];
    fns.forEach((f, i) => {
      const l = got.map(g => g[i]), sum = (k: 'calls' | 'again' | 'unread') => l.reduce((s, x) => s + x[k], 0), calls = sum('calls'), unread = sum('unread'), why = l.find(x => x.why)?.why;
      if (l.some(x => x.short)) return; // no answer worth keeping
      if (!calls || unread === calls) { not.push({ ...f.place, us: f.us, why: why || 'the second run did not call it' }); return; }
      const x = { ...f.place, calls, again: sum('again'), unread, us: f.us, repeatUs: 0, stopped: l.some(x => x.stopped) }; functions.push(x); of.set(f, x); rate.set(f, x.again / calls);
    });
    // What a repeated function calls is repeated too. That time is of the outermost one, and one inside it has only what it repeats beyond that.
    for (const [us, l] of samples) { let had = 0; for (const f of l) { const r = rate.get(f) ?? 0; if (r > had) { of.get(f)!.repeatUs += us * (r - had); had = r; } } }
    return { command: cmd.map(quote).join(' '), total, code, took, functions: functions.filter(f => f.again && f.repeatUs >= 0.01 * total).sort((a, b) => b.repeatUs - a.repeatUs), not };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

export function repeatsText(r: Repeats, all: boolean): string {
  const at = (f: { name: string; file: string; line: number }) => `${f.name} (${f.file.split('/').at(-1)}:${f.line})`, n = (x: number) => x.toLocaleString('en-US'), out: string[] = [''];
  if (r.code) out.push(`The second run exited with ${r.code}, so these counts can be of a part of the work.`, '');
  if (r.took[1] > 1.5 * r.took[0] + 500_000) out.push(`The second run took ${ms(r.took[1])}, and the recorded one ${ms(r.took[0])}: V8 does not optimize a function while its calls are counted. A program that works to a time limit does less work then, so read the counts as a share.`, '');
  if (!r.functions.length) out.push('No function with much time got the same arguments again.');
  r.functions.slice(0, all ? undefined : 5).forEach((f, i) => out.push(`${i ? '\n' : ''}${at(f)} got the same arguments again in ${n(f.again)} of ${n(f.calls)} calls.`,
    `    Time       ${ms(f.us)} in all, ${Math.round(100 * f.us / r.total)}% of the recording. If each call takes the same time, the repeats are about ${ms(f.repeatUs)}${f.repeatUs < 0.95 * f.us * f.again / f.calls ? ', without those that a repeated caller already has' : ''}.`,
    ...f.stopped ? [`    Limit      Only its first ${n(f.calls)} calls were compared. More would take too long.`] : [], ...f.unread ? [`    Limit      ${n(f.unread)} of its calls could not be compared.`] : []));
  if (r.functions.length) out.push('', 'The same arguments do not prove the same answer: a function can also read a variable, a file or the time. Check that before you keep its answers.');
  if (r.not.length) out.push('', 'Not compared:', ...r.not.slice(0, all ? undefined : 5).map(f => `    ${at(f)}, ${ms(f.us)}: ${f.why}.`));
  return out.join('\n');
}
