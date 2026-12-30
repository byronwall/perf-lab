import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, gunzipSync, gzipSync } from 'node:zlib';
import { isNames, nameFrames } from './names.ts';
import type { Again, HeapFile, Id, Node, ProcessFile, Recording, Span, Timers } from './recording.ts';

export type RunInfo = { title: string; command: string; date: string; machine: string; again?: Again; /** Times since the Unix epoch. */ pace?: [t: number, loop: number, made?: number][] };

/** Whether a recorder wrote this file, by its name (a process, a worker or a page) and its first bytes. The folder can hold files of the user with such a name. */
export function ours(folder: string, f: string): boolean {
  if (isNames(folder, f)) return true;
  if (!/^(proc|heap)-(\d+(-\d+)?|page-[a-z0-9]{1,8})\.json$|^proc-(\d+(-\d+)?|page-[a-z0-9]{1,8})\.json\.gz(\.part)?$|^busy-\d+(\.tmp)?$|^stopping$/.test(f)) return false;
  let fd; const b = Buffer.alloc(1024);
  try {
    fd = openSync(join(folder, f), 'r'); let head = b.subarray(0, readSync(fd, b, 0, 1024, 0)); if (/\.gz/.test(f)) head = gunzipSync(head, { finishFlush: constants.Z_SYNC_FLUSH }); // only its start
    return (f === 'stopping' ? /^$/ : f.startsWith('busy') ? /^\d*$/ : /^\{"(pid|kept|failed|nothing)":/).test(head.toString('latin1', 0, 16));
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

/** The files of the processes, as the recorder wrote them or packed. When a process has both, the packing was cut off, and the first one counts. */
function filesOf(folder: string): string[] {
  const all = readdirSync(folder).filter(f => /^proc-.*\.json(\.gz)?$/.test(f) && ours(folder, f)), key = (f: string) => f.replace(/\.gz$/, '');
  return all.filter(f => !f.endsWith('.gz') || !all.includes(key(f))).sort((a, b) => key(a) < key(b) ? -1 : 1);
}
/** Whether the recorder in this process wrote its file. */
export const wrote = (folder: string, pid: number | undefined) => ['', '.gz'].some(z => existsSync(join(folder, `proc-${pid}.json${z}`)));

/** Makes the files of a recording about 12 times smaller. A file that a process still writes, or that cannot be packed, stays as it is. In bytes: what was packed, and what it is now. */
export function packFiles(folder: string): { files: number; left: number; was: number; is: number } {
  const sum = { files: 0, left: 0, was: 0, is: 0 };
  for (const f of readdirSync(folder)) {
    if (!/^proc-.*\.json$/.test(f) || !ours(folder, f)) continue;
    const file = join(folder, f), part = `${file}.gz.part`;
    if (existsSync(`${file}.gz`) && !ours(folder, `${f}.gz`)) { sum.left++; continue; } // not ours to replace
    try {
      const raw = readFileSync(file); JSON.parse(raw.toString()); // a file that is still written does not parse
      const small = gzipSync(raw); writeFileSync(part, small, { mode: statSync(file).mode });
      if (!gunzipSync(readFileSync(part)).equals(raw)) throw new Error('not the same');
      renameSync(part, `${file}.gz`); rmSync(file); sum.files++; sum.was += raw.length; sum.is += small.length;
    } catch { sum.left++; try { rmSync(part, { force: true }); } catch {} }
  }
  return sum;
}

/** What each process wrote, with its name in the recording. */
function read(folder: string): [string, ProcessFile][] {
  const files = filesOf(folder), text = (f: string): string => {
    try { const b = readFileSync(join(folder, f)); return (f.endsWith('.gz') ? gunzipSync(b) : b).toString(); } catch (e) { if (f.endsWith('.gz') || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return text(`${f}.gz`); } // packed since the folder was listed
  };
  if (!files.length) throw new Error(`${folder} holds no recording. Did the program start, and is it Node or Python?`);
  return files.map((f): [string, ProcessFile] => [f.slice(5).replace(/\.json(\.gz)?$/, ''), JSON.parse(text(f))]);
}
/** The processes as they were recorded, with places in the code that ran and not in its source. */
export const processesOf = (folder: string): ProcessFile[] => read(folder).map(([, p]) => p);

/** Joins the files of every process of one recording. Without `heaps`, it leaves out what the snapshots and the variables of Python say. */
export function load(folder: string, heaps = true): Recording {
  const processes = read(folder);
  const info: RunInfo = existsSync(join(folder, 'run.json')) ? JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')) : { title: folder, command: '', date: '', machine: '' };
  const sites = new Map(processes.map(([key, p]) => [key, p.stacks])); // where each call was, with its column: `nameFrames` puts the calls of one line together
  nameFrames(folder, processes.map(([, p]) => p));
  const files = new Map<string, HeapFile>(), zero = Math.min(...processes.map(([, p]) => p.start));
  for (const [key] of processes) { const file = join(folder, `heap-${key}.json`); if (existsSync(file)) files.set(key, JSON.parse(readFileSync(file, 'utf8'))); }
  const cut = without(processes, new Map([...files].flatMap(([key, h]) => 'kept' in h && h.kept.walk ? [[key, h.kept.walk.took]] : [])), sites), rec = merge(processes, info, cut);
  rec.meta.gaps.push(...cut.unsure);
  let next = 0;
  if (heaps) for (const [key, p] of processes) {
    const h = files.get(key), root = next; next += p.roots.length; if (!h) continue; // `root`: where the events of this process begin
    if ('kept' in h) rec.kept.push({ ...h.kept, variables: h.kept.variables.map(v => ({ ...v, ...(v.lengths ? { lengths: v.lengths.map(([t, n]): [number, number] => [cut.at(key, t) - zero, n]) } : {}), ...(v.counts ? { counts: { ...v.counts, steps: v.counts.steps.map(([n, a, r]): [Id, number, number] => [n < 0 ? n : n + root, a, r]) } } : {}) })), end: cut.at(key, p.end) - zero }); else if ('failed' in h) rec.meta.gaps.push(`What is on the heap of process ${key} is not known: ${h.failed}`);
  }
  return rec;
}

type Part = [number, number]; // from, to
/** A Python child that perfly stops reads its variables after its recording, and its parent waits for that. No process has this time: it goes out of
 *  the times of the parent, and of the parent's parent. A part of it in which the parent or a process below it ran code or had a request open is
 *  time of the program, and stays. So does the time of its own timers: see `ownTimers`. A recording from before `timers` does not say which those are.
 *  There, a timer that began before and ran one time counts as its own, and one that repeats does not. */
function without(files: [string, ProcessFile][], took: Map<string, number>, sites: Map<string, Id[][]>) { // `took`: how long each process read its variables. `sites`: the stacks as they were recorded
  const waits = new Map<string, Part[]>(), used = new Map<string, Part[]>(), keys = new Set(files.map(([key]) => key)), parent = new Map(files.map(([key, p]) => [key, keys.has(`${p.ppid}`) ? `${p.ppid}` : undefined]));
  const main = (key: string) => key.replace(/^(\d+)-\d+$/, '$1'); // a worker thread is a part of its process
  const add = (to: Map<string, Part[]>, key: string, parts: Part[]) => to.set(key, (to.get(key) ?? []).concat(parts));
  const above = (key: string) => { const out: string[] = []; for (let k = parent.get(key); k && !out.includes(k); k = parent.get(k)) out.push(k); return out; };
  const pids = new Map<string, Set<number>>(), unsure: string[] = []; // of the children that a process waited for
  for (const [key, p] of files) { const us = took.get(key); let child = p.pid; if (us) for (const k of above(key)) { add(waits, k, [[p.end, p.end + us]]); pids.set(k, (pids.get(k) ?? new Set()).add(child)); child = +k; } }
  const from = Math.min(...[...waits.values()].flat().map(w => w[0]));
  if (waits.size) for (const [key, p] of files) {
    const mine = [...p.runs, ...p.roots.filter(r => r.kind !== 'command')].filter(x => x.t1 > from).map((x): Part => [x.t0, x.t1]);
    const its = waits.get(main(key)), of = pids.get(main(key)) ?? new Set();
    if (its && p.timers) {
      const own = ownTimers(p, p.timers, of, its, sites.get(key)!); mine.push(...own.parts);
      if (own.unsure) unsure.push(`Whether a timer of process ${key} waited for its Python child is not known: it ended at its first turn after the child. It counts as one that waited. If it did not, it took up to ${Math.round(Math.max(...its.map(([a, b]) => b - a)) / 1000)} ms longer than it says here.`);
    } else if (its) {
      const ran = new Map<number, number>(); for (const n of p.runs) ran.set(n.node, (ran.get(n.node) ?? 0) + 1);
      for (const n of p.runs) { const x = p.nodes[n.node]; if (x?.kind === 'timer' && ran.get(n.node) === 1 && n.t0 > from) for (const w of its) if (x.init < w[0]) mine.push([x.init, n.t0]); }
    }
    for (const k of [main(key), ...above(main(key))]) if (waits.has(k)) add(used, k, mine);
  }
  for (const [key, list] of waits) {
    const stays = joined(used.get(key) ?? []);
    waits.set(key, joined(list).flatMap(([a, b]) => { const out: Part[] = []; for (const [c, d] of stays) if (d > a && c < b) { if (c > a) out.push([a, c]); a = d; } return a < b ? [...out, [a, b]] : out; }));
  }
  return {
    unsure,
    at: (key: string, t: number) => waits.get(main(key))?.reduce((x, [a, b]) => x - Math.max(0, Math.min(t, b) - a), t) ?? t,
    inside: (key: string, t: number) => !!waits.get(main(key))?.some(([a, b]) => t > a && t < b),
  };
}
/** The waits of the timers that are the program's own: with no child they would have taken as long. A timer is not, when the end of a child ended it, or made the program end
 *  while it still went on. A loop that sets a new timer at the same place after each one is one timer. The place is the calls that led there, each with its line and column,
 *  as far as both have them: the first turn of a loop can come from further out. Two timers that one call sets with the same calls before it are one loop, and nothing tells them apart. One that looks for the end of the child would have
 *  found it at its first turn after the child stopped, so it keeps its time up to there. `unsure`: one had turns while the child read, and ended itself at its first
 *  turn after the child. It can have looked in a way that no recorder sees, such as a variable, or its work was done just then. It counts as one that looks. */
function ownTimers(p: ProcessFile, { last, ended, open, child, asked, idle = 0, columns }: Timers, pids: Set<number>, waits: Part[], sites: Id[][]) {
  const from = Math.min(...waits.map(w => w[0])), cols = new Map(columns), paths = new Map<Id, string>();
  /** The calls in the program's own code that led to a timer, innermost first. */
  const path = (i: Id) => {
    let out = paths.get(i); if (out !== undefined) return out;
    const s = p.nodes[i].stack, l = p.stacks[s] ?? [], own = l.flatMap((f, j) => p.frames[f].kind === 'own' ? [sites[s][j]] : []).reverse();
    out = (own.length ? own : l.slice(-1)).map((f, j) => `${f}:${cols.get(s)?.[j]} `).join(''); paths.set(i, out); return out;
  };
  const isTimer = (x: Node) => x.kind === 'timer' || x.io?.detail === 'a wait that ended with a timeout', turns = new Map<Id, number[]>();
  for (const r of p.runs) if (r.t0 > from && isTimer(p.nodes[r.node])) { const l = turns.get(r.node); if (l) l.push(r.t0); else turns.set(r.node, [r.t0]); }
  // Another thread of Node started the child. What tells this one that the child has ended is a message, which can be a step with no known cause, or its own end.
  const childs = new Set(child.filter(([, pid]) => pid < 0 || pids.has(pid)).map(([n]) => n)), far = p.ppid === undefined && !childs.size, saw = new Map<Id, number>();
  if (far) p.nodes.forEach((x, i) => { if (/^(MESSAGEPORT|WORKER)$/.test(x.type) || x.kind === 'entry' && x.init >= from) childs.add(i); });
  type Cause = { timer: Id; child: boolean }; // the last timer before it, and whether the end of a child is before it: both only since the first child began to read
  const none: Cause = { timer: -1, child: false }, known = new Map<Id, Cause>();
  /** The step that led to this one, and when. */
  const why = (x: Node): [Id, number] => { const s = p.nodes[x.trigger]; return s && s.settled >= x.init ? [s.settler, s.settled] : [x.creator, x.init]; };
  /** What led to that which step `n` did at `t`. */
  const cause = (n: Id, t: number): Cause => {
    const path: Id[] = []; let out: Cause | undefined;
    while (!out) {
      if (n < 0 || t < from) out = none; else if (childs.has(n) || saw.has(n) && saw.get(n)! <= t) out = { timer: -1, child: true };
      else if (known.has(n)) out = isTimer(p.nodes[n]) ? { timer: n, child: known.get(n)!.child } : known.get(n)!;
      else { known.set(n, none); path.push(n); [n, t] = why(p.nodes[n]); } // `none`: a step that led to itself
    }
    for (const n of path.reverse()) { known.set(n, out); if (isTimer(p.nodes[n])) out = { timer: n, child: out.child }; }
    return out;
  };
  const made = (i: Id) => { const x = p.nodes[i]; return cause(x.creator, x.init); }; // who set it, and not who ended its wait
  // A loop that asks whether the child is there does so once in each turn. All its timers since the last "yes" found the child gone.
  const looked = new Set<Id>(); for (const [n, t, pid, , u] of asked) if (pids.has(pid) && u >= 0) {
    const l: Id[] = []; for (let k = cause(n, t).timer; k >= 0 && p.nodes[k].init >= u; k = made(k).timer) l.push(k);
    if (l.length && new Set(l.map(path)).size === l.length) { l.forEach(k => looked.add(k)); saw.set(n, t); }
  }
  known.clear(); // they did not know of `saw`
  const same = (i: Id, k: Id) => { const x = p.nodes[i], y = p.nodes[k]; return !!y && isTimer(y) && y.type === x.type && x.stack >= 0 && (path(k).startsWith(path(i)) || path(i).startsWith(path(k))); }, types = new Set([...turns.keys()].map(k => p.nodes[k].type));
  const stops = new Map(ended.map(([n, t, by]): [Id, [Id, number]] => [n, [by, t]])), still = new Set(open), next = new Map<Id, Id[]>(), later = new Set<Id>();
  p.nodes.forEach((x, i) => { if (x.stack < 0 || x.init < from || !types.has(x.type)) return; for (let k = made(i).timer; k >= 0; k = made(k).timer) if (same(i, k)) { const l = next.get(k); later.add(i); if (l) l.push(i); else next.set(k, [i]); break; } });
  const ends = far ? [] : p.runs.filter(r => r.t0 > from && childs.has(r.node)).map(r => r.t0); if (!ends.length) ends.push(...waits.map(w => w[1]));
  // `own`: 2 is the program's own, 1 looks for the end of the child, 0 went on only until the child ended.
  const own = new Map<Id, number>(), parts: Part[] = []; let unsure = false;
  for (let i = p.nodes.length - 1; i >= 0; i--) { // what comes next in a loop first
    const x = p.nodes[i], ran = turns.get(i), then = next.get(i), stop = stops.get(i); if (!isTimer(x) || !ran && x.init < from) continue;
    const went = !ran || still.has(i) && (p.ppid === undefined || same(i, x.creator)), by = stop && cause(...stop); // a thread of Python can go on with something else
    let is = by ? by.child ? 0 : 2 : then ? Math.max(...then.map(k => own.get(k) ?? (cause(...why(p.nodes[k])).child ? 0 : 2))) : went && (far || x.init < idle || cause(last, p.end).child) ? 0 : 2;
    if (is === 2 && looked.has(i)) is = 1;
    const end = ran?.at(-1) ?? 0, before = ran?.at(-2) ?? (later.has(i) ? x.init : 0);
    if (is === 2 && (by ? by.timer === i : !then && !went) && before > from && ends.some(e => before < e && end > e)) { is = 1; unsure = true; }
    own.set(i, is);
  }
  for (const [i, is] of [...own].reverse()) { // one that another timer set in its turn is there only as long as that one
    const x = p.nodes[i], ran = turns.get(i), { timer, child } = made(i), now = child ? 0 : Math.min(is, own.get(timer) ?? 2); own.set(i, now);
    if (ran && (now === 2 || now === 1 && x.init < from)) parts.push([x.init, now === 2 ? ran.at(-1)! : ran[0]]);
  }
  return { parts, unsure };
}
/** In order, with what overlaps made one. */
function joined(parts: Part[]) {
  const out: Part[] = [];
  for (const [a, b] of parts.sort((x, y) => x[0] - y[0])) { const l = out.at(-1); if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
}

export function merge(files: [string, ProcessFile][], info: RunInfo, cut = without(files, new Map(), new Map())): Recording {
  const zero = Math.min(...files.map(([, p]) => p.start)), end = Math.max(...files.map(([key, p]) => cut.at(key, p.end))) - zero;
  const out: Recording = { meta: { ...info, noted: files.map(([, { argv, by, settings, marks }]) => ({ of: argv.slice(1).find(a => !a.startsWith('-'))?.split('/').at(-1) ?? '', by, settings, marks })), end, gaps: [], ...(files.some(([, p]) => p.recorder) ? { apart: true as const } : {}), pace: info.pace?.map(([t, ...us]) => [t - zero, ...us] as [number, number, number?]).filter(([t]) => t >= 0 && t <= end) }, threads: [], roots: [], nodes: [], runs: [], resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], recorder: [], memory: [], allocs: [], kept: [] };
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
    for (const [ref, i] of Object.entries(p.refs ?? {})) rootAt.set(`${key}:${ref}`, i + o.root);
    p.roots.forEach((r, i) => { rootAt.set(`${key}:${i}`, i + o.root); if (r.kind === 'command') rootAt.set(`${key}:command`, i + o.root); if (p.parents[i]) wants.push([i + o.root, p.parents[i]]); out.roots.push({ ...r, t0: at(r.t0), t1: at(r.t1), first: id('node', r.first), last: id('node', r.last), parent: -1 }); });
    for (const n of p.nodes) out.nodes.push({ ...n, init: at(n.init), settled: at(n.settled), creator: id('node', n.creator), trigger: id('node', n.trigger), settler: id('node', n.settler), root: id('root', n.root), stack: id('stack', n.stack), ...(n.hold === undefined ? {} : { hold: id('hold', n.hold) }), ...(n.io?.done === undefined ? {} : { io: { ...n.io, done: at(n.io.done) } }) });
    for (const r of p.runs) out.runs.push({ ...r, node: id('node', r.node), thread: id('thread', r.thread), t0: at(r.t0), t1: at(r.t1) });
    out.resources.push(...p.resources);
    for (const h of p.holds) out.holds.push({ ...h, resource: id('resource', h.resource), root: id('root', h.root), stack: id('stack', h.stack), request: at(h.request), grant: at(h.grant), release: at(h.release) });
    for (const g of p.pauses) out.pauses.push({ ...g, before: g.before ?? -1, after: g.after ?? -1, thread: id('thread', g.thread), t0: at(g.t0), t1: at(g.t1) });
    for (const s of p.spans) out.spans.push({ ...s, root: id('root', s.root), parent: id('span', s.parent), node: id('node', s.node), t0: at(s.t0), t1: at(s.t1), ...(s.t1 === p.end ? { atEnd: true } : {}), attrs: only(s.attrs, key), ...(s.stack === undefined ? {} : { stack: id('stack', s.stack) }), ...(s.back === undefined ? {} : { back: at(s.back) }) });
    for (const f of p.frames) out.frames.push(f);
    for (const s of p.stacks) out.stacks.push(s.map(f => f + o.frame));
    for (const s of p.samples) if (!cut.inside(key, s.t)) out.samples.push({ ...s, thread: id('thread', s.thread), t: at(s.t), stack: id('stack', s.stack) });
    for (const s of p.recorder ?? []) if (!cut.inside(key, s.t)) out.recorder.push({ ...s, thread: id('thread', s.thread), t: at(s.t) });
    for (const m of p.memory ?? []) if (!cut.inside(key, m.t)) out.memory.push({ ...m, thread: id('thread', m.thread), t: at(m.t) });
    for (const x of p.allocs ?? []) out.allocs.push({ ...x, stack: id('stack', x.stack), t0: at(x.t0 ?? p.start), t1: at(x.t1 ?? p.end) }); // an older recording has one slice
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
  out.runs.sort(order); out.pauses.sort(order); for (const l of [out.samples, out.recorder]) l.sort((a, b) => a.thread - b.thread || a.t - b.t); out.memory.sort((a, b) => a.thread - b.thread || a.t - b.t);
  return out;
}

/** The version of a file and the key of a command are numbers of one process. With its name they are one thing in the recording. */
function only(a: Span['attrs'], key: string): Span['attrs'] {
  if (a?.io === 'fs' && a.v !== undefined) return { ...a, v: `${key}.${a.v}` };
  if (a?.io === 'child' && a.key !== undefined) return { ...a, key: `${key}.${a.key}` };
  return a;
}

export function saveInfo(folder: string, info: RunInfo) { writeFileSync(join(folder, 'run.json'), JSON.stringify(info, null, 1) + '\n'); }
