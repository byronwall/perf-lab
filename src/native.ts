/** A native program (C, C++, Rust, Swift, Go): `why --native` loads record/native/sampler.c into it, and this file turns what the
 *  sampler wrote into a ProcessFile, so that the engine and the page read it as any other recording.
 *
 *  The sampler takes the stack of every thread each millisecond, also of a thread that waits. A stretch of samples with no CPU, in
 *  a system function that waits, is one wait: an I/O step that begins when the stretch begins and whose callback is the code after it.
 *  So each thread is a chain: run, wait, run, wait. A native thread has no async steps, so nothing says who ended a wait.
 *  What a wait is comes from the name of the system function. Where that name does not decide it (a `read` can be a file, a pipe or
 *  a socket), the detail carries the tag `inferred`. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Frame, Id, IoKind, Node, ProcessFile, Run, Sample } from './recording.ts';

const SOURCE = resolve(import.meta.dirname, '../record/native/sampler.c');
const folder = (out: string) => join(resolve(out), 'native');

/** The environment that loads the sampler, or why it cannot. The library is built once, with the compiler of the Mac. */
export function nativeEnv(out: string): { env: NodeJS.ProcessEnv } | { failed: string } {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return { failed: 'the native recorder needs macOS on Apple silicon' };
  const lib = join(homedir(), '.cache/perfly/native-sampler.dylib');
  try {
    if (!existsSync(lib) || statSync(lib).mtimeMs < statSync(SOURCE).mtimeMs) {
      mkdirSync(join(lib, '..'), { recursive: true });
      execFileSync('cc', ['-O2', '-dynamiclib', '-o', lib, SOURCE], { stdio: ['ignore', 'ignore', 'pipe'] });
    }
  } catch (e) { return { failed: `the sampler did not build (${String((e as Error).message).split('\n')[0]}). It needs the command line tools: xcode-select --install` }; }
  mkdirSync(folder(out), { recursive: true }); for (const f of readdirSync(folder(out))) if (/^\d+\.txt$/.test(f)) rmSync(join(folder(out), f)); // not the files of an older recording
  return { env: { DYLD_INSERT_LIBRARIES: [lib, process.env.DYLD_INSERT_LIBRARIES].filter(Boolean).join(':'), STACKS_OUT: folder(out) } };
}

type Raw = { t: number; cpu: number; pcs: number[] };
/** What a wait is, from the names of its innermost functions, the innermost first. `sure`: the name decides it. */
type Wait = { kind: Node['kind']; io?: IoKind; type: string; detail: string; sure: boolean };
const RULES: [RegExp, Omit<Wait, 'type'>][] = [
  // Never the kind 'threadpool': to the engine that is libuv's pool of 4 threads.
  [/pthread_join/, { kind: 'io', io: 'other', detail: 'waits for another thread to end (pthread_join)', sure: true }],
  [/psynch_mutexwait|os_unfair_lock_lock_slow|psynch_rw_|pthread_mutex_.*lock_wait/, { kind: 'io', io: 'other', detail: 'waits for a lock that another thread holds', sure: true }],
  [/^(__)?semwait_signal|^nanosleep|^usleep|^sleep$/, { kind: 'timer', detail: 'sleep', sure: true }],
  [/psynch_cvwait|^__ulock_wait|semaphore_wait|dispatch_semaphore|dispatch_group_wait|dispatch_sync/, { kind: 'io', io: 'other', detail: 'waits for a signal from another thread (a condition or a semaphore)', sure: true }],
  [/^(__)?(wait4|waitpid|waitid|posix_spawn)/, { kind: 'io', io: 'child', detail: 'waits for a child process', sure: true }],
  [/^(__)?(fsync|fdatasync)|^(__)?fcntl/, { kind: 'io', io: 'fs', detail: 'fsync: waits until the disk has the data', sure: true }],
  [/^(__)?(open|openat|stat|lstat|fstat|access|unlink|rename|mkdir|rmdir|getattrlist|getdirentries|close|ftruncate|lseek)/, { kind: 'io', io: 'fs', detail: 'a call on a file name or a folder', sure: true }],
  [/^(__)?(recv|send|connect|accept|getaddrinfo|recvfrom|sendto|recvmsg|sendmsg)/, { kind: 'io', io: 'net', detail: 'network', sure: true }],
  [/^(__)?(read|pread|readv|preadv)(_nocancel)?$/, { kind: 'io', io: 'fs', detail: 'read of a file, a pipe or a socket', sure: false }],
  [/^(__)?(write|pwrite|writev|pwritev)(_nocancel)?$/, { kind: 'io', io: 'fs', detail: 'write to a file, a pipe or a socket', sure: false }],
  [/^(__)?(kevent|select|poll|pselect)/, { kind: 'io', io: 'net', detail: 'waits for a socket, a pipe or a timer to be ready', sure: false }],
  [/^mach_msg/, { kind: 'io', io: 'other', detail: 'waits for a message from another process (mach_msg)', sure: false }],
];

