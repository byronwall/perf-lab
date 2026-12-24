/** node proof/run.ts [--only NAME] [--held] [--keep]
 *  Records each program before and after its real edit, 3 times each, one at a time, and checks what the engine predicts from "before". */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { analyze, type Analysis } from '../src/engine/index.ts';
import { load } from '../src/load.ts';
import { empty, pace, recorderEnv } from '../src/run.ts';
import { judge, table, type Row } from './judge.ts';
import { scenarios, type Scenario } from './scenarios.ts';

const { values: o } = parseArgs({ options: { only: { type: 'string' }, held: { type: 'boolean' }, keep: { type: 'boolean' } } });
const here = import.meta.dirname, N = 3;

async function record(s: Scenario, side: 'before' | 'after', n: number): Promise<Analysis> {
  const out = join(here, 'out', s.name, `${side}-${n}`), said = join(out, 'stdout.txt');
  if (!o.keep || !existsSync(said)) {
    empty(out);
    const cmd = [s.file.endsWith('.py') ? process.env.PERF_LAB_PYTHON ?? 'python3' : process.execPath, join(here, 'programs', s.file), ...s[side].map(String)];
    const paced = pace(out, { title: s.name, command: cmd.join(' ') });
    let text = '';
    const p = spawn(cmd[0], cmd.slice(1), { env: recorderEnv(out), stdio: ['ignore', 'pipe', 'inherit'], timeout: 20_000 });
    p.stdout.on('data', d => text += d);
    const code = await new Promise((ok, no) => { p.once('error', no); p.once('close', (c, signal) => ok(c ?? signal)); });
    paced();
    if (code !== 0) throw new Error(`${side} ended with ${code}`);
    writeFileSync(said, text);
  }
  const a = analyze(load(out));
  // The program timed its jobs too. If the recording tells another time, no prediction from it can be judged.
  const own = [...readFileSync(said, 'utf8').matchAll(/^own (\S+) (\S+)$/gm)];
  if (!own.length) throw new Error(`${side} printed no time`);
  for (const name of new Set(own.map(m => m[1]))) {
    const mine = own.filter(m => m[1] === name).map(m => +m[2]).sort((x, y) => x - y), seen = a.rec.roots.filter(r => r.name === name).map(r => (r.t1 - r.t0) / 1000).sort((x, y) => x - y);
    if (seen.length !== mine.length || mine.some((ms, i) => Math.abs(ms - seen[i]) > 2)) throw new Error(`${side}-${n}: ${name} took ${mine} ms by its own clock, but ${seen} ms in the recording`);
  }
  return a;
}

const list = scenarios.filter(s => o.only ? s.name === o.only : !!s.held === !!o.held);
if (!list.length) throw new Error(`no scenario ${o.only}`);
const t = Date.now(), rows: Row[] = [];
for (const s of list) {
  const before: Analysis[] = [], after: Analysis[] = [];
  process.stderr.write(`${s.name}\n`);
  try {
    for (let n = 1; n <= N; n++) { before.push(await record(s, 'before', n)); after.push(await record(s, 'after', n)); }
    for (const [part, pick] of Object.entries(s.picks)) rows.push(judge(part ? `${s.name}: ${part}` : s.name, pick, before, after));
  } catch (e) { rows.push({ name: s.name, before: NaN, after: NaN, min: NaN, max: NaN, low: NaN, now: NaN, verdict: 'broken', pass: false, invalid: true, notes: [(e as Error).message] }); }
}
const text = table(rows);
console.log(text);
console.error(`${((Date.now() - t) / 1000).toFixed(0)} s`);
writeFileSync(join(here, 'last.txt'), text + '\n');
process.exitCode = rows.some(r => !r.pass) ? 1 : 0;
