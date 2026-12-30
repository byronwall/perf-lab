/** A native program (C, C++, Rust, Swift, Go): `why --native` loads record/native/sampler.c into it, and this file turns what the
 *  sampler wrote into a ProcessFile, so that the engine and the page read it as any other recording.
 *
 *  The sampler takes the stack of every thread each millisecond, also of a thread that waits. A stretch of samples with no CPU, in
 *  a system function that waits, is one wait: an I/O step that begins when the stretch begins and whose callback is the code after it.
 *  So each thread is a chain: run, wait, run, wait. A native thread has no async steps. Who ended a wait comes from the wake-ups that the
 *  sampler records: the call to the kernel that woke the thread has the same key as the call that waited. A wait for a thread to end is over when that thread ends.
 *  What a wait is comes from the name of the system function. Where that name does not decide it (a `read` can be a file, a pipe or
 *  a socket), the detail carries the tag `inferred`. */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { wrote } from './load.ts';
import { GUESS, NEW_MEMORY, TO_RECORD, type Frame, type Id, type IoKind, type Node, type ProcessFile, type Run, type Sample, type Us } from './recording.ts';

const NATIVE = resolve(import.meta.dirname, '../record/native'), SAMPLER = /\/native-sampler-\w+\.dylib$/;

/** Builds a C file once, with the compiler of the Mac. Two versions of perfly can share one Mac, so the name says which source it is. A rename puts it there whole. */
function built(source: string, name: string, args: string[]) {
  const from = join(NATIVE, source), to = join(homedir(), `.cache/perfly/${name.replace('#', createHash('sha256').update(readFileSync(from)).digest('hex').slice(0, 12))}`);
  if (existsSync(to)) return to;
  mkdirSync(join(to, '..'), { recursive: true });
  execFileSync('cc', ['-O2', ...args, '-o', `${to}.${process.pid}`, from], { stdio: ['ignore', 'ignore', 'pipe'] });
  renameSync(`${to}.${process.pid}`, to); return to;
}

/** The text of one process, or of one program of it: a part of an open file. */
export type Text = { fd: number; at: number };
/** `end`: after the program ended, the texts in the order in which their programs began. A second call gives the same. `close` comes last. */
export type Sampler = { env: NodeJS.ProcessEnv; end: () => Promise<{ texts: Text[]; /** Why some are missing. */ failed?: string }>; close: () => void };

/** The environment that loads the sampler, or why it cannot. While the program runs, the samples are in shared memory, which no search of files finds.
 *  Then the keeper (record/native/keeper.c) writes them to a file in `out` that has had no name since before the program began. So nothing is left when we are killed. */
export async function nativeEnv(out: string): Promise<Sampler | { failed: string }> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return { failed: 'the native recorder needs macOS on Apple silicon' };
  let lib, keeper; try {
    lib = built('sampler.c', 'native-sampler-#.dylib', ['-dynamiclib', '-arch', 'arm64', '-arch', 'x86_64']); keeper = built('keeper.c', 'native-keeper-#', []);
  } catch (e) { return { failed: `the sampler did not build (${String((e as Error).message).split('\n')[0]}). It needs the command line tools: xcode-select --install` }; }
  const name = `/perfly-${randomBytes(6).toString('hex')}`; let fd = -1, k: ChildProcess, said = '', wrong = '', over: Promise<void>;
  try {
    const file = join(out, name); fd = openSync(file, 'wx+', 0o600); unlinkSync(file);
    // Three pairs of streams and one more. We look first, because Node loses a descriptor when a spawn fails for want of them.
    const room: number[] = []; try { while (room.length < 7) room.push(openSync('/dev/null', 'r')); } catch { throw new Error('too few files can be open at one time'); } finally { room.forEach(f => closeSync(f)); }
    // Its own session: Ctrl-C is for the program, and the keeper ends when its input does.
    k = spawn(keeper, [name], { stdio: ['pipe', 'pipe', 'pipe', fd], detached: true });
    over = new Promise<void>(ok => { k.once('close', () => ok()); k.once('error', e => { wrong += e.message; ok(); }); });
    // A process that did not start can have no streams, and its error comes later.
    k.stdin?.on('error', () => {}); k.stderr?.on('data', d => wrong += d);
    await Promise.race([over, new Promise<void>(ok => k.stdout?.on('data', d => { said += d; ok(); }))]);
    if (!said) throw new Error(wrong.trim() || 'the keeper ended');
  } catch (e) { if (fd >= 0) closeSync(fd); return { failed: `the samples cannot be kept (${(e as Error).message})` }; }
  const ended = over.then(() => {
    const failed = k.exitCode === 0 ? undefined : `samples are lost, because ${wrong.trim() || 'the process that keeps them was stopped'}`; if (failed) console.error(`perfly: ${failed}`);
    return { texts: said.split('\n').slice(1, -1).map(at => ({ fd, at: +at })), failed };
  });
  return { env: { DYLD_INSERT_LIBRARIES: [lib, process.env.DYLD_INSERT_LIBRARIES].filter(Boolean).join(':'), PERFLY_SAMPLES: name }, close: () => closeSync(fd),
    end: () => { k.stdin!.end(); return ended; } };
}

type Raw = { t: number; cpu: number; /** The part of `cpu` in the kernel. */ kernel?: number; waits: boolean; pcs: number[]; /** The registers x0 and x1, and when they were first seen so. */ x0: number; x1: number; since: number; /** The first sample of a wait that a thread can end. */ part?: boolean;
  /** What it waits for. Set before the threads are read as chains. */ w?: Wait;
  /** No sample: the thread ran at this time, because it did something that another thread went on after. */ ran?: true };