/** Reads one file of the sampler. undefined: the file holds no sample. */
function convert(file: string): ProcessFile | undefined {
  const images = new Map<number, string>(), names = new Map<number, string>(), byThread = new Map<string, Raw[]>();
  let pid = 0, prog = '', startNs = 0, offset = 0; // offset: uptime ns to epoch us
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    const c = l[0];
    if (c === 'S') {
      const [, t, tid, cpu, , rest] = l.split(' '); if (!rest) continue;
      const pcs = rest.split('|')[0].split(',').map((x, k) => { const v = Number(BigInt('0x' + x) & 0x7fffffffffffn); return k ? v - 1 : v; });
      (byThread.get(tid) ?? byThread.set(tid, []).get(tid)!).push({ t: +t, cpu: +cpu, pcs });
    } else if (c === 'P') { const p = l.split(' '); startNs = startNs || +p[1]; pid = +p[2]; prog = p.slice(4).join(' '); }
    else if (c === 'E') { const p = l.split(' '); offset = +p[2] - +p[1] / 1000; }
    else if (c === 'I') { const p = l.split(' '); images.set(parseInt(p[1], 16), p.slice(2).join(' ')); }
    else if (c === 'N') { const p = l.split(' '); names.set(parseInt(p[1], 16), p[2]); }
  }
  if (!byThread.size || !offset) return undefined;
  const us = (ns: number) => Math.round(ns / 1000 + offset);

  // ---- names: the program's own images through atos, with file and line; the system's through the names that the sampler wrote ----
  const bases = [...images.keys()].sort((a, b) => a - b);
  const imageOf = (a: number) => { let lo = 0, hi = bases.length - 1, at = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (bases[m] <= a) { at = m; lo = m + 1; } else hi = m - 1; } return at < 0 ? 0 : bases[at]; };
  const system = (path: string) => /^\/usr\/lib\/|^\/System\//.test(path) || /native-sampler\.dylib$/.test(path);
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
    const inner = s.pcs.slice(0, 6).map((a, k) => names.get(k ? a + 1 : a) ?? '').filter(Boolean); if (!inner.length || !system(images.get(imageOf(s.pcs[0])) ?? '/usr/lib/')) return undefined;
    for (const [rx, w] of RULES) if (inner.some(n => rx.test(n))) return { ...w, type: inner[0] };
    return /^__|^mach_|^semaphore_/.test(inner[0]) && !/mutexdrop|cvsignal|cvbroad|ulock_wake|munmap|mmap|madvise|exit|kill|mach_absolute_time|mach_vm|commpage|thread_start|bsdthread|workq/.test(inner[0]) ? { kind: 'io', io: 'other', type: inner[0], detail: `waits in ${inner[0]}`, sure: false } : undefined;
  };

  // ---- each thread: run, wait, run, wait ----
  const order = [...byThread].sort((a, b) => a[1][0].t - b[1][0].t), threads: ProcessFile['threads'] = [], nodes: Node[] = [], runs: Run[] = [], samples: Sample[] = [];
  const mainNodes: { t: number; node: Id }[] = []; let last = -1, lastNs = 0, guessed = 0, stripped = false;
  const joins: { node: Id; thread: number; from: number; to: number }[] = [], ends: { thread: number; first: Id; node: Id; born: number; t: number }[] = [];
  order.forEach(([, list], th) => {
    threads.push({ name: th ? `thread ${th + 1}` : basename(prog) || 'main', pid, runtime: 'native', loop: th === 0 });
    const born = th ? list[0].t - 1e6 : startNs, lastT = list.at(-1)!.t; if (th === 0) lastNs = lastT;
    // The step of the main thread that ran when this thread began made it.
    const maker = th ? mainNodes.findLast(m => m.t <= born)?.node ?? 0 : -1;
    let cur = nodes.push({ kind: th ? 'immediate' : 'entry', type: th ? 'thread start' : 'program start', init: us(born), creator: maker, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }) - 1, runFrom = born, prev = born;
    const first = cur; if (th === 0) mainNodes.push({ t: born, node: cur });
    let open: { from: number; to: number; w: Wait; key: string; stack: Id } | undefined;
    const close = () => {
      if (!open) return; const o = open; open = undefined;
      runs.push({ node: cur, thread: th, t0: us(runFrom), t1: Math.max(us(runFrom), us(o.from)), turn: 0 });
      if (!o.w.sure) guessed++;
      const detail = o.w.sure ? o.w.detail : `${o.w.detail} [inferred]`;
      cur = nodes.push({ kind: o.w.kind, type: o.w.type, init: us(o.from), creator: cur, trigger: -1, root: 0, stack: o.stack, settled: -1, settler: -1, delay: o.w.kind === 'timer' ? us(o.to) - us(o.from) : -1, ...(o.w.io ? { io: { kind: o.w.io, detail, done: us(o.to) } } : {}) }) - 1;
      runFrom = o.to; if (th === 0) mainNodes.push({ t: o.from, node: cur });
      if (/pthread_join/.test(o.w.detail)) joins.push({ node: cur, thread: th, from: o.from, to: o.to });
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
    if (th === 0) last = cur; else ends.push({ thread: th, first, node: cur, born, t: lastT });
  });
  // A wait for a thread to end is over because of what that thread did last. Which thread it was is read from the times: the one
  // whose last sample is nearest to the end of the wait. So the path goes on through that thread, and the step says [inferred].
  const used = new Set<number>();
  for (const j of joins) {
    const e = ends.filter(e => !used.has(e.thread) && e.thread !== j.thread && e.born < j.to && e.t >= j.from && e.t <= j.to + 5e6).sort((a, b) => Math.abs(a.t - j.to) - Math.abs(b.t - j.to))[0], n = nodes[j.node]; if (!e || us(e.t) < n.init) continue;
    // The two threads are sampled a moment apart. The other thread ended before the code after the wait began, so its last run ends there.
    const at = runs.find(r => r.node === j.node)!.t0, lastRun = runs.findLast(r => r.node === e.node)!, en = nodes[e.node];
    if (en.init >= at || (en.io?.done ?? 0) >= at) continue;
    used.add(e.thread); // one thread ends one wait
    lastRun.t1 = Math.min(lastRun.t1, at - 1); lastRun.t0 = Math.min(lastRun.t0, lastRun.t1);
    const wait = nodes.push({ kind: 'reaction', type: 'thread end', init: n.init, creator: n.creator, trigger: -1, root: 0, stack: n.stack, settled: at, settler: e.node, delay: -1 }) - 1;
    // The first sample of a new thread can come a moment after the wait for it began. The code before the wait made the thread.
    for (const x of ends) if (nodes[x.first].creator === j.node) nodes[x.first].creator = n.creator;
    nodes[j.node] = { ...n, kind: 'reaction', type: 'pthread_join [inferred]', trigger: wait, io: undefined }; guessed++;
  }
  for (const f of frames) if (f.name.startsWith('0x')) { stripped = true; break; }
  const stop = us(lastNs), gaps: string[] = ['A native program: waits are seen each millisecond, so a shorter wait is missing, and nothing says who ended a wait.'];
  if (guessed) gaps.push(`${guessed} waits carry the tag [inferred]: the name of the system function does not say if it was a file, a pipe or a socket, or the thread that ended a wait is read from the times.`);
  if (stripped) gaps.push('The program has no symbols (stripped), so its own functions show as addresses.');
  return { pid, argv: [prog], start: us(startNs), end: stop, gaps, parents: {}, threads, roots: [{ kind: 'command', name: basename(prog) || 'command', t0: us(startNs), t1: stop, first: 0, last, failed: false, attrs: {}, parent: -1 }],
    nodes, runs, resources: [], holds: [], pauses: [], spans: [], frames, stacks, samples, memory: [], allocs: [] };
}

