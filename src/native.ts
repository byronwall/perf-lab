/** A native program (C, C++, Rust, Swift, Go): `why --native` loads record/native/sampler.c into it, and this file turns what the
 *  sampler wrote into a ProcessFile, so that the engine and the page read it as any other recording.
 *
 *  The sampler takes the stack of every thread each millisecond, also of a thread that waits. A stretch of samples with no CPU, in
 *  a system function that waits, is one wait: an I/O step that begins when the stretch begins and whose callback is the code after it.
 *  So each thread is a chain: run, wait, run, wait. A native thread has no async steps, so nothing says who ended a wait, except a
 *  wait for a thread to end.
 *  What a wait is comes from the name of the system function. Where that name does not decide it (a `read` can be a file, a pipe or
 *  a socket), the detail carries the tag `inferred`. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Frame, Id, IoKind, Node, ProcessFile, Run, Sample } from './recording.ts';

const SOURCE = resolve(import.meta.dirname, '../record/native/sampler.c');
const folder = (out: string) => join(resolve(out), 'native');
/** The library, and its files: <pid>.txt, and <pid>-<n>.txt for the program that took its place with an exec. */
const SAMPLER = /\/native-sampler-\w+\.dylib$/, FILE = /^(\d+)(?:-(\d+))?\.txt$/;

/** The environment that loads the sampler, or why it cannot. The library is built once, with the compiler of the Mac. */
export function nativeEnv(out: string): { env: NodeJS.ProcessEnv } | { failed: string } {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return { failed: 'the native recorder needs macOS on Apple silicon' };
  mkdirSync(folder(out), { recursive: true }); for (const f of readdirSync(folder(out))) if (FILE.test(f)) rmSync(join(folder(out), f)); // not the files of an older recording, also when the build fails
  // Two versions of perfly can share one Mac, so the name says which source it is. A rename puts it there whole.
  const lib = join(homedir(), `.cache/perfly/native-sampler-${createHash('sha256').update(readFileSync(SOURCE)).digest('hex').slice(0, 12)}.dylib`);
  try {
    if (!existsSync(lib)) {
      mkdirSync(join(lib, '..'), { recursive: true });
      execFileSync('cc', ['-O2', '-dynamiclib', '-arch', 'arm64', '-arch', 'x86_64', '-o', `${lib}.${process.pid}`, SOURCE], { stdio: ['ignore', 'ignore', 'pipe'] });
      renameSync(`${lib}.${process.pid}`, lib);
    }
  } catch (e) { return { failed: `the sampler did not build (${String((e as Error).message).split('\n')[0]}). It needs the command line tools: xcode-select --install` }; }
  return { env: { DYLD_INSERT_LIBRARIES: [lib, process.env.DYLD_INSERT_LIBRARIES].filter(Boolean).join(':'), STACKS_OUT: folder(out) } };
}