/** Thread `tid` woke another one at `t`, or asked for one. For the kinds, see `Wake-ups` in the sampler. */
type Wake = { t: number; tid: string; key: number; kind: string };
/** A thread that is woken goes on within this time, in ns. When the last wake-up is older, the wait ended for another reason, such as its time limit. */
const SOON = 5e6;
/** What a wait is. `sure`: the name of the system function decides it. */
type Wait = { kind: Node['kind']; io?: IoKind; type: string; detail: string; sure: boolean; /** The thread whose end it waits for. */ by?: number; /** What ended it. */ wake?: Wake; /** A thread of the pool that got work for which no thread of the program asked in that time: the kernel gave it, for an event from outside. */ outside?: boolean };
type Rule = [call: RegExp, by: RegExp | undefined, wait: Omit<Wait, 'type'>];
const JOIN = 'waits for another thread to end (pthread_join)';
const io = (io: IoKind, detail: string, sure = true): Omit<Wait, 'type'> => ({ kind: 'io', io, detail, sure });
/** The names of system calls, whole: a function of the program can be called send_report. */
const calls = (names: string) => new RegExp(`^_{0,2}(${names})(_nocancel)?$`);
/** A thread of the pool that has no work is in this call. On a busy Mac the kernel says for tens of milliseconds that it runs, and it uses no CPU. */
const POOL_IDLE = calls('workq_kernreturn');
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
  [calls('workq_kernreturn'), undefined, io('other', 'waits for work: this thread of the pool has none', false)],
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

/** The lines of a text of the sampler, in pieces: it can be longer than the longest string. The text ends at the first zero byte, and
 *  a line with no end was cut off when the program was killed. */
function* lines({ fd, at }: Text) {
  const buf = Buffer.alloc(1 << 20); let rest = Buffer.alloc(0);
  for (;;) {
    const n = readSync(fd, buf, 0, buf.length, at), z = buf.subarray(0, n).indexOf(0), part = Buffer.concat([rest, buf.subarray(0, z < 0 ? n : z)]), cut = part.lastIndexOf(10);
    if (cut >= 0) yield* part.toString('utf8', 0, cut).split('\n');
    rest = part.subarray(cut + 1); at += n;
    if (!n || z >= 0) return;
  }
}

