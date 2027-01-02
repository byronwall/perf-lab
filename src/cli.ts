#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { load, packFiles } from './load.ts';
import { cpuTable } from './engine/cpu.ts';
import { spanGroups } from './spans.ts';
import { size } from './memory.ts';
import { quote } from './recording.ts';
import { shown, step } from './drive.ts';
import { visit } from './browser.ts';
import { empty, heapsLeft, heapsRead, pace, record } from './run.ts';
import { analyze } from './engine/index.ts';
import { hasPage, writePage } from './page.ts';
import { attach } from './attach.ts';
import { compare, compareText } from './compare.ts';
import { coresTold } from './children.ts';
import { briefly } from './disk.ts';
import { cpuText, heapText, overview, root, slow } from './text.ts';
import { draw } from './picture.ts';
import { repeats, repeatsText } from './repeats.ts';

const HELP = `perfly: says what every request, click or command waited for, and what a fix would save.

  perfly why [--out DIR] -- CMD...      Runs a Node or Python program with the recorder loaded, then explains it. Change nothing.
      A command ends by itself. For a server, press Ctrl-C when you have used it, or:
      --drive 'CMD' --port N              Waits for the port, runs CMD against the server, and stops the server.
      --seconds N                         Stops it after N seconds.
      --url URL [--click CSS]... [--show] Records a page in Chrome and its workers, with or without a server command. Each click becomes a
                                          request of its own, linked to the server's. --ready CSS waits first. --show lets you use the page.
      --do 'STEP'                         More than clicks, in the order that you give them: 'type CSS => TEXT', 'press Enter',
                                          'upload CSS => FILE', 'wait CSS', 'click CSS', 'answer yes'. 'text=Save' in place of CSS finds an element by its words.
                                          After each step perfly waits until the page and its workers are quiet. A question of the page in
                                          a dialog gets a no, until a step 'answer yes'.
      --heap                              Says which variables keep the memory of a Node program when it ends, from a heap snapshot. The program
                                          waits for it. A program that you or perfly stops, such as a server, has it without this. Python needs
                                          no option: it says what its module variables hold.
      --no-heap                           Takes no heap snapshot, and does not read the variables of Python.
      --light                             Costs less: no source line for each await, and no heap snapshot or variables of Python without --heap.
      --page                              Also writes the recording as a page, DIR/page.html. --open shows it too.
      --native                            Also records a native program (C, C++, Rust, Swift, Go): its stacks, and what each thread waits for.
                                          A program that Apple signs refuses it, and runs as normal.
  perfly attach PID|:PORT [--seconds 10] [--drive 'CMD']
                                          Records a Node server that already runs. It does not restart, and goes on afterwards.
  perfly explain DIR [--all] [--json]   Prints the findings of a recording again.
  perfly page DIR [--open]              Writes the recording as one HTML file, DIR/page.html. Add --open to see it.
      --before DIR                        Puts an earlier recording in the same page, with a view of what changed.
  perfly cpu DIR [--json]               Lists all sampled functions by inclusive CPU time, with self time, WebAssembly time and top caller.
  perfly repeats DIR [--json]           Runs the command of a Node recording once more, and lists the functions with much time that got the same
                                          arguments again. For another command that does the same work: perfly repeats DIR -- CMD...
  perfly spans DIR [ATTR...] [--json]    Counts recorded spans and sums their durations by name and optional attributes.
  perfly root DIR N                     Prints where the time of request N went, step by step.
  perfly slow DIR NAME [--json]         Says why the slow ones of a kind are slow, such as 'GET /shop': the slowest 5% against the middle.
  perfly compare BEFORE AFTER           Prints what was measured in both: calls, times and load of each kind of request, and what else was not the same.
                                          A count is exact. One recording of each cannot tell if a time changed by more than a repeat of the same code does.
  perfly compare BEFORE... -- AFTER...  The same with more recordings of each side: 3 or more of each, made in turn, tell a time that one of each cannot.
      --json                              Prints the same as JSON.
  perfly pack DIR...                    Compresses recordings that an older perfly made, about 12 times. The command why does it itself.
  perfly picture DIR [F1]               Draws one finding as PNG and SVG, light and dark, to show to others. It needs Chrome.
      --before DIR                        Draws before and after instead.
`;
const [verb, ...rest] = process.argv.slice(2), dash = rest.indexOf('--');
const s = { type: 'string' } as const, b = { type: 'boolean' } as const;
if (!verb || /^(-h|--help|help)$/.test(verb) || rest.slice(0, dash < 0 ? undefined : dash).some(a => a === '--help' || a === '-h')) { process.stdout.write(HELP); process.exit(); }
let args; try { args = parseArgs({ args: dash < 0 ? rest : rest.slice(0, dash), allowPositionals: true, tokens: true, options: { out: s, title: s, drive: s, port: s, seconds: s, light: b, heap: b, 'no-heap': b, page: b, native: b, url: s, click: { type: 'string', multiple: true }, do: { type: 'string', multiple: true }, ready: s, size: s, slow: s, show: b, all: b, json: b, open: b, before: s } }); } catch (e) { console.error(`perfly: ${(e as Error).message}`); process.exit(2); }
const { values: o, positionals: pos } = args;
process.stdout.on('error', () => {}); // `| head` closes the pipe; the page must still be written
const say = (text: string) => process.stdout.write(text + '\n');