type Raw = { t: number; cpu: number; waits: boolean; pcs: number[] };
/** What a wait is. `sure`: the name of the system function decides it. */
type Wait = { kind: Node['kind']; io?: IoKind; type: string; detail: string; sure: boolean };
type Rule = [call: RegExp, by: RegExp | undefined, wait: Omit<Wait, 'type'>];
const JOIN = 'waits for another thread to end (pthread_join)';
const io = (io: IoKind, detail: string, sure = true): Omit<Wait, 'type'> => ({ kind: 'io', io, detail, sure });
/** The names of system calls, whole: a function of the program can be called send_report. */
const calls = (names: string) => new RegExp(`^_{0,2}(${names})(_nocancel)?$`);
const ULOCK = calls('ulock_wait2?'), SEMWAIT = calls('semwait_signal');
/** `call` is the innermost function. `by` is a system function that called it, for a call that serves more than one kind of wait. */
const RULES: Rule[] = [
  // Never the kind 'threadpool': to the engine that is libuv's pool of 4 threads.
  [calls('ulock_wait2?|semwait_signal'), /^_?pthread_join/, io('other', JOIN)],
  [calls('psynch_mutexwait|psynch_rw_(rd|wr|longrd|yieldwr)lock'), undefined, io('other', 'waits for a lock that another thread holds')],
  [ULOCK, /^_?os_unfair_(recursive_)?lock_lock/, io('other', 'waits for a lock that another thread holds')],
  [ULOCK, undefined, io('other', 'waits for another thread: a lock, a signal or its end', false)],
  [SEMWAIT, /^(nanosleep|usleep|sleep)(\$\w+)?$/, { kind: 'timer', detail: 'sleep', sure: true }],
  [SEMWAIT, undefined, { kind: 'timer', detail: 'a sleep, or a signal from another thread', sure: false }],
  [calls('psynch_cvwait'), undefined, io('other', 'waits on a condition: a signal from another thread, or its time limit')],
  [/^semaphore_(timed)?wait(_signal)?_trap$/, undefined, io('other', 'waits on a semaphore: a signal from another thread, or its time limit')],
  [calls('sem_wait|semop|semsys'), undefined, io('other', 'waits on a semaphore: a signal from another thread or process')],
  [calls('wait4|waitid'), undefined, io('child', 'waits for a child process')],
  [calls('posix_spawn'), undefined, io('child', 'starts a child process')],
  [calls('fsync|fdatasync'), undefined, io('fs', 'fsync: waits until the disk has the data')],
  [calls('flock'), undefined, io('other', 'waits for a file lock (flock)')],
  [calls('fcntl'), undefined, io('fs', 'fcntl: a file lock, or a wait until the disk has the data', false)],
  [calls('open|openat|stat|stat64|lstat|lstat64|fstatat|fstatat64|access|faccessat|unlink|unlinkat|rename|renameat|renamex_np|renameatx_np|mkdir|mkdirat|rmdir|readlink|getattrlist|getattrlistbulk|getdirentries|getdirentries64|truncate|ftruncate'), undefined, io('fs', 'a call on a file name or a folder')],
  [calls('close|fstat|fstat64|lseek'), undefined, io('fs', 'a call on an open file, a pipe or a socket', false)],
  [calls('recvfrom|sendto|recvmsg|sendmsg|recvmsg_x|sendmsg_x|connect|connectx|accept'), undefined, io('net', 'a socket: the network, or another process on this Mac', false)],
  [calls('read|pread|readv|preadv'), undefined, io('fs', 'read of a file, a pipe or a socket', false)],
  [calls('write|pwrite|writev|pwritev'), undefined, io('fs', 'write to a file, a pipe or a socket', false)],
  [calls('kevent|kevent64|kevent_id|kevent_qos|select|poll|pselect'), undefined, io('net', 'waits for a socket, a pipe or a timer to be ready', false)],
  [/^mach_msg2?(_overwrite)?_trap$/, undefined, io('other', 'waits for a message from another process (mach_msg)', false)],
];

/** The lines of a file of the sampler, in pieces: it can be longer than the longest string. The text ends at the first zero byte, and
 *  a line with no end was cut off when the program was killed. */
function* lines(file: string) {
  const fd = openSync(file, 'r'), buf = Buffer.alloc(1 << 20); let rest = Buffer.alloc(0);
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null), z = buf.subarray(0, n).indexOf(0), part = Buffer.concat([rest, buf.subarray(0, z < 0 ? n : z)]), cut = part.lastIndexOf(10);
      if (cut >= 0) yield* part.toString('utf8', 0, cut).split('\n');
      rest = part.subarray(cut + 1);
      if (!n || z >= 0) return;
    }
  } finally { closeSync(fd); }
}