type From = { /** The program before the exec began at this time. */ first?: number; failed: boolean; /** Not the command itself but a process that it started. */ child: boolean; /** When the process ended, if we saw it. */ over?: number };
type Life = { /** The thread that made it. */ maker?: string; thread: number; at: number; made: number; born: number; end?: number };
/** Reads one text of the sampler. A string: why there is nothing to show. */
function convert(text: Text, from: From): ProcessFile | string {
  const images = new Map<number, string>(), names = new Map<number, string>(), byThread = new Map<string, Raw[]>(), lives = new Map<string, Life>(), made = new Map<string, { t: number; tid: string }>(), wakes: Wake[] = [], known = new Map<string, number[]>();
  const gone: string[] = []; let first = '', over: { t: number; tid: string } | undefined, pid = 0, prog = '', startNs = 0, offset = 0, many = false, full = false; // offset: uptime ns to epoch us
  for (const l of lines(text)) {
    const c = l[0];
    if (c === 'S') {
      const [, t, until, tid, cpu, waits, x0, x1, rest] = l.split(' '); if (!rest) continue;
      let pcs = known.get(rest); if (!pcs) known.set(rest, pcs = rest.split('|')[0].split(',').map((x, k) => { const v = Number(BigInt('0x' + x) & 0x7fffffffffffn); return k ? v - 1 : v; }));
      const list = byThread.get(tid) ?? byThread.set(tid, []).get(tid)!; const s = { waits: waits === '1', pcs, x0: parseInt(x0, 16), x1: parseInt(x1, 16), since: +t }; const [all, kernel] = cpu.split('/'); list.push({ ...s, t: +t, cpu: +all, kernel: +(kernel ?? 0) });
      if (+until > +t) list.push({ ...s, t: +until, cpu: 0 });
    } else if (c === 'P') { const p = l.split(' '); startNs = +p[1]; pid = +p[2]; prog = p.slice(4).join(' '); }
    else if (c === 'E') { const p = l.split(' '); offset = +p[2] - +p[1] / 1000; }
    else if (c === 'I') { const p = l.split(' '); images.set(parseInt(p[1], 16), p.slice(2).join(' ')); }
    else if (c === 'N') { const p = l.split(' '); names.set(parseInt(p[1], 16), p[2]); }
    else if (c === 'T') { const p = l.split(' '); first = p[1]; lives.set(first, { thread: -1, at: parseInt(p[2], 16), made: startNs, born: startNs }); byThread.set(first, []); }
    else if (c === 'A') { const p = l.split(' '); made.set(p[2], { t: +p[1], tid: p[3] }); }
    else if (c === 'K') { const p = l.split(' '); wakes.push({ t: +p[1], tid: p[2], key: parseInt(p[3], 16), kind: p[4] }); }
    else if (c === 'Q') { const p = l.split(' '); over = { t: +p[1], tid: p[2] }; }
    else if (c === 'B') { const p = l.split(' '), m = made.get(p[3]); lives.set(p[2], { thread: -1, at: parseInt(p[3], 16), made: m?.t ?? +p[1], maker: m?.tid, born: +p[1] }); made.delete(p[3]); }
    else if (c === 'X') {
      const p = l.split(' '), e = lives.get(p[2]); if (!e) continue; e.end = +p[1];
      // Its first sample can come after this line, since the sampler writes at the end of a tick. A thread with none is dropped a while later.
      if (!byThread.has(p[2]) && gone.push(p[2]) > 20_000) for (const g of gone.splice(0, 10_000)) if (!byThread.has(g)) lives.delete(g);
    }
    else if (c === 'M') many = true; else if (c === 'F') full = true;
    else if (c === 'W') return 'the sampler was in a program for Intel, and it reads only programs for Apple silicon';
  }
  if (!startNs) return 'the sampler wrote nothing';
  if (![...byThread.values()].some(l => l.length)) return 'the sampler has no sample of it. The first one comes after about a millisecond';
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
  const stackOf = (pcs: number[], memory = false) => {
    const out: Id[] = [];
    for (let k = Math.min(pcs.length, 80) - 1; k >= 0; k--) { // outermost first
      const a = pcs[k], b = imageOf(a), path = b ? images.get(b)! : '', n = named.get(a);
      const f = n ? (/^(start|_start|main\.cold)$/.test(n.name) ? -1 : frame(n.name, n.file, n.line, path === main ? 'own' : 'lib'))
        : !path || system(path) ? frame(names.get(k ? a + 1 : a) ?? (basename(path).replace(/\.dylib$/, '') || 'system'), basename(path), 0, 'sys')
        : frame(`0x${(a - b).toString(16)}`, basename(path), 0, path === main ? 'own' : 'lib'); // no symbols: stripped
      if (f >= 0 && out.at(-1) !== f) out.push(f);
    }
    if (memory) out.push(frame(NEW_MEMORY, '', 0, 'sys'));
    const key = out.join(); let s = stackId.get(key); if (s === undefined) stackId.set(key, s = stacks.push(out) - 1); return s;
  };
  const waitOf = (s: Raw): Wait | undefined => {
    const inner: string[] = []; // the system functions at the inner end, the innermost first. After them comes the code that called them.
    for (let k = 0; k < Math.min(s.pcs.length, 6); k++) { const path = images.get(imageOf(s.pcs[k])) ?? '/usr/lib/'; if (!system(path)) break; inner.push(names.get(k ? s.pcs[k] + 1 : s.pcs[k]) ?? ''); }
    if (!inner.length) return undefined;
    if (/^__psynch_mutexwait$/.test(inner[0]) && s.pcs.slice(0, 6).some(a => SAMPLER.test(images.get(imageOf(a)) ?? ''))) return { ...io('other', 'the sampler: a fork waits until it is between two samples'), type: inner[0] };
    for (const [call, by, w] of RULES) if (call.test(inner[0]) && (!by || inner.some(n => by.test(n)))) return { ...w, type: inner[0] };
    // The kernel says that the thread waits, and no rule has the name. A new thread that has not run yet is no wait.
    const name = inner[0] || 'a system function with no name'; return (s.waits || POOL_IDLE.test(name)) && !/^_*(thread_start|start_wqthread|bsdthread)/.test(name) ? { ...io('other', `waits in ${name}`, false), type: name } : undefined;
  };

  // ---- who ended each wait ----
  wakes.sort((a, b) => a.t - b.t);
  const byKey = new Map<string, Wake[]>(), back = new Map<string, Wake[]>(), ran = new Map<string, Set<number>>(), put = (k: string, w: Wake) => { const l = byKey.get(k); if (l) l.push(w); else byKey.set(k, [w]); };
  for (const w of wakes) { if (w.kind !== 'q' && w.kind !== 'm') put(`${w.key}`, w); if (w.kind === 'q') put('thread', w); if (w.kind === 'r') (back.get(w.tid) ?? back.set(w.tid, []).get(w.tid)!).push(w); if (w.kind === 'm') put('main queue', w); }
  type Part = { tid: string; from: number; seen: number; to: number; samples: Raw[]; wake?: Wake; /** Nobody can have ended it: its time limit did. */ alone?: boolean; outside?: boolean };
  const parts = new Map<string, Part[]>();
  /** The wake-up that ended a wait, among those with its key by other threads, from a little before the wait was last seen up to the time at which it was over.
   *  A thread that waits alone is woken by the first one. So is the main thread by a message to its queue, and a serial queue gets its thread for the first request after it gave the last one back.
   *  With more waiters, or for any thread of the pool, it is known only when one thread sent them all, and as many as waits ended then, or when it woke all. Else nobody knows, and the wait stays a wait. */
  const wakeOf = (key: string, tid: string, from: number, seen: number, to: number, pool = false) => {
    const l = byKey.get(key) ?? [], after = Math.max(from, seen - SOON), c: Wake[] = []; let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m].t <= after) lo = m + 1; else hi = m; }
    for (; lo < l.length && l[lo].t <= to; lo++) if (pool && l[lo].kind === 'r') c.length = 0; else if (l[lo].tid !== tid) c.push(l[lo]);
    if (!c.length) return null;
    let alone = key === 'main queue' || (pool && key !== 'thread'), ended = 0;
    if (!alone && !pool) {
      const ps = parts.get(key)!; alone = true; lo = 0; hi = ps.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ps[m].to <= after) lo = m + 1; else hi = m; }
      for (; lo < ps.length; lo++) if (ps[lo].tid !== tid) { if (ps[lo].from < to) alone = false; if (ps[lo].seen < to && ps[lo].to !== Infinity) ended++; if (ps[lo].to > to + 1e8 && !alone) break; }
    }
    const same = pool && !alone && c.some(x => x.tid !== c[0].tid) ? c.filter(x => x.tid === elder(x.tid, after)) : c, w = alone ? c[0] : same.at(-1) ?? c.at(-1)!;
    return byThread.get(w.tid)?.length && (alone || (c.every(x => x.tid === w.tid || (pool && elder(x.tid, after) === elder(w.tid, after))) && (pool || c.length > ended || c.some(x => x.kind === 'b')))) ? w : undefined;
  };
  /** A thread that is that new has done nothing yet, so it stands for the one that made it. */
  const elder = (tid: string, after: number): string => { for (let k = 0; k < 100 && (lives.get(tid)?.born ?? 0) > after; k++) { const by = makers.get(tid)?.tid; if (!by) break; tid = by; } return tid; };
  const makers = new Map<string, Wake | undefined>(), /** New threads of the pool that no thread asked for: the kernel made them for an event. */ unasked = new Set<string>();
  /** What a thread of the pool that got work waited for. The thread of a serial queue gives the id of the queue back when it is done, so that queue asked for it. Else it is any request for a thread. */
  const poolKey = (tid: string, from: number, until: number, to: number): [key: string, to: number] => { const l = back.get(tid) ?? []; let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m].t <= from) lo = m + 1; else hi = m; } const w = l[lo]; return w?.t <= until ? [`${w.key}`, Math.min(to, w.t - 1)] : ['thread', to]; };
  /** That thread ran at that time, also when no sample shows it. */
  const didRun = (tid: string, t: number) => { (ran.get(tid) ?? ran.set(tid, new Set()).get(tid)!).add(t); };
  const keyOf = (s: Raw) => /^_*(psynch_|semaphore_|kevent_id)/.test(s.w!.type) ? `${s.x0}` : ULOCK.test(s.w!.type) ? `${s.x1}` : /^_*workq_kernreturn$/.test(s.w!.type) ? 'thread'
    : /^mach_msg/.test(s.w!.type) && s.pcs.slice(0, 6).some((a, k) => /^__CFRunLoop/.test(names.get(k ? a + 1 : a) ?? '')) ? 'main queue' : '';
  for (const [tid, list] of byThread) {
    let prev = lives.get(tid)?.born ?? (list[0]?.t ?? 0) - 1e6;
    list.forEach(s => { const dt = Math.max(s.t - prev, 1); if (s.cpu * 1000 < dt * 0.5) s.w = waitOf(s); prev = s.t; });
    // A wait that another thread can end is over when the thread ran, if only for microseconds: a thread that waits uses no CPU.
    for (let i = 0; i < list.length; i++) {
      const key = list[i].w ? keyOf(list[i]) : ''; if (!key || (key === 'main queue' && tid !== first)) continue;
      const from = i ? list[i - 1].t : lives.get(tid)?.born ?? -Infinity; let e = i; while (list[e + 1]?.w && !list[e + 1].cpu && keyOf(list[e + 1]) === key && list[e + 1].w!.type === list[i].w!.type) e++;
      const p = { tid, from, seen: list[e].t, to: list[e + 1]?.t ?? lives.get(tid)?.end ?? (over?.tid === tid ? over.t : Infinity), samples: list.slice(i, e + 1) }, l = parts.get(key); if (l) l.push(p); else parts.set(key, [p]);
      i = e;
    }
  }
  for (const l of parts.values()) l.sort((a, b) => a.to - b.to);
  const own = new Map<string, number[]>(); for (const w of wakes) (own.get(w.tid) ?? own.set(w.tid, []).get(w.tid)!).push(w.t);
  /** When a thread first made a call that we record, after a time. */
  const firstOwn = (tid: string, after: number) => { const l = own.get(tid) ?? []; let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m] <= after) lo = m + 1; else hi = m; } return l[lo] ?? Infinity; };
  const lastOwn = (tid: string, upTo: number) => { const l = own.get(tid) ?? []; let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m] <= upTo) lo = m + 1; else hi = m; } return l[lo - 1] ?? -Infinity; };
  // For each wait of a thread of the pool: when its next one was last seen.
  const l2 = new Map<Part, number>(), later = new Map<string, Part>(); for (const p of [...parts.get('thread') ?? []].reverse()) { const n = later.get(p.tid); if (n) l2.set(p, n.seen); later.set(p.tid, p); }
  // A thread of a pool is made by the kernel, soon after a thread asked for one. It says itself that it was made.
  for (const tid of [...byThread.keys()].filter(t => t !== first && lives.has(t)).sort((a, b) => lives.get(a)!.born - lives.get(b)!.born)) {
    const l = lives.get(tid)!, w = l.maker && l.maker !== tid ? { t: l.made, tid: l.maker, key: 0, kind: 'a' } : wakeOf(poolKey(tid, l.born, later.get(tid)?.seen ?? Infinity, l.born)[0], tid, l.born - SOON, l.born, l.born, true);
    if (w === null) unasked.add(tid);
    makers.set(tid, w ?? undefined); if (w) didRun(w.tid, w.t);
  }
  for (const [key, l] of parts) for (const p of l) {
    const pool = key === 'thread', next = pool ? l2.get(p) ?? Infinity : 0;
    // A thread that makes a call of its own runs. So the wait began after its last call, and it was woken before its next one: a wake-up outside that time is not the cause.
    const [k, end] = pool ? poolKey(p.tid, p.seen, next, p.to) : [key, p.to], to = Math.min(end, firstOwn(p.tid, p.seen) - 1), from = Math.max(p.from, lastOwn(p.tid, p.samples[0].t)), first = p.to === Infinity ? undefined : wakeOf(k, p.tid, from, p.seen, to, pool),
      // It gave a queue back, and no request for that queue came before it ran: it was woken for other work, and took the queue then.
      wake = first === null && pool && k !== 'thread' ? wakeOf('thread', p.tid, from, p.seen, to, true) : first;
    p.wake = wake ?? undefined; p.alone = wake === null && p.to !== Infinity; p.outside = pool && p.alone; if (wake) didRun(wake.tid, wake.t);
  }
  // A loop that waits with a time limit and looks again is one wait, up to the wake-up that comes at last.
  const next = new Map<Raw, Part>(); for (const l of parts.values()) for (const p of l) next.set(p.samples[0], p);
  for (const list of byThread.values()) {
    let after: Part | undefined; // the part that begins at list[i + 1]
    for (let i = list.length - 1; i >= 0; i--) {
      const p = next.get(list[i]); if (!p) continue;
      const n = list[i + p.samples.length], q = n && after?.samples[0] === n ? after : undefined, one = p.alone && !p.outside && q && n.pcs === p.samples[0].pcs && n.w!.type === p.samples[0].w!.type;
      if (one) { p.wake = q!.wake; n.part = false; } // not a thread of the pool: one that used CPU did the work that the kernel gave it
      p.samples.forEach((s, k) => { s.w = { ...s.w!, wake: p.wake, outside: p.outside }; s.part = k === 0; }); after = p;
    }
  }
  if (over && !byThread.get(over.tid)?.length) over = undefined; if (over) didRun(over.tid, over.t);
  for (const [tid, at] of ran) { const list = byThread.get(tid); if (list?.length) byThread.set(tid, [...list, ...[...at].map((t): Raw => ({ t, cpu: 0, waits: false, pcs: [], x0: 0, x1: 0, since: t, ran: true }))].sort((a, b) => a.t - b.t)); }

  // ---- each thread: run, wait, run, wait ----
  const order = [...byThread].sort((a, b) => +(b[0] === first) - +(a[0] === first) || a[1][0].t - b[1][0].t), threads: ProcessFile['threads'] = [], nodes: Node[] = [], runs: Run[] = [], samples: Sample[] = [];
  const mainNodes: { t: number; node: Id }[] = []; let last = -1, lastNs = 0, guessed = 0, outside = 0, several = 0, stripped = false;
  const life = order.map(([tid, list], thread): Life => Object.assign(lives.get(tid) ?? { at: 0, made: list[0].t, born: list[0].t - 1e6 }, { thread }));
  const given = new Set<Id>(), loopWait = new Set<Id>(), joins: { node: Id; thread: number; by: number }[] = [], woken: { node: Id; wake: Wake }[] = [], ends = new Map<number, { first: Id; node: Id }>(), all = [...lives.values()].filter(l => l.at).sort((a, b) => a.at - b.at || a.made - b.made);
  /** The thread that a pthread_join waits for: x1 points into its pthread. A later thread can get the same address, so it is the last one made before the wait. */
  const joined = (s: Raw) => { const at = all.findLast(l => l.at <= s.x1 && s.x1 < l.at + 4096 && l.made <= s.since); return at && at.thread >= 0 ? at.thread : undefined; };
  order.forEach(([tid, list], th) => {
    threads.push({ name: th ? `thread ${th + 1}` : basename(prog) || 'main', pid, runtime: 'native', loop: th === 0, ...(th && (!lives.get(tid)?.maker || lives.get(tid)?.maker === tid) ? { pool: true as const } : {}) });
    const born = life[th].born, lastT = Math.max(list.at(-1)?.t ?? born, life[th].end ?? 0);
    // The step of the main thread that ran when this thread began made it.
    const maker = th ? mainNodes.findLast(m => m.t <= born)?.node ?? 0 : -1;
    let cur = nodes.push({ kind: th ? 'immediate' : 'entry', type: th ? 'thread start' : 'program start', init: us(born), creator: maker, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }) - 1, runFrom = born, prev = born;
    const first = cur; if (th === 0) mainNodes.push({ t: born, node: cur });
    let open: { from: number; to: number; w: Wait; key: string; stack: Id; part?: boolean; /** The last sample has CPU: the thread wakes up, or looks and sleeps again. */ up?: boolean; /** It slept on after it used CPU, so it is more than one sleep. */ again?: boolean; loop: boolean } | undefined; const slept = new Map<Id, Id[]>();
    const close = (next = Infinity) => {
      if (!open) return; const o = open, e = o.w.by === undefined ? undefined : life[o.w.by].end; open = undefined;
      // The wait for a thread is over when that thread ends, which can be after the last sample of the wait. One that went on for longer than this wait, or than the thread that waited, ended nothing: a signal or a cancel did.
      const wake = o.w.wake && o.w.wake.t <= next ? o.w.wake : undefined; if (wake) o.to = Math.max(o.to, wake.t);
      const by = e !== undefined && e >= o.from && e <= Math.min(next + 1e6, life[th].end ?? Infinity) ? o.w.by : undefined; if (by !== undefined) o.to = Math.max(o.to, e!);
      o.from = Math.max(o.from, runFrom);
      if (o.to <= o.from) { if (!o.part) return; o.to = o.from + 1000; } // The wait before it went on to the end of a thread. A wait that another thread ended was there, also when only one sample saw it.
      if (!o.w.sure) guessed++;
      const detail = o.w.sure ? o.w.detail : `${o.w.detail} [inferred]`;
      runs.push({ node: cur, thread: th, t0: us(runFrom), t1: Math.max(us(runFrom), us(o.from)), turn: 0 });
      cur = nodes.push({ kind: o.w.kind, type: o.w.kind === 'timer' && !o.w.sure ? detail : o.w.type, init: us(o.from), creator: cur, trigger: -1, root: 0, stack: o.stack, settled: -1, settler: -1, delay: o.w.kind === 'timer' ? us(o.to) - us(o.from) : -1, ...(o.w.io ? { io: { kind: o.w.io, detail, done: us(o.to) } } : {}) }) - 1;
      runFrom = o.to; if (th === 0) mainNodes.push({ t: o.from, node: cur });
      if (o.w.kind === 'timer') { const l = slept.get(o.stack) ?? slept.set(o.stack, []).get(o.stack)!; l.push(cur); if (o.again) l.push(cur); }
      if (o.loop && !wake) loopWait.add(cur);
      if (by !== undefined) joins.push({ node: cur, thread: th, by }); else if (wake) woken.push({ node: cur, wake });
      // No thread asked for this thread in that time, so the kernel gave it the work: a message from another process, a timer or a descriptor. Nothing says who had asked for that.
      // Such a thread mostly serves one source, and what it does with one event asks for the next. So the work it did before stays the cause, as a guess: GUESS says so to the engine.
      else if (o.w.outside && o.w.io && next < Infinity) { // a thread that still waits at its end got no work
        nodes[cur].io!.detail = `gets work that no thread of the program gave, such as a message from another process or a timer: ${GUESS}`; outside++; given.add(cur); }
      // One of several threads that asked gave it this work, and nothing says which.
      else if (/^_*workq_kernreturn$/.test(o.w.type) && next < Infinity) { if (o.w.io) { nodes[cur].io!.detail = `gets work from one of several threads that asked: ${GUESS}`; several++; } else nodes[cur].creator = -1; }
    };
    for (const s of list) {
      if (s.ran) { close(s.t); prev = s.t; continue; }
      const w = s.w, stack = stackOf(s.pcs); if (w?.detail === JOIN) w.by = joined(s);
      if (s.cpu > 0) samples.push({ thread: th, t: us(s.t), us: s.cpu, stack: !w && s.kernel! > 0.5 * s.cpu && basename(images.get(imageOf(s.pcs[0])) ?? '') !== 'libsystem_kernel.dylib' ? stackOf(s.pcs, true) : stack });
      if (w) { const key = `${w.type}|${stack}|${w.by}|${w.wake?.t}`; if (open && open.key === key && !s.part) { open.to = s.t; if (open.up) open.again = true; open.up = s.cpu > 0; } else { close(s.t); open = { from: Math.min(s.t, Math.max(prev, runFrom) + s.cpu * 1000), to: s.t, w, key, stack, part: s.part, loop: th === 0 && keyOf(s) === 'main queue' }; } }
      else close(s.t);
      prev = s.t;
    }
    close();
    // A thread that sleeps again and again at one place can look if another thread is done (`while (!ready) usleep(5000)`). Then the work of that thread is needed, and no record says so.
    for (const l of slept.values()) if (l.length > 1) for (const k of new Set(l)) if (!nodes[k].type.endsWith('[inferred]')) nodes[k].type = `${nodes[k].type}, again and again: it can look if another thread is done [inferred]`;
    runs.push({ node: cur, thread: th, t0: us(runFrom), t1: Math.max(us(runFrom), us(lastT)), turn: 0 });
    if (th === 0) { last = cur; lastNs = Math.max(lastT, runFrom); } else ends.set(th, { first, node: cur });
  });
  // The network code of the system runs the job that such a thread got. So an answer from the network ended the wait.
  // It is outside the code of the program there. A program that starts a request calls it, and that says nothing about what came before.
  const isNet = frames.map(f => /^(CFNetwork|Network|libnetwork\.dylib|libboringssl\.dylib|libquic\.dylib)$/.test(f.file ?? ''));
  // Only the first sample counts: the thread can take a next job, for the network or not, with no idle sample between.
  const netJob = (r: Run) => { const x = samples.find(x => x.thread === r.thread && x.t >= r.t0 && x.t <= r.t1), l = x ? stacks[x.stack] : [], at = l.findIndex(f => isNet[f]); return at >= 0 && !l.slice(0, at).some(f => frames[f].kind === 'own'); };
  if (isNet.includes(true)) for (const r of runs) if (given.has(r.node) && netJob(r)) nodes[r.node].io = { ...nodes[r.node].io!, kind: 'net', detail: `an answer from the network: ${GUESS}` };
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
    nodes[j.node] = { ...n, kind: 'reaction', type: 'pthread_join', trigger: wait, io: undefined };
  }
  // A wait that another thread ended is over because of what that thread did, so the path goes on through it.
  const threadOf = new Map(order.map(([tid], th) => [tid, th])), byRun = threads.map((): Run[] => []); for (const r of runs) byRun[r.thread].push(r);
  /** The step that a thread was in at a time at which it ran. */
  const stepAt = (tid: string, t: number) => { const l = byRun[threadOf.get(tid) ?? -1] ?? [], x = us(t); return l.find(r => r.t0 <= x && x <= r.t1)?.node ?? -1; };
  for (const { node, wake } of woken) {
    const n = nodes[node], by = stepAt(wake.tid, wake.t), at = Math.min(us(wake.t), runs.find(r => r.node === node)!.t0); if (by < 0 || at < n.init) continue;
    const wait = nodes.push({ kind: 'reaction', type: 'wake-up', init: n.init, creator: n.creator, trigger: -1, root: 0, stack: n.stack, settled: at, settler: by, delay: -1 }) - 1;
    nodes[node] = { ...n, kind: 'reaction', type: n.io?.detail ?? n.type, trigger: wait, io: undefined, delay: -1 };
  }
  for (const [tid, w] of makers) { const th = threadOf.get(tid)!, by = w ? stepAt(w.tid, w.t) : -1; if (by >= 0 || !lives.get(tid)?.maker || lives.get(tid)?.maker === tid) nodes[ends.get(th)!.first].creator = by; } // when several threads asked for one, who made it is not known
  // The program ends with the code that called exit, which can be on any thread.
  if (over && over.tid !== first) { const by = stepAt(over.tid, over.t); if (by >= 0) { last = by; lastNs = over.t; } }
  // Main can end first, with pthread_exit. Then the program ends with its last thread.
  if (!over && life[0].end !== undefined) for (const [th, e] of ends) { const t = life[th].end ?? order[th][1].at(-1)!.t; if (t > lastNs) { lastNs = t; last = e.node; } }
  const roots: ProcessFile['roots'] = [{ kind: 'command', name: basename(prog) || 'command', t0: us(from.first ?? startNs), t1: 0, first: 0, last, failed: from.failed, attrs: {}, parent: -1 }];
  events();
  for (const f of frames) if (f.name.startsWith('0x')) { stripped = true; break; }
  /** A thread that waits for the next event waits for nothing that the program does: the run loop of the main thread, `accept`, or a thread
   *  of the pool after `dispatch_main`, when the program lives only from what the kernel sends it. What follows such a wait, on any thread, up to the last code that ran for it, is one event: a click, a timer, a connection. */
  function events() {
    const served = nodes.find(n => n.stack >= 0 && stacks[n.stack].some(f => frames[f].name === '_dispatch_sigsuspend'))?.init ?? Infinity; // dispatch_main has a thread that only waits there
    const fresh = new Set([...unasked].map(tid => ends.get(threadOf.get(tid)!)!.first));
    const opens = nodes.map((n, i) => n.kind === 'io' && (/^_*accept/.test(n.type) || loopWait.has(i) || (given.has(i) && n.io!.done! >= served)) || (fresh.has(i) && n.init >= served));
    if (!opens.includes(true)) return;
    // A thread of a pool that got its work from a thread that we did not see: that work is not known to be part of the event before it.
    const stops = nodes.map((n, i) => opens[i] || (n.kind === 'io' && /^_*workq_kernreturn$/.test(n.type))), kids = nodes.map((): Id[] => []), first = new Map(runs.map(r => [r.node, r] as const).reverse());
    nodes.forEach((n, i) => { const p = n.kind === 'reaction' && n.trigger >= 0 ? nodes[n.trigger].settler : -1, c = p >= 0 ? p : n.creator; if (c >= 0 && n.type !== 'wake-up' && n.type !== 'thread end') kids[c].push(i); });
    const ownUs = new Map<Id, Us>(), names = new Map<Id, Map<string, Us>>(), at = byRun.map(() => 0);
    for (const x of samples) {
      const l = byRun[x.thread]; while (at[x.thread] < l.length - 1 && l[at[x.thread]].t1 < x.t) at[x.thread]++;
      const node = l[at[x.thread]].node, f = stacks[x.stack].map(i => frames[i]).find(f => f.kind === 'own' && f.name !== 'main'); if (!f) continue;
      ownUs.set(node, (ownUs.get(node) ?? 0) + x.us); const m = names.get(node) ?? new Map<string, Us>(); m.set(f.name, (m.get(f.name) ?? 0) + x.us); names.set(node, m);
    }
    const more: Run[] = [];
    /** An event has the name of the outermost function of the program that took most of its CPU. The first one is often too short for a sample. */
    const name = (l: Map<string, Us>[]) => { const all = new Map<string, Us>(); for (const m of l) for (const [k, us] of m) all.set(k, (all.get(k) ?? 0) + us); return [...all].sort((a, b) => b[1] - a[1])[0][0]; };
    opens.forEach((yes, i) => {
      const run = first.get(i); if (!yes || !run) return;
      const all = [i], todo = [...kids[i]]; for (let k; (k = todo.pop()) !== undefined;) if (!stops[k]) { all.push(k); todo.push(...kids[k]); }
      const did = all.filter(k => ownUs.has(k)).sort((a, b) => first.get(a)!.t0 - first.get(b)!.t0); if (did.reduce((a, k) => a + ownUs.get(k)!, 0) < 1000) return; // too short for the samples to say what it was
      const end = all.reduce((a, k) => { const r = first.get(k); return r && r.t1 > a.t1 ? r : a; }, run), entry = nodes.length, root = roots.length;
      roots.push({ kind: loopWait.has(i) ? 'interaction' : 'job', name: name(did.map(k => names.get(k)!)), t0: run.t0, t1: end.t1, first: entry, last: end.node === i ? entry : end.node, failed: false, attrs: {}, parent: -1 });
      nodes.push({ kind: 'entry', type: 'event', init: run.t0, creator: i, trigger: -1, root, stack: -1, settled: -1, settler: -1, delay: -1 });
      more.push({ ...run, node: entry }); run.t1 = run.t0;
      for (const k of kids[i]) { const n = nodes[k]; if (n.creator === i) n.creator = entry; if (n.trigger >= 0 && nodes[n.trigger].settler === i) nodes[n.trigger].settler = entry; }
      for (const k of all) if (k !== i) { nodes[k].root = root; if (nodes[k].trigger >= 0) nodes[nodes[k].trigger].root = root; }
      if (last === i) last = entry;
    });
    runs.push(...more);
  }
  const begin = us(from.first ?? startNs), seen = us(lastNs), stop = Math.max(seen, from.over ?? 0), gaps: string[] = ['A native program: waits are seen each millisecond, so a shorter wait is missing. Who ended a wait is known for locks, conditions, semaphores, queues and threads, and not for a call to another process.'];
  // We see when the command ends, and not when a process that it started ends, or how.
  if (from.child) gaps.push('A process that the command started is shown up to its last sample. It can have gone on after that, for example as another program, and an error at its end is not known.');
  else if (stop - seen > 5000) gaps.push(`The last ${Math.round((stop - seen) / 1000)} ms of ${basename(prog)} have no sample, so what it did then is not known.`);
  if (from.first) gaps.push(`The program replaced itself with ${basename(prog)} (exec) after ${Math.round((startNs - from.first) / 1e6)} ms. What it did before that is not shown.`);
  if (many) gaps.push('More than 1,024 threads lived at one time. Some of them were not sampled, so their waits and their CPU are missing.');
  if (full) gaps.push(`The memory of the sampler was full after ${Math.round((lastNs - startNs) / 1e9)} s.`);
  if (outside + several) gaps.push(`${outside + several} times a thread of the pool got work and no record says from which thread: ${outside} times no thread asked for one then (an event from outside, such as a message from another process or a timer), and ${several} times several did. The path before such a wait goes on through what that thread did before. That is a guess: all before it is marked inferred, and no code that ran before it is called useless.`);
  if (guessed) gaps.push(`${guessed} waits carry the tag [inferred]: the name of the system function does not decide what it waited for.`);
  if (stripped) gaps.push('The program has no symbols (stripped), so its own functions show as addresses.');
  roots[0].t1 = stop; roots[0].last = last;
  return { pid, argv: [prog], start: begin, end: stop, gaps, parents: {}, threads, roots,
    nodes, runs, resources: [], holds: [], pauses: [], spans: [], frames, stacks, samples, memory: [], allocs: [] };
}

