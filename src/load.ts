import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Id, ProcessFile, Recording } from './recording.ts';

export type RunInfo = { title: string; command: string; date: string; machine: string };

/** Joins the files of every process of one recording. */
export function load(folder: string): Recording {
  const files = readdirSync(folder).filter(f => /^proc-.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error(`${folder} holds no recording. Did the program start, and is it Node or Python?`);
  const info: RunInfo = existsSync(join(folder, 'run.json')) ? JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')) : { title: folder, command: '', date: '', machine: '' };
  return merge(files.map(f => [f.slice(5, -5), JSON.parse(readFileSync(join(folder, f), 'utf8'))]), info);
}

export function merge(files: [string, ProcessFile][], info: RunInfo): Recording {
  const zero = Math.min(...files.map(([, p]) => p.start)), end = Math.max(...files.map(([, p]) => p.end)) - zero;
  const out: Recording = { meta: { ...info, end, gaps: [] }, threads: [], roots: [], nodes: [], runs: [], resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [] };
  const rootAt = new Map<string, Id>(), wants: [Id, string][] = [];
  const at = (t: number) => t < 0 ? -1 : t - zero;
  for (const [key, p] of files) {
    const o = { thread: out.threads.length, root: out.roots.length, node: out.nodes.length, resource: out.resources.length, hold: out.holds.length, span: out.spans.length, frame: out.frames.length, stack: out.stacks.length };
    const id = (k: keyof typeof o, i: Id) => i < 0 ? -1 : i + o[k];
    out.meta.gaps.push(...p.gaps.map(g => files.length > 1 ? `${p.argv[1]?.split('/').at(-1) ?? key} (process ${p.pid}): ${g}` : g));
    for (const t of p.threads) out.threads.push(t);
    p.roots.forEach((r, i) => { rootAt.set(`${key}:${i}`, i + o.root); if (r.kind === 'command') rootAt.set(`${key}:command`, i + o.root); if (p.parents[i]) wants.push([i + o.root, p.parents[i]]); out.roots.push({ ...r, t0: at(r.t0), t1: at(r.t1), first: id('node', r.first), last: id('node', r.last), parent: -1 }); });
    for (const n of p.nodes) out.nodes.push({ ...n, init: at(n.init), settled: at(n.settled), creator: id('node', n.creator), trigger: id('node', n.trigger), settler: id('node', n.settler), root: id('root', n.root), stack: id('stack', n.stack), ...(n.hold === undefined ? {} : { hold: id('hold', n.hold) }), ...(n.io?.done === undefined ? {} : { io: { ...n.io, done: at(n.io.done) } }) });
    for (const r of p.runs) out.runs.push({ ...r, node: id('node', r.node), thread: id('thread', r.thread), t0: at(r.t0), t1: at(r.t1) });
    out.resources.push(...p.resources);
    for (const h of p.holds) out.holds.push({ ...h, resource: id('resource', h.resource), root: id('root', h.root), stack: id('stack', h.stack), request: at(h.request), grant: at(h.grant), release: at(h.release) });
    for (const g of p.pauses) out.pauses.push({ ...g, thread: id('thread', g.thread), t0: at(g.t0), t1: at(g.t1) });
    for (const s of p.spans) out.spans.push({ ...s, root: id('root', s.root), parent: id('span', s.parent), node: id('node', s.node), t0: at(s.t0), t1: at(s.t1) });
    for (const f of p.frames) out.frames.push(f);
    for (const s of p.stacks) out.stacks.push(s.map(f => f + o.frame));
    for (const s of p.samples) out.samples.push({ ...s, thread: id('thread', s.thread), t: at(s.t), stack: id('stack', s.stack) });
  }
  for (const [r, key] of wants) out.roots[r].parent = rootAt.get(key) ?? -1;
  const order = (a: { thread: Id; t0: number }, b: { thread: Id; t0: number }) => a.thread - b.thread || a.t0 - b.t0;
  out.runs.sort(order); out.pauses.sort(order); out.samples.sort((a, b) => a.thread - b.thread || a.t - b.t);
  return out;
}

export function saveInfo(folder: string, info: RunInfo) { writeFileSync(join(folder, 'run.json'), JSON.stringify(info, null, 1) + '\n'); }