type From = { /** The program before the exec began at this time. */ first?: number; failed: boolean; /** When the process ended, if we saw it. */ over?: number };
/** Reads one file of the sampler. A text: why there is nothing to show. */
function convert(file: string, from: From): ProcessFile | string {
  const images = new Map<number, string>(), names = new Map<number, string>(), byThread = new Map<string, Raw[]>(), begun = new Map<string, number>(), ended = new Map<string, number>(), known = new Map<string, number[]>();
  let pid = 0, prog = '', startNs = 0, offset = 0, many = false, full = false; // offset: uptime ns to epoch us
  for (const l of lines(file)) {
    const c = l[0];
    if (c === 'S') {
      const [, t, until, tid, cpu, waits, rest] = l.split(' '); if (!rest) continue;
      let pcs = known.get(rest); if (!pcs) known.set(rest, pcs = rest.split('|')[0].split(',').map((x, k) => { const v = Number(BigInt('0x' + x) & 0x7fffffffffffn); return k ? v - 1 : v; }));
      const list = byThread.get(tid) ?? byThread.set(tid, []).get(tid)!; list.push({ t: +t, cpu: +cpu, waits: waits === '1', pcs });
      if (+until > +t) list.push({ t: +until, cpu: 0, waits: waits === '1', pcs });
    } else if (c === 'P') { const p = l.split(' '); startNs = +p[1]; pid = +p[2]; prog = p.slice(4).join(' '); }
    else if (c === 'E') { const p = l.split(' '); offset = +p[2] - +p[1] / 1000; }
    else if (c === 'I') { const p = l.split(' '); images.set(parseInt(p[1], 16), p.slice(2).join(' ')); }
    else if (c === 'N') { const p = l.split(' '); names.set(parseInt(p[1], 16), p[2]); }
    else if (c === 'B') { const p = l.split(' '); begun.set(p[2], +p[1]); }
    else if (c === 'X') { const p = l.split(' '); if (byThread.has(p[2])) ended.set(p[2], +p[1]); else begun.delete(p[2]); }
    else if (c === 'M') many = true; else if (c === 'F') full = true;
    else if (c === 'W') return 'the program is built for Intel, and the sampler reads only programs for Apple silicon';
  }
  if (!byThread.size) return 'the program ended before the first sample, which takes about a millisecond';
  const us = (ns: number) => Math.round(ns / 1000 + offset);

  // ---- names: the program's own images through atos, with file and line; the system's through the names that the sampler wrote ----
  const bases = [...images.keys()].sort((a, b) => a - b);
  const imageOf = (a: number) => { let lo = 0, hi = bases.length - 1, at = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (bases[m] <= a) { at = m; lo = m + 1; } else hi = m - 1; } return at < 0 ? 0 : bases[at]; };
  const system = (path: string) => /^\/usr\/lib\/|^\/System\//.test(path) || SAMPLER.test(path);
  const main = [...images].find(([, p]) => basename(p) === prog)?.[1] ?? '';
  const want = new Map<number, Set<number>>();
  for (const list of byThread.values()) for (const s of list) for (const a of s.pcs) { const b = imageOf(a); if (b && !system(images.get(b)!)) (want.get(b) ?? want.set(b, new Set()).get(b)!).add(a); }
  const named = new Map<number, { name: string; file: string; line: number }>();
  for (const [b, set] of want) {
    const addrs = [...set]; let lines: string[] = [];
    for (let i = 0; i < addrs.length; i += 2000) try { lines = lines.concat(execFileSync('atos', ['-o', images.get(b)!, '-l', '0x' + b.toString(16), ...addrs.slice(i, i + 2000).map(a => '0x' + a.toString(16))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }).split('\n').slice(0, -1)); } catch { lines.length = 0; break; }
    addrs.forEach((a, i) => { const m = /^(.+?) \(in .+?\)(?: \((.+?):(\d+)\))?/.exec(lines[i] ?? ''); if (m) named.set(a, { name: m[1], file: m[2] ?? basename(images.get(b)!), line: +(m[3] ?? 0) }); });
  }
  const frames: Frame[] = [], frameId = new Map<string, Id>(), stacks: Id[][] = [], stackId = new Map<string, Id>();
  const frame = (name: string, file: string, line: number, kind: Frame['kind']) => { const k = `${name}\t${file}\t${line}`; let i = frameId.get(k); if (i === undefined) frameId.set(k, i = frames.push({ name, file, line, kind }) - 1); return i; };
  const stackOf = (pcs: number[]) => {
    const out: Id[] = [];
    for (let k = Math.min(pcs.length, 80) - 1; k >= 0; k--) { // outermost first
      const a = pcs[k], b = imageOf(a), path = b ? images.get(b)! : '', n = named.get(a);
      const f = n ? (/^(start|_start|main\.cold)$/.test(n.name) ? -1 : frame(n.name, n.file, n.line, path === main ? 'own' : 'lib'))
        : !path || system(path) ? frame(names.get(k ? a + 1 : a) ?? (basename(path).replace(/\.dylib$/, '') || 'system'), basename(path), 0, 'sys')
        : frame(`0x${(a - b).toString(16)}`, basename(path), 0, path === main ? 'own' : 'lib'); // no symbols: stripped
      if (f >= 0 && out.at(-1) !== f) out.push(f);
    }
    const key = out.join(); let s = stackId.get(key); if (s === undefined) stackId.set(key, s = stacks.push(out) - 1); return s;
  };
  const waitOf = (s: Raw): Wait | undefined => {
    const inner: string[] = []; // the system functions at the inner end, the innermost first. After them comes the code that called them.
    for (let k = 0; k < Math.min(s.pcs.length, 6); k++) { const path = images.get(imageOf(s.pcs[k])) ?? '/usr/lib/'; if (!system(path)) break; inner.push(names.get(k ? s.pcs[k] + 1 : s.pcs[k]) ?? ''); }
    if (!inner.length) return undefined;
    if (/^__psynch_mutexwait$/.test(inner[0]) && s.pcs.slice(0, 6).some(a => SAMPLER.test(images.get(imageOf(a)) ?? ''))) return { ...io('other', 'the sampler: a fork waits until it is between two samples'), type: inner[0] };
    for (const [call, by, w] of RULES) if (call.test(inner[0]) && (!by || inner.some(n => by.test(n)))) return { ...w, type: inner[0] };
    // The kernel says that the thread waits, and no rule has the name. A new thread that has not run yet is no wait.
    const name = inner[0] || 'a system function with no name'; return s.waits && !/^_*(thread_start|start_wqthread|bsdthread)/.test(name) ? { ...io('other', `waits in ${name}`, false), type: name } : undefined;
  };

  // ---- each thread: run, wait, run, wait ----
  const order = [...byThread].sort((a, b) => a[1][0].t - b[1][0].t), threads: ProcessFile['threads'] = [], nodes: Node[] = [], runs: Run[] = [], samples: Sample[] = [];
  const mainNodes: { t: number; node: Id }[] = []; let last = -1, lastNs = 0, guessed = 0, stripped = false;
  const lives = order.map(([tid, list], th) => ({ thread: th, born: th ? begun.get(tid) ?? list[0].t - 1e6 : startNs, end: ended.get(tid) }));
  const joins: { node: Id; thread: number; by: number }[] = [], ends = new Map<number, { first: Id; node: Id }>(), used = new Set<number>();
  /** A wait for a thread to end, as the threads that ended in it. Which one it was is read from the times: the thread that ended nearest
   *  to the end of the wait, of those that the sampler saw end. Joins in a loop look like one wait. So before that thread began, the wait was for an earlier one. */
  const joined = (thread: number, from: number, to: number) => {
    const parts: { from: number; to: number; by: number }[] = [];
    for (let t = to, slack = 5e6; t > from; slack = 1e6) {
      const near = lives.filter(l => l.end !== undefined && l.thread !== thread && !used.has(l.thread) && l.born < t && l.end >= from && l.end <= t + slack).sort((a, b) => Math.abs(a.end! - t) - Math.abs(b.end! - t))[0];
      if (near) used.add(near.thread);
      const a = near ? Math.max(from, near.born) : from; parts.unshift({ from: a, to: near && t === to ? Math.max(t, near.end!) : t, by: near?.thread ?? -1 }); t = a; // the last sample of the wait can come before its end
    }
    return parts;
  };
  order.forEach(([, list], th) => {
    threads.push({ name: th ? `thread ${th + 1}` : basename(prog) || 'main', pid, runtime: 'native', loop: th === 0 });
    const born = lives[th].born, lastT = Math.max(list.at(-1)!.t, lives[th].end ?? 0);
    // The step of the main thread that ran when this thread began made it.
    const maker = th ? mainNodes.findLast(m => m.t <= born)?.node ?? 0 : -1;
    let cur = nodes.push({ kind: th ? 'immediate' : 'entry', type: th ? 'thread start' : 'program start', init: us(born), creator: maker, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }) - 1, runFrom = born, prev = born;
    const first = cur; if (th === 0) mainNodes.push({ t: born, node: cur });
    let open: { from: number; to: number; w: Wait; key: string; stack: Id } | undefined;
    const close = () => {
      if (!open) return; const o = open; open = undefined; o.from = Math.max(o.from, runFrom); if (o.to <= o.from) return; // a wait before it went on to the end of a thread
      if (!o.w.sure) guessed++;
      const detail = o.w.sure ? o.w.detail : `${o.w.detail} [inferred]`;
      for (const p of o.w.detail === JOIN ? joined(th, o.from, o.to) : [{ from: o.from, to: o.to, by: -1 }]) {
        runs.push({ node: cur, thread: th, t0: us(runFrom), t1: Math.max(us(runFrom), us(p.from)), turn: 0 });
        cur = nodes.push({ kind: o.w.kind, type: o.w.type, init: us(p.from), creator: cur, trigger: -1, root: 0, stack: o.stack, settled: -1, settler: -1, delay: o.w.kind === 'timer' ? us(p.to) - us(p.from) : -1, ...(o.w.io ? { io: { kind: o.w.io, detail, done: us(p.to) } } : {}) }) - 1;
        runFrom = Math.max(runFrom, p.to); if (th === 0) mainNodes.push({ t: p.from, node: cur });
        if (p.by >= 0) joins.push({ node: cur, thread: th, by: p.by });
      }
    };
    for (const s of list) {
      const dt = Math.max(s.t - prev, 1), w = s.cpu * 1000 < dt * 0.5 ? waitOf(s) : undefined, stack = stackOf(s.pcs);
      if (s.cpu > 0) samples.push({ thread: th, t: us(s.t), us: s.cpu, stack });
      if (w) { const key = `${w.type}|${stack}`; if (open && open.key === key) open.to = s.t; else { close(); open = { from: prev, to: s.t, w, key, stack }; } }
      else close();
      prev = s.t;
    }
    close();
    runs.push({ node: cur, thread: th, t0: us(runFrom), t1: Math.max(us(runFrom), us(lastT)), turn: 0 });
    if (th === 0) { last = cur; lastNs = Math.max(lastT, runFrom); } else ends.set(th, { first, node: cur });
  });
  // A wait for a thread to end is over because of what that thread did last, so the path goes on through it.
  for (const j of joins) {
    const e = ends.get(j.by), n = nodes[j.node]; if (!e) continue;
    // The two threads are sampled a moment apart. The other thread ended before the code after the wait began, so its last run ends there.
    const at = runs.find(r => r.node === j.node)!.t0, lastRun = runs.findLast(r => r.node === e.node)!, en = nodes[e.node];
    if (en.init >= at) continue; if (en.io?.done && en.io.done >= at) en.io.done = at - 1;
    lastRun.t1 = Math.min(lastRun.t1, at - 1); lastRun.t0 = Math.min(lastRun.t0, lastRun.t1);
    const wait = nodes.push({ kind: 'reaction', type: 'thread end', init: n.init, creator: n.creator, trigger: -1, root: 0, stack: n.stack, settled: at, settler: e.node, delay: -1 }) - 1;
    // The first sample of a new thread can come a moment after the wait for it began. The code before the wait made the thread.
    for (const x of ends.values()) if (nodes[x.first].creator === j.node) nodes[x.first].creator = n.creator;
    nodes[j.node] = { ...n, kind: 'reaction', type: 'pthread_join [inferred]', trigger: wait, io: undefined }; guessed++;
  }
  // Main can end first, with pthread_exit. Then the program ends with its last thread.
  if (lives[0].end !== undefined) for (const [th, e] of ends) { const t = lives[th].end ?? order[th][1].at(-1)!.t; if (t > lastNs) { lastNs = t; last = e.node; } }
  for (const f of frames) if (f.name.startsWith('0x')) { stripped = true; break; }
  const begin = us(from.first ?? startNs), stop = full && from.over ? from.over : us(lastNs), gaps: string[] = ['A native program: waits are seen each millisecond, so a shorter wait is missing, and nothing says who ended a wait.'];
  if (from.first) gaps.push(`The program replaced itself with ${basename(prog)} (exec) after ${Math.round((startNs - from.first) / 1e6)} ms. What it did before that is not shown.`);
  if (many) gaps.push('More than 1,024 threads lived at one time. Some of them were not sampled, so their waits and their CPU are missing.');
  if (full) gaps.push(`The file of the sampler was full after ${Math.round((lastNs - startNs) / 1e9)} s. What the program did after that is not shown.`);
  if (guessed) gaps.push(`${guessed} waits carry the tag [inferred]: the name of the system function does not decide what it waited for, or the thread that ended a wait is read from the times.`);
  if (stripped) gaps.push('The program has no symbols (stripped), so its own functions show as addresses.');
  return { pid, argv: [prog], start: begin, end: stop, gaps, parents: {}, threads, roots: [{ kind: 'command', name: basename(prog) || 'command', t0: begin, t1: stop, first: 0, last, failed: from.failed, attrs: {}, parent: -1 }],
    nodes, runs, resources: [], holds: [], pauses: [], spans: [], frames, stacks, samples, memory: [], allocs: [] };
}