/** The command, with the program that is in an .app folder in place of the folder. */
export function inApp([file, ...args]: string[]): string[] {
  const dir = file.replace(/\/+$/, ''), plist = join(dir, 'Contents/Info.plist'); if (!dir.endsWith('.app') || !existsSync(plist)) return [file, ...args];
  const name = spawnSync('plutil', ['-extract', 'CFBundleExecutable', 'raw', plist], { encoding: 'utf8' }).stdout?.trim();
  return [name ? join(dir, 'Contents/MacOS', name) : file, ...args];
}

/** Why a program left no samples, and what to do. */
function refused(cmd: string): string {
  const file = cmd.includes('/') ? cmd : (process.env.PATH ?? '').split(':').map(d => join(d, cmd)).find(f => statSync(f, { throwIfNoEntry: false })?.isFile()) ?? cmd, name = basename(file);
  const head = Buffer.alloc(200); try { const fd = openSync(file, 'r'); readSync(fd, head, 0, 200, 0); closeSync(fd); } catch { return 'the sampler left no samples'; }
  const by = /^#!\s*(\S+)/.exec(head.toString('latin1'))?.[1]; if (by) return `${name} is a script, and ${by} drops the sampler. ${TO_RECORD}record the program itself, not the script that starts it`;
  const sign = spawnSync('codesign', ['-dvv', file], { encoding: 'utf8' }).stderr ?? '';
  if (/^Platform identifier=|^Authority=macOS Software Signing|^Authority=Software Signing$/m.test(sign)) return `${name} is a program of macOS, and those drop the sampler. ${TO_RECORD}record your own program itself${/^(sh|bash|zsh|env|dash|ksh|csh|tcsh)$/.test(name) ? `, not through ${name}` : ''}`;
  if (/flags=\S*\bruntime\b/.test(sign)) return `${name} has the hardened runtime, which drops the sampler. ${TO_RECORD}if it is your own program, sign a copy without it: cp '${file}' '${file}-perfly' && codesign -f -s - '${file}-perfly'`;
  return 'the sampler left no samples';
}

