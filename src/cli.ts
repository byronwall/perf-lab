#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { load } from './load.ts';
import { visit } from './browser.ts';
import { record } from './run.ts';
import { analyze } from './engine/index.ts';
import { attach } from './attach.ts';
import { compareText } from './compare.ts';
import { overview, root } from './text.ts';

const HELP = `perf-lab: says what every request, click or command waited for, and what a fix would save.

  perf-lab why [--out DIR] -- CMD...      Runs a Node or Python program with the recorder loaded, then explains it. Change nothing.
      A command ends by itself. For a server, press Ctrl-C when you have used it, or:
      --drive 'CMD' --port N              Waits for the port, runs CMD against the server, and stops the server.
      --seconds N                         Stops it after N seconds.
      --url URL [--click CSS]... [--show] Records a page in Chrome, with or without a server command. Each click becomes a request
                                          of its own, linked to the server's. --ready CSS waits first. --show lets you use the page.
      --light                             Costs less: no source line for each await.
  perf-lab attach PID|:PORT [--seconds 10] [--drive 'CMD']
                                          Records a Node server that already runs. It does not restart, and goes on afterwards.
  perf-lab explain DIR [--all] [--json]   Prints the findings of a recording again.
  perf-lab root DIR N                     Prints where the time of request N went, step by step.
  perf-lab compare BEFORE AFTER           Prints what a change did: each kind of request, the cause that moved, the findings that are gone or new.
`;
const [verb, ...rest] = process.argv.slice(2), dash = rest.indexOf('--');
const s = { type: 'string' } as const, b = { type: 'boolean' } as const;
const { values: o, positionals: pos } = parseArgs({ args: dash < 0 ? rest : rest.slice(0, dash), allowPositionals: true, options: { out: s, title: s, drive: s, port: s, seconds: s, light: b, url: s, click: { type: 'string', multiple: true }, ready: s, size: s, slow: s, show: b, all: b, json: b } });
const say = (text: string) => process.stdout.write(text + '\n');

const folder = () => `tmp/perf/${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;

function explain(dir: string) {
  const a = analyze(load(dir));
  if (o.json) say(JSON.stringify({ meta: a.rec.meta, groups: a.groups().map(g => ({ ...g, roots: g.roots.length })), findings: a.findings() }, null, 1));
  else say(overview(a, o.all ? Infinity : 6));
}

try {
  if (verb === 'why') {
    const cmd = dash < 0 ? [] : rest.slice(dash + 1);
    if (!cmd.length && !o.url) throw new Error('give the command after --, such as: perf-lab why -- node server.js');
    const out = o.out ?? folder();
    const page = o.url ? () => visit({ out, url: o.url!, click: o.click ?? [], ready: o.ready, size: o.size, slow: o.slow ? +o.slow : undefined, show: o.show }) : undefined;
    if (!cmd.length) { await page!(); say(''); explain(out); say(`\nRecording: ${out}`); process.exit(); }
    const code = await record(cmd, { out, title: o.title, light: o.light, drive: page ?? o.drive, port: o.port ? +o.port : o.url ? +new URL(o.url).port : undefined, seconds: o.seconds ? +o.seconds : undefined });
    if (code) say(`The program exited with ${code}.`);
    say(''); explain(out); say(`\nRecording: ${out}`);
  } else if (verb === 'attach' && pos[0]) {
    const out = o.out ?? folder();
    await attach(pos[0], { out, title: o.title, light: o.light, drive: o.drive, seconds: o.seconds ? +o.seconds : undefined });
    say(''); explain(out); say(`\nRecording: ${out}`);
  } else if (verb === 'explain' && pos[0]) explain(pos[0]);
  else if (verb === 'root' && pos[1]) say(root(analyze(load(pos[0])), +pos[1]));
  else if (verb === 'compare' && pos[1]) say(compareText(analyze(load(pos[0])), analyze(load(pos[1]))));
  else { say(HELP); if (verb && verb !== '--help' && verb !== 'help') process.exitCode = 2; }
} catch (e) { console.error(`perf-lab: ${(e as Error).message}`); process.exitCode = 1; }