/** After the program ended: writes proc-<pid>.json for each process that the sampler was in and that has no recorder of its own.
 *  A program that refused the library still gets a file, with its length and the reason, so that the recording can be read. */
export function nativeDone(out: string, p: { pid: number; cmd: string[]; start: number; end: number; /** It ended with an error. */ bad: boolean; /** Why there is no sampler. */ failed?: string }) {
  const dir = folder(out), last = new Map<number, number>(), has = (pid: number) => existsSync(join(out, `proc-${pid}.json`));
  let made = 0, why = p.failed ?? 'the program did not load the recorder. A program that Apple signs, one with the hardened runtime, and one that starts through a shell or /usr/bin/env all drop it';
  for (const f of existsSync(dir) ? readdirSync(dir) : []) { const m = FILE.exec(f); if (m) last.set(+m[1], Math.max(last.get(+m[1]) ?? 0, +(m[2] ?? 0))); }
  for (const [pid, n] of last) {
    if (has(pid)) continue; // Node and Python have their own recorder
    const path = (k: number) => join(dir, k ? `${pid}-${k}.txt` : `${pid}.txt`); let file: ProcessFile | string;
    try {
      let first: number | undefined; if (n) for (const l of lines(path(0))) if (l[0] === 'P') { first = +l.split(' ')[1]; break; }
      file = convert(path(n), { first, failed: pid === p.pid && p.bad, over: pid === p.pid ? p.end : undefined });
      if (typeof file !== 'string') writeFileSync(join(out, `proc-${pid}.json`), JSON.stringify(file));
    } catch (e) { file = `the file of the sampler could not be read (${(e as Error).message})`; }
    if (typeof file !== 'string') made++; else if (pid === p.pid) why = file;
  }
  // Each file has a size of up to 4 GB with few blocks, which a copy of the folder could write in full. To unlink one is safe while a program still writes to it; to shorten it is not.
  rmSync(dir, { recursive: true, force: true });
  if (made || readdirSync(out).some(f => /^proc-.*\.json$/.test(f))) return; // a recording is there
  const file: ProcessFile = { pid: p.pid, argv: p.cmd, start: p.start, end: p.end, gaps: [`Native detail is missing: ${why}. Only the length of the run is known.`], parents: {}, threads: [{ name: basename(p.cmd[0]), pid: p.pid, runtime: 'native', loop: true }],
    roots: [{ kind: 'command', name: basename(p.cmd[0]), t0: p.start, t1: p.end, first: 0, last: 0, failed: p.bad, attrs: {}, parent: -1 }],
    // One run at the start and no more: the rest of the time has no known cause, which is the truth.
    nodes: [{ kind: 'entry', type: 'program start', init: p.start, creator: -1, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }], runs: [{ node: 0, thread: 0, t0: p.start, t1: p.start, turn: 0 }],
    resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], memory: [], allocs: [] };
  writeFileSync(join(out, `proc-${p.pid}.json`), JSON.stringify(file));
}
