import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HeapFile, Id, ProcessFile, Recording } from './recording.ts';

export type RunInfo = { title: string; command: string; date: string; machine: string; /** Times since the Unix epoch. */ pace?: [number, number][] };

/** Joins the files of every process of one recording. */
export function load(folder: string): Recording {
  const files = readdirSync(folder).filter(f => /^proc-.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error(`${folder} holds no recording. Did the program start, and is it Node or Python?`);
  const info: RunInfo = existsSync(join(folder, 'run.json')) ? JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')) : { title: folder, command: '', date: '', machine: '' };
  const processes = files.map((f): [string, ProcessFile] => [f.slice(5, -5), JSON.parse(readFileSync(join(folder, f), 'utf8'))]), zero = Math.min(...processes.map(([, p]) => p.start));
  const heaps = new Map<string, HeapFile>(); for (const [key] of processes) { const file = join(folder, `heap-${key}.json`); if (existsSync(file)) heaps.set(key, JSON.parse(readFileSync(file, 'utf8'))); }
  const cut = without(processes, new Map([...heaps].flatMap(([key, h]) => 'kept' in h && h.kept.walk ? [[key, h.kept.walk.took]] : []))), rec = merge(processes, info, cut);
  let next = 0;
  for (const [key, p] of processes) {
    const h = heaps.get(key), root = next; next += p.roots.length; if (!h) continue; // `root`: where the events of this process begin
    if ('kept' in h) rec.kept.push({ ...h.kept, variables: h.kept.variables.map(v => ({ ...v, ...(v.lengths ? { lengths: v.lengths.map(([t, n]): [number, number] => [cut.at(key, t) - zero, n]) } : {}), ...(v.counts ? { counts: { ...v.counts, steps: v.counts.steps.map(([n, a, r]): [Id, number, number] => [n < 0 ? n : n + root, a, r]) } } : {}) })), end: cut.at(key, p.end) - zero }); else if ('failed' in h) rec.meta.gaps.push(`What is on the heap of process ${key} is not known: ${h.failed}`);
  }
  return rec;
}

type Part = [number, number]; // from, to
/** A Python child that perfly stops reads its variables after its recording, and its parent waits for that. No process has this time: it goes out of
 *  the times of the parent, and of the parent's parent. A part of it in which the parent or a process below it ran code or had a request open is
 *  time of the program, and stays. */
function without(files: [string, ProcessFile][], took: Map<string, number>) { // `took`: how long each process read its variables
  const waits = new Map<string, Part[]>(), used = new Map<string, Part[]>(), parent = new Map(files.map(([key, p]) => [key, files.find(([, x]) => x.pid === p.ppid)?.[0]]));
  const add = (to: Map<string, Part[]>, key: string, parts: Part[]) => to.set(key, (to.get(key) ?? []).concat(parts));
  const above = (key: string) => { const out: string[] = []; for (let k = parent.get(key); k && !out.includes(k); k = parent.get(k)) out.push(k); return out; };
  for (const [key, p] of files) { const us = took.get(key); if (us) for (const k of above(key)) add(waits, k, [[p.end, p.end + us]]); }
  const from = Math.min(...[...waits.values()].flat().map(w => w[0]));
  if (waits.size) for (const [key, p] of files) {
    const mine = [...p.runs, ...p.roots.filter(r => r.kind !== 'command')].filter(x => x.t1 > from).map((x): Part => [x.t0, x.t1]);
    for (const k of [key, ...above(key)]) if (waits.has(k)) add(used, k, mine);
  }
  for (const [key, list] of waits) {
    const stays = joined(used.get(key) ?? []);
    waits.set(key, joined(list).flatMap(([a, b]) => { const out: Part[] = []; for (const [c, d] of stays) if (d > a && c < b) { if (c > a) out.push([a, c]); a = d; } return a < b ? [...out, [a, b]] : out; }));
  }
  return {
    at: (key: string, t: number) => waits.get(key)?.reduce((x, [a, b]) => x - Math.max(0, Math.min(t, b) - a), t) ?? t,
    inside: (key: string, t: number) => !!waits.get(key)?.some(([a, b]) => t > a && t < b),
  };
}
/** In order, with what overlaps made one. */
function joined(parts: Part[]) {
  const out: Part[] = [];
  for (const [a, b] of parts.sort((x, y) => x[0] - y[0])) { const l = out.at(-1); if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
}

export function merge(files: [string, ProcessFile][], info: RunInfo, cut = without(files, new Map())): Recording {
  const zero = Math.min(...files.map(([, p]) => p.start)), end = Math.max(...files.map(([key, p]) => cut.at(key, p.end))) - zero;
  const out: Recording = { meta: { ...info, end, gaps: [], pace: info.pace?.map(([t, us]) => [t - zero, us] as [number, number]).filter(([t]) => t >= 0 && t <= end) }, threads: [], roots: [], nodes: [], runs: [], resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], memory: [], allocs: [], kept: [] };
  const rootAt = new Map<string, Id>(), wants: [Id, string][] = [], gaps = new Map<string, Set<string>>();
  type Message = { pid: number; t: number; node: Id; pipe?: number };
  const sent = new Map<string, Message[]>(), got: (Message & { key: string })[] = [];
  for (const [key, p] of files) {
    const at = (t: number) => t < 0 ? -1 : cut.at(key, t) - zero;
    const o = { thread: out.threads.length, root: out.roots.length, node: out.nodes.length, resource: out.resources.length, hold: out.holds.length, span: out.spans.length, frame: out.frames.length, stack: out.stacks.length };
    const id = (k: keyof typeof o, i: Id) => i < 0 ? -1 : i + o[k];
    for (const g of p.gaps) (gaps.get(g) ?? gaps.set(g, new Set()).get(g)!).add(key);
    for (const [k, t, n, pipe] of p.messages?.sent ?? []) (sent.get(k) ?? sent.set(k, []).get(k)!).push({ pid: p.pid, t: at(t), node: id('node', n), pipe });
    for (const [k, t, n] of p.messages?.got ?? []) got.push({ key: k, pid: p.pid, t: at(t), node: id('node', n) });
    for (const t of p.threads) out.threads.push(t);
    p.roots.forEach((r, i) => { rootAt.set(`${key}:${i}`, i + o.root); if (r.kind === 'command') rootAt.set(`${key}:command`, i + o.root); if (p.parents[i]) wants.push([i + o.root, p.parents[i]]); out.roots.push({ ...r, t0: at(r.t0), t1: at(r.t1), first: id('node', r.first), last: id('node', r.last), parent: -1 }); });
    for (const n of p.nodes) out.nodes.push({ ...n, init: at(n.init), settled: at(n.settled), creator: id('node', n.creator), trigger: id('node', n.trigger), settler: id('node', n.settler), root: id('root', n.root), stack: id('stack', n.stack), ...(n.hold === undefined ? {} : { hold: id('hold', n.hold) }), ...(n.io?.done === undefined ? {} : { io: { ...n.io, done: at(n.io.done) } }) });
    for (const r of p.runs) out.runs.push({ ...r, node: id('node', r.node), thread: id('thread', r.thread), t0: at(r.t0), t1: at(r.t1) });
    out.resources.push(...p.resources);
    for (const h of p.holds) out.holds.push({ ...h, resource: id('resource', h.resource), root: id('root', h.root), stack: id('stack', h.stack), request: at(h.request), grant: at(h.grant), release: at(h.release) });
    for (const g of p.pauses) out.pauses.push({ ...g, before: g.before ?? -1, after: g.after ?? -1, thread: id('thread', g.thread), t0: at(g.t0), t1: at(g.t1) });
    for (const s of p.spans) out.spans.push({ ...s, root: id('root', s.root), parent: id('span', s.parent), node: id('node', s.node), t0: at(s.t0), t1: at(s.t1) });
    for (const f of p.frames) out.frames.push(f);
    for (const s of p.stacks) out.stacks.push(s.map(f => f + o.frame));
    for (const s of p.samples) if (!cut.inside(key, s.t)) out.samples.push({ ...s, thread: id('thread', s.thread), t: at(s.t), stack: id('stack', s.stack) });
    for (const m of p.memory) if (!cut.inside(key, m.t)) out.memory.push({ ...m, thread: id('thread', m.thread), t: at(m.t) });
    for (const x of p.allocs) out.allocs.push({ ...x, stack: id('stack', x.stack), t0: at(x.t0), t1: at(x.t1) });
  }
  for (const [r, key] of wants) out.roots[r].parent = rootAt.get(key) ?? -1;
  out.meta.gaps = [...gaps].map(([g, keys]) => keys.size < files.length ? `${g} (${keys.size} of ${files.length} processes)` : g);
  const unread = files.filter(([, p]) => p.unread).length;
  if (unread) {
    out.meta.unread = unread;
    out.meta.gaps.push(unread === 1 ? 'What the module variables of a Python child process held: it ended before perfly stopped the program, and to read them would make its parent wait.' : `What the module variables of ${unread} Python child processes held: they ended before perfly stopped the program, and to read them would make their parents wait.`);
  }
  // A wait for a message ends because of the code that sent it. The bytes tell which message it was. If the
  // same bytes went into two pipes, nothing tells them apart, and the wait keeps its own reason.
  for (const list of sent.values()) list.sort((a, b) => a.t - b.t);
  for (const m of got.sort((a, b) => a.t - b.t)) {
    const list = sent.get(m.key)?.filter(s => s.pid !== m.pid && s.t <= m.t + 1000) ?? [], from = list[0];
    if (!from || list.some(s => s.pid !== from.pid || s.pipe !== from.pipe)) continue;
    sent.get(m.key)!.splice(sent.get(m.key)!.indexOf(from), 1);
    if (m.node < 0 || from.node < 0) continue;
    const n = out.nodes[m.node], settled = Math.min(from.t, m.t);
    if (settled < n.init) continue;
    n.kind = 'reaction'; n.trigger = out.nodes.length;
    out.nodes.push({ kind: 'reaction', type: 'message', init: n.init, creator: n.creator, trigger: -1, root: n.root, stack: n.stack, settled, settler: from.node, delay: -1 });
  }
  out.nodes.forEach((n, i) => { if (n.creator === i) n.creator = -1; }); // no step can cause itself: the walk back would not end
  const order = (a: { thread: Id; t0: number }, b: { thread: Id; t0: number }) => a.thread - b.thread || a.t0 - b.t0;
  out.runs.sort(order); out.pauses.sort(order); out.samples.sort((a, b) => a.thread - b.thread || a.t - b.t); out.memory.sort((a, b) => a.thread - b.thread || a.t - b.t);
  return out;
}

export function saveInfo(folder: string, info: RunInfo) { writeFileSync(join(folder, 'run.json'), JSON.stringify(info, null, 1) + '\n'); }
