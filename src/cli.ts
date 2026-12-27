#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { parseArgs } from 'node:util';
import { load } from './load.ts';
import { visit } from './browser.ts';
import { empty, pace, record } from './run.ts';
import { analyze } from './engine/index.ts';
import { writePage } from './page.ts';
import { attach } from './attach.ts';
import { compare, compareText } from './compare.ts';
import { overview, root, slow } from './text.ts';
import { draw } from './picture.ts';

const HELP = `perfly: says what every request, click or command waited for, and what a fix would save.

  perfly why [--out DIR] -- CMD...      Runs a Node or Python program with the recorder loaded, then explains it. Change nothing.
      A command ends by itself. For a server, press Ctrl-C when you have used it, or:
      --drive 'CMD' --port N              Waits for the port, runs CMD against the server, and stops the server.
      --seconds N                         Stops it after N seconds.
      --url URL [--click CSS]... [--show] Records a page in Chrome, with or without a server command. Each click becomes a request
                                          of its own, linked to the server's. --ready CSS waits first. --show lets you use the page.
      --light                             Costs less: no source line for each await, and no list of what is on the heap.
      --no-heap                           Does not look at what is on the heap of a Node program when it ends.
      --native                            Also records a native program (C, C++, Rust, Swift, Go): its stacks, and what each thread waits for.
                                          A program that Apple signs refuses it, and runs as normal.
  perfly attach PID|:PORT [--seconds 10] [--drive 'CMD']
                                          Records a Node server that already runs. It does not restart, and goes on afterwards.
  perfly explain DIR [--all] [--json]   Prints the findings of a recording again.
  perfly page DIR [--open]              Writes the recording as one HTML file, DIR/page.html. The command why does this too; add --open to see it.
      --before DIR                        Puts an earlier recording in the same page, with a view of what changed.
  perfly root DIR N                     Prints where the time of request N went, step by step.
  perfly slow DIR NAME [--json]         Says why the slow ones of a kind are slow, such as 'GET /shop': the slowest 5% against the middle.
  perfly compare BEFORE AFTER           Prints what was measured in both: times, calls and load of each kind of request, and what else was not the same.
      --json                              Prints the same as JSON.
  perfly picture DIR [F1]               Draws one finding as PNG and SVG, light and dark, to show to others. It needs Chrome.
      --before DIR                        Draws before and after instead.
`;
const [verb, ...rest] = process.argv.slice(2), dash = rest.indexOf('--');
const s = { type: 'string' } as const, b = { type: 'boolean' } as const;
if (!verb || /^(-h|--help|help)$/.test(verb) || rest.slice(0, dash < 0 ? undefined : dash).some(a => a === '--help' || a === '-h')) { process.stdout.write(HELP); process.exit(); }
let args; try { args = parseArgs({ args: dash < 0 ? rest : rest.slice(0, dash), allowPositionals: true, tokens: true, options: { out: s, title: s, drive: s, port: s, seconds: s, light: b, 'no-heap': b, native: b, url: s, click: { type: 'string', multiple: true }, ready: s, size: s, slow: s, show: b, all: b, json: b, open: b, before: s } }); } catch (e) { console.error(`perfly: ${(e as Error).message}`); process.exit(2); }
const { values: o, positionals: pos } = args;
process.stdout.on('error', () => {}); // `| head` closes the pipe; the page must still be written
const say = (text: string) => process.stdout.write(text + '\n');

/** What to run to record this again: what was typed, without `--out`, `--open` and the values of `--drive` and `--url`. Those two can hold a secret, so only their names are saved. */
const again = () => {
  const mine = dash < 0 ? rest : rest.slice(0, dash), kept: (string | undefined)[] = [...mine];
  for (const t of args.tokens) {
    if (t.kind !== 'option' || !['out', 'open', 'drive', 'url'].includes(t.name)) continue;
    kept[t.index] = t.name === 'drive' || t.name === 'url' ? `--${t.name}` : undefined;
    if (t.value !== undefined && !t.inlineValue) kept[t.index + 1] = undefined; // the value is the next word
  }
  return { cwd: process.cwd(), args: [verb, ...kept.filter(a => a !== undefined), ...rest.slice(mine.length)] };
};

const folder = () => `tmp/perf/${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;

function explain(dir: string) {
  const a = analyze(load(dir));
  if (o.json) say(JSON.stringify({ meta: a.rec.meta, groups: a.groups().map(g => ({ ...g, roots: g.roots.length })), whole: a.whole(), cpu: a.hot(), findings: [...a.findings(), ...a.again().findings], kept: a.rec.kept }, null, 1));
  else say(overview(a, o.all ? Infinity : 6));
  return a;
}
/** After a recording: the text, then the page. A page that cannot be written does not hide the text. */
function report(out: string) {
  say(''); const a = explain(out); say(`\nRecording: ${out}`);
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
  if (verb === 'why') {
    const cmd = dash < 0 ? [] : rest.slice(dash + 1);
    if (!cmd.length && !o.url) throw new Error('give the command after --, such as: perfly why -- node server.js');
    const out = o.out ?? folder();
    const page = o.url ? () => visit({ out, url: o.url!, click: o.click ?? [], ready: o.ready, size: o.size, slow: o.slow ? +o.slow : undefined, show: o.show }) : undefined;
    if (!cmd.length) { empty(out); const paced = pace(out, { title: o.title ?? o.url!, command: `page ${o.url}`, again: again() }); try { await page!(); } finally { paced(); } report(out); process.exit(); }
    const code = await record(cmd, { out, title: o.title, light: o.light, noHeap: o['no-heap'], native: o.native, drive: page ?? o.drive, port: o.port ? +o.port : o.url ? +new URL(o.url).port : undefined, seconds: o.seconds ? +o.seconds : undefined, again: again() });
    if (code) say(`The program exited with ${code}.`);
    // The caller sees the same end as without the recorder.
    try { report(out); } catch (e) { console.error(`perfly: ${(e as Error).message}`); }
    endAs(code);
  } else if (verb === 'attach' && pos[0]) {
    const out = o.out ?? folder();
    await attach(pos[0], { out, title: o.title, light: o.light, noHeap: o['no-heap'], drive: o.drive, seconds: o.seconds ? +o.seconds : undefined, again: again() });
    report(out);
  } else if (verb === 'explain' && pos[0]) explain(pos[0]);
  else if (verb === 'page' && pos[0]) { const file = writePage(pos[0], undefined, o.before); say(file); if (o.open) openFile(file); }
  else if (verb === 'root' && pos[1]) say(root(analyze(load(pos[0])), +pos[1]));
  else if (verb === 'slow' && pos[1]) { const a = analyze(load(pos[0])), name = pos.slice(1).join(' '), text = slow(a, name); say(o.json ? JSON.stringify({ ...a.cohort(name), left: a.left(name) }, null, 1) : text); }
  else if (verb === 'compare' && pos[1]) { const c = compare(analyze(load(pos[0])), analyze(load(pos[1]))); say(o.json ? JSON.stringify(c, null, 1) : compareText(c)); }
  else if (verb === 'picture' && pos[0]) { const p = draw(pos[0], { finding: pos[1], before: o.before }); say([p.says, '', ...p.files.map(f => `Picture: ${f}`), `Page:    ${p.link}`].join('\n')); }
  else { say(HELP); process.exitCode = 2; }
} catch (e) { console.error(`perfly: ${(e as Error).message}`); process.exitCode ||= 1; }