/** After the program ended: writes proc-<pid>.json for each process that the sampler was in and that has no recorder of its own.
 *  A program that refused the library still gets a file, with its length and the reason, so that the recording can be read. */
export function nativeDone(out: string, p: { pid: number; cmd: string[]; start: number; end: number; /** It ended with an error. */ bad: boolean; /** From nativeEnv, in the order in which the programs began. */ texts?: Text[]; /** Why there is no sampler. */ failed?: string }) {
  const byPid = new Map<number, { from: number; text: Text }[]>(), has = (pid: number) => wrote(out, pid);
  let why = p.failed ?? '';
  // A process has one more text for each program that took its place with an exec. The last one is shown.
  for (const text of p.texts ?? []) for (const l of lines(text)) { const [, from, pid] = l.split(' '); byPid.set(+pid, [...byPid.get(+pid) ?? [], { from: +from, text }]); break; }
  for (const [pid, all] of byPid) {
    if (has(pid)) continue; // Node and Python have their own recorder
    const first = all.length > 1 ? all[0].from : undefined; let file: ProcessFile | string;
    try {
      file = convert(all.at(-1)!.text, pid === p.pid ? { first, failed: p.bad, child: false, over: p.end } : { first, failed: false, child: true });
      if (typeof file !== 'string' && pid === p.pid && p.failed) file.gaps.push(`Some processes are missing: ${p.failed}.`);
      if (typeof file !== 'string') writeFileSync(join(out, `proc-${pid}.json`), JSON.stringify(file));
    } catch (e) { file = `the samples could not be read (${(e as Error).message})`; }
    if (typeof file === 'string' && pid === p.pid) why = file;
  }
  if (has(p.pid)) return; // the command itself is there. What its children recorded does not say how long it took, or how it ended
  const file: ProcessFile = { pid: p.pid, argv: p.cmd, start: p.start, end: p.end, gaps: [`Native detail is missing: ${why || refused(p.cmd[0])}. Only the length of the run is known.`], parents: {}, threads: [{ name: basename(p.cmd[0]), pid: p.pid, runtime: 'native', loop: true }],
    roots: [{ kind: 'command', name: basename(p.cmd[0]), t0: p.start, t1: p.end, first: 0, last: 0, failed: p.bad, attrs: {}, parent: -1 }],
    // One run at the start and no more: the rest of the time has no known cause, which is the truth.
    nodes: [{ kind: 'entry', type: 'program start', init: p.start, creator: -1, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }], runs: [{ node: 0, thread: 0, t0: p.start, t1: p.start, turn: 0 }],
    resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], memory: [], allocs: [] };
  writeFileSync(join(out, `proc-${p.pid}.json`), JSON.stringify(file));
}