/** What to run to record this again: what was typed, without `--out`, `--page`, `--open` and the values of `--drive` and `--url`. Those two can hold a secret, so only their names are saved. */
const again = () => {
  const mine = dash < 0 ? rest : rest.slice(0, dash), kept: (string | undefined)[] = [...mine];
  for (const t of args.tokens) {
    if (t.kind === 'option' && t.name === 'do') { kept[t.index + (t.inlineValue ? 0 : 1)] = `${t.inlineValue ? '--do=' : ''}${shown(t.value!)}`; continue; }
    if (t.kind !== 'option' || !['out', 'page', 'open', 'drive', 'url'].includes(t.name)) continue;
    kept[t.index] = t.name === 'drive' || t.name === 'url' ? `--${t.name}` : undefined;
    if (t.value !== undefined && !t.inlineValue) kept[t.index + 1] = undefined; // the value is the next word
  }
  return { cwd: process.cwd(), args: [verb, ...kept.filter(a => a !== undefined), ...rest.slice(mine.length)] };
};

const folder = () => `tmp/perf/${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;

function explain(dir: string, late = false) {
  const a = analyze(load(dir, !late));
  if (o.json) say(JSON.stringify({ meta: a.rec.meta, groups: a.groups().map(g => ({ ...g, roots: g.roots.length })), whole: a.whole(), cpu: a.hot(), findings: [...a.findings(), ...a.again().findings], kept: a.rec.kept, cores: coresTold(a), disk: briefly(a.rec) }, null, 1));
  else say(overview(a, o.all ? Infinity : 6, late));
  return a;
}
/** How to call this perfly again: from a clone, or the package. */
const FILE = process.argv[1], near = relative('', FILE), ME = FILE.endsWith('/src/cli.ts') ? `node ${quote(near.length < FILE.length ? near : FILE)}` : 'npx perfly';
/** After a recording: the text as soon as it is known, then what a heap snapshot says, then the page when it was asked for. A page that cannot be written does not hide the text. */
async function report(out: string) {
  try { await answer(out); } finally { try { packFiles(out); } catch {} } // last: nobody waits for it
}
async function answer(out: string) {
  const late = !o.json && heapsLeft(out); if (!late) await heapsRead(out);
  say(''); let a; try { a = explain(out, late); } finally { if (late) await heapsRead(out); }
  if (late) { // a server behind a wrapper can write its recording after the wrapper has ended
    const had = a.rec.threads.length; a = analyze(load(out));
    say(a.rec.threads.length > had ? `\nA process wrote its recording after this answer. With it:\n\n${overview(a, o.all ? Infinity : 6)}` : heapText(a.rec));
  }
  say(`\nRecording: ${out}`);
  if (verb === 'why' && !o.drive && !o.url && !o.seconds && a.findings()[0]?.kind === 'own-code' && a.rec.threads.some(t => t.runtime === 'node')) say(`Repeats:   not counted. To run the command again and see which functions get the same arguments again: ${ME} repeats ${quote(out)}`);
  if (hasPage(out)) rmSync(join(out, 'page.html')); // of the recording before this one
  if (!o.page && !o.open) return say(`Page:      not written. To make and open it: ${ME} page ${quote(out)} --open`);
  try { const file = writePage(out, a); say(`Page:      ${file}`); if (o.open) openFile(file); } catch (e) { say(`No page: ${(e as Error).message}`); }
}
const openFile = (file: string) => spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], { stdio: 'ignore', detached: true }).unref();

/** Ends this process the way the program ended. */
function endAs(code: number | NodeJS.Signals) {
  if (typeof code === 'number') { process.exitCode = code; return; }
  process.exitCode = 128 + constants.signals[code]; // if the signal does not end us
  const none = () => {}; try { process.on(code, none); process.off(code, none); } catch {} // Node ignores SIGPIPE; this gives a signal its default effect again
  process.kill(process.pid, code);
}

try {
  if (o.heap && o['no-heap']) throw new Error('give --heap or --no-heap, not both');
  const heap = o.heap ? true : o['no-heap'] ? false : undefined;
  if (verb === 'why') {
    const cmd = dash < 0 ? [] : rest.slice(dash + 1);
    if (!cmd.length && !o.url) throw new Error('give the command after --, such as: perfly why -- node server.js');
    const out = o.out ?? folder();
    const steps = args.tokens.flatMap(t => t.kind !== 'option' ? [] : t.name === 'click' ? [step(`click ${t.value}`)] : t.name === 'do' ? [step(t.value!)] : []); // in the order that was typed
    const page = o.url ? () => visit({ out, url: o.url!, steps, ready: o.ready, size: o.size, slow: o.slow ? +o.slow : undefined, show: o.show }) : undefined;
    if (!cmd.length) { empty(out); const paced = pace(out, { title: o.title ?? o.url!, command: `page ${o.url}`, again: again() }); try { await page!(); } finally { paced(); } await report(out); process.exit(); }
    const code = await record(cmd, { out, title: o.title, light: o.light, heap, native: o.native, drive: page ?? o.drive, port: o.port ? +o.port : o.url ? +new URL(o.url).port : undefined, seconds: o.seconds ? +o.seconds : undefined, again: again() });
    if (code) say(`The program exited with ${code}.`);
    // The caller sees the same end as without the recorder. A second Ctrl-C does not take the answer away.
    const stay = () => {}; process.on('SIGINT', stay);
    try { await report(out); } catch (e) { console.error(`perfly: ${(e as Error).message}`); }
    process.off('SIGINT', stay);
    endAs(code);
  } else if (verb === 'attach' && pos[0]) {
    const out = o.out ?? folder();
    await attach(pos[0], { out, title: o.title, light: o.light, heap, drive: o.drive, seconds: o.seconds ? +o.seconds : undefined, again: again() });
    await report(out);
  } else if (verb === 'explain' && pos[0]) explain(pos[0]);
  else if (verb === 'page' && pos[0]) { const file = writePage(pos[0], undefined, o.before); say(file); if (o.open) openFile(file); }
  else if (verb === 'cpu' && pos[0]) {
    const table = cpuTable(load(pos[0]));
    say(o.json ? JSON.stringify(table, null, 1) : cpuText(table));
  }
  else if (verb === 'repeats' && pos[0]) { const r = await repeats(pos[0], dash < 0 ? undefined : rest.slice(dash + 1), !!o.json, t => console.error(t)); say(o.json ? JSON.stringify(r, null, 1) : repeatsText(r, !!o.all)); }
  else if (verb === 'spans' && pos[0]) {
    const groups = spanGroups(load(pos[0]).spans, pos.slice(1));
    if (o.json) say(JSON.stringify(groups, null, 1));
    else {
      say('Completed  Incomplete   Sum (µs)   Span and attributes (overlapping times add up)');
      for (const g of groups) say([String(g.count).padStart(9), String(g.incomplete).padStart(10), String(g.us).padStart(10),
        JSON.stringify(g.name), ...Object.entries(g.attrs).map(([k, v]) => k + '=' + JSON.stringify(v))].join('  '));
    }
  }
  else if (verb === 'root' && pos[1]) say(root(analyze(load(pos[0])), +pos[1]));
  else if (verb === 'slow' && pos[1]) { const a = analyze(load(pos[0])), name = pos.slice(1).join(' '), text = slow(a, name); say(o.json ? JSON.stringify({ ...a.cohort(name), left: a.left(name) }, null, 1) : text); }
  else if (verb === 'compare' && (dash < 0 ? pos.length === 2 : pos.length && rest.length > dash + 1)) {
    const all = (l: string[]) => l.map(d => analyze(load(d))), many = dash >= 0, A = all(many ? pos : [pos[0]]), B = all(many ? rest.slice(dash + 1) : [pos[1]]);
    // A copy, or another path to the same folder, has the same start and the same length to the microsecond.
    const runs = [...A, ...B].map(a => `${a.rec.meta.date} ${a.rec.meta.end}`), twice = many ? runs.findIndex((r, i) => runs.indexOf(r) !== i) : -1;
    if (twice >= 0) throw new Error(`${[...pos, ...rest.slice(dash + 1)][twice]} is there twice. The same recording again says nothing new: record again.`);
    const c = compare(A, B); say(o.json ? JSON.stringify(c, null, 1) : compareText(c)); }
  else if (verb === 'picture' && pos[0]) { const p = draw(pos[0], { finding: pos[1], before: o.before }); say([p.says, '', ...p.files.map(f => `Picture: ${f}`), `Page:    ${p.link}`].join('\n')); }
  else if (verb === 'pack' && pos[0]) {
    const sum = { files: 0, left: 0, was: 0, is: 0 };
    for (const dir of pos) try { const p = packFiles(dir); for (const k of ['files', 'left', 'was', 'is'] as const) sum[k] += p[k]; } catch (e) { console.error(`perfly: ${(e as Error).message}`); process.exitCode = 1; }
    say(`Compressed ${sum.files} file${sum.files === 1 ? '' : 's'}: ${size(sum.was)} is now ${size(sum.is)}.${sum.left ? ` ${sum.left} could not be compressed and stayed as they were.` : ''}`);
  } else { say(HELP); process.exitCode = 2; }
} catch (e) { console.error(`perfly: ${(e as Error).message}`); process.exitCode ||= 1; }