/** After the program ended: writes proc-<pid>.json for each process that the sampler was in and that has no recorder of its own.
 *  A program that refused the library still gets a file, with its length and the reason, so that the recording can be read. */
export function nativeDone(out: string, p: { pid: number; cmd: string[]; start: number; end: number; failed?: string }) {
  const dir = folder(out), files = existsSync(dir) ? readdirSync(dir).filter(f => /^\d+\.txt$/.test(f)) : [], has = (pid: string | number) => existsSync(join(out, `proc-${pid}.json`));
  let made = 0;
  for (const f of files) {
    const pid = f.slice(0, -4); if (has(pid)) continue; // Node and Python have their own recorder
    let file: ProcessFile | undefined; try { file = convert(join(dir, f)); } catch { file = undefined; }
    if (file) { writeFileSync(join(out, `proc-${pid}.json`), JSON.stringify(file)); made++; }
  }
  if (made || readdirSync(out).some(f => /^proc-.*\.json$/.test(f))) return; // a recording is there
  const why = p.failed ?? 'the program did not load the recorder. A program that Apple signs, one with the hardened runtime, and one that starts through a shell or /usr/bin/env all drop it';
  const file: ProcessFile = { pid: p.pid, argv: p.cmd, start: p.start, end: p.end, gaps: [`Native detail is missing: ${why}. Only the length of the run is known.`], parents: {}, threads: [{ name: basename(p.cmd[0]), pid: p.pid, runtime: 'native', loop: true }],
    roots: [{ kind: 'command', name: basename(p.cmd[0]), t0: p.start, t1: p.end, first: 0, last: 0, failed: false, attrs: {}, parent: -1 }],
    // One run at the start and no more: the rest of the time has no known cause, which is the truth.
    nodes: [{ kind: 'entry', type: 'program start', init: p.start, creator: -1, trigger: -1, root: 0, stack: -1, settled: -1, settler: -1, delay: -1 }], runs: [{ node: 0, thread: 0, t0: p.start, t1: p.start, turn: 0 }],
    resources: [], holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], memory: [], allocs: [] };
  writeFileSync(join(out, `proc-${p.pid}.json`), JSON.stringify(file));
}
