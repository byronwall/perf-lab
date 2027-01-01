import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { disksOf, ours, saveInfo, wrote, type RunInfo } from './load.ts';
import { replay } from './disk.ts';
import type { Again, HeapFile } from './recording.ts';
import { inApp, nativeDone, nativeEnv } from './native.ts';

const RECORD = resolve(import.meta.dirname, '../record');

/** With `heap`, a Node program writes a snapshot of its heap at the end, and a second process with this Node turns it into sums. `stop`: only when somebody stops the program. perfly makes this file when it does. */
export function recorderEnv(out: string, light = false, heap = false, stop?: string): NodeJS.ProcessEnv {
  const e = process.env;
  return { ...e, PERFLY_OUT: resolve(out), PERFLY_DISK: marker(out), PERFLY_HOME: process.cwd(), ...(light ? { PERFLY_MODE: 'light' } : {}), ...(heap ? { PERFLY_HEAP: process.execPath } : {}), ...(stop ? { PERFLY_HEAP_WHEN: stop } : {}),
    NODE_OPTIONS: `${e.NODE_OPTIONS ?? ''} --import "${join(RECORD, 'node.mjs')}"`.trim(),
    PYTHONPATH: [join(RECORD, 'python'), e.PYTHONPATH].filter(Boolean).join(':') };
}

const open = (port: number) => new Promise<boolean>(ok => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); ok(true); }); s.once('error', () => ok(false)); });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Two fixed pieces of work, and how long each took in microseconds: a loop with numbers, about 1 ms, and one that makes objects, about 0.3 ms. A busy machine slows the second more: 2 times where the loop took 1.4. They run in this process, not in the program. */
const clock = (f: () => number) => { const t = performance.now(); kept ^= f(); return Math.round((performance.now() - t) * 1000); };
const loop = () => clock(() => { let h = 1; for (let i = 0; i < 1_000_000; i++) h = Math.imul(h ^ i, 16777619); return h; }), objects = () => clock(() => (JSON.parse(TEXT) as { k: number }[]).map(x => ({ ...x, h: x.k * 2 })).length);
const TEXT = JSON.stringify(Array.from({ length: 1500 }, (_, k) => ({ k, name: `row ${k}` })));
let kept = 0;

/** The free bytes of the volume of this folder. */
const free = () => { const s = statfsSync('.'); return s.bavail * s.bsize; };
/** Apple's chips have fast cores and slow ones, and the system says how many. */
function cores(): NonNullable<RunInfo['cores']> {
  const all = cpus().length; if (process.platform !== 'darwin') return { all };
  try { const fast = +execFileSync('/usr/sbin/sysctl', ['-n', 'hw.perflevel0.logicalcpu'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); return fast && fast < all ? { all, fast } : { all }; } catch { return { all }; }
}
/** The CPU time of each service of the system: programs in the folders that only the system can write to. Other programs of the user have no name in a recording. */
function services(): Map<string, { name: string; us: number }> {
  const out = new Map<string, { name: string; us: number }>(); if (process.platform !== 'darwin') return out;
  try {
    for (const l of execFileSync('/bin/ps', ['-Axo', 'pid=,time=,comm='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')) {
      const m = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):([\d.]+)\s+(\/(?:System\/(?!Applications)|usr\/libexec\/|usr\/sbin\/|sbin\/).*)$/.exec(l); if (!m) continue;
      out.set(m[1], { name: m[6].split('/').at(-1)!, us: Math.round((((+(m[2] ?? 0) * 24 + +(m[3] ?? 0)) * 60 + +m[4]) * 60 + +m[5]) * 1e6) });
    }
  } catch {} // it is only told beside the recording
  return out;
}
/** Writes run.json, and measures the pace of the machine until the function that it returns is called. `disk`: also the free space, for a recorder that looks at files. */
export function pace(out: string, what: Pick<RunInfo, 'title' | 'command' | 'again'>, disk = false): (more?: Partial<RunInfo>) => void {
  const info: RunInfo = { ...what, date: new Date().toISOString(), machine: `${cpus()[0].model}, ${cpus().length} cores`, cores: cores(), pace: [], machineCpu: [], ...(disk ? { free: [] } : {}) };
  for (let i = 0; i < 30; i++) { loop(); objects(); } // compiled before the first one counts
  const room = (t: number) => { if (info.free) try { info.free.push([Math.round(t), free()]); } catch {} }; room(Date.now() * 1000);
  const all = (t: number) => { info.machineCpu!.push([Math.round(t), cpus().reduce((s, { times: x }) => s + x.user + x.nice + x.sys + x.irq, 0) * 1000]); };
  const since = Date.now(), before = services(); all(Date.now() * 1000);
  saveInfo(out, info); // before the timer, which would keep us alive when this fails
  const beat = setInterval(() => { const at = (performance.timeOrigin + performance.now()) * 1000; info.pace!.push([Math.round(at), loop(), objects()]); room(at); all(at); }, 100);
  return more => { clearInterval(beat); all(Date.now() * 1000); const now = services(), took = (Date.now() - since) * 1000, own = info.machineCpu!.at(-1)![0] - info.machineCpu![0][0];
    // On a full machine `ps` or the start of the command can take long. Then the two looks tell of another time than the recording.
    if (took < 1.5 * own + 1e6) info.services = [...now].map(([pid, x]) => ({ name: x.name, cores: Math.round((x.us - (before.get(pid)?.us ?? 0)) / took * 100) / 100 })).filter(x => x.cores >= 0.05).sort((a, b) => b.cores - a.cores).slice(0, 5);
    saveInfo(out, Object.assign(info, more)); };
}

/** What tells the recorders which files are new: the time, and the volume and the number of a file that is made now. APFS counts these numbers up. */
function marker(out: string) { mkdirSync(out, { recursive: true }); const f = join(out, 'disk-began'); writeFileSync(f, ''); const s = lstatSync(f); rmSync(f); return `${Date.now() * 1000}:${s.dev}:${s.ino}`; }
/** The files that the command wrote, that nobody saw go, and that are not there at the end. */
function gone(out: string): number[] {
  const left = replay([...disksOf(out).values()].flatMap(d => d.ops).sort((a, b) => a.t - b.t)).alive;
  return [...left].filter(([ino, e]) => { try { return lstatSync(e.path).ino !== ino; } catch { return true; } }).map(([ino]) => ino);
}

/** Makes the folder, without the files of an older recording. */
export function empty(out: string) { mkdirSync(out, { recursive: true }); for (const f of readdirSync(out)) if (ours(out, f)) rmSync(join(out, f)); }

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** The processes of a group, each with its command. `multiprocessing` gives each worker other numbers, so for these they go out; in another command a number can be the file that it saves. Empty: this system does not tell. */
const group = (of: number) => { try { return new Map([...execFileSync('ps', ['-axwwo', 'pid=,pgid=,command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1e8 }).matchAll(/^ *(\d+) +(\d+) (.*)$/gm)].filter(m => +m[2] === of).map(m => [+m[1], m[3].includes('multiprocessing') ? m[3].replace(/\d+/g, '') : m[3]])); } catch { return new Map<number, string>(); } };
/** Who still works on what each process held: `own` is the process itself, and `pid` is that one or its reader. A file with no pid in it is of a process
 *  that writes or replaces its pid at that moment. It must not count as pid 0: a signal to 0 goes to our own group and always arrives. */
const working = (out: string) => readdirSync(out).filter(f => /^busy-\d+$/.test(f) && ours(out, f)).map(f => { const own = +f.slice(5), file = join(out, f), heap = join(out, `heap-${own}.json`); return { own, file, heap, pid: () => +readFileSync(file, 'utf8') || own, done: () => existsSync(heap) }; });
/** Whether a snapshot is still to be read. */
export const heapsLeft = (out: string) => working(out).some(w => !w.done());
/** Waits until each snapshot is read, for `most` ms in all. Its reader, or the program that wrote it, can also end without an answer. */
export async function heapsRead(out: string, most = 60_000) {
  const end = Date.now() + most;
  for (const w of working(out)) {
    while (!w.done() && alive(w.pid()) && Date.now() < end) await sleep(20);
    // A reader that hangs is ours to stop. While the file still has the pid of the program, that one writes.
    if (!w.done() && w.pid() !== w.own) try { process.kill(w.pid(), 'SIGKILL'); } catch {}
    if (!w.done()) writeFileSync(w.heap, JSON.stringify({ failed: 'its reading was stopped' } satisfies HeapFile));
    rmSync(w.file);
  }
}

export type Options = { out: string; title?: string; light?: boolean; /** A snapshot of the heap at the end: always, or never. Without this, only of a program that is stopped. */ heap?: boolean; /** Run this against the server, then stop the server. */ drive?: string | (() => Promise<void>); /** The server is ready when this port answers. */ port?: number; seconds?: number; /** Also record a native program: its stacks and its waits. */ native?: boolean; again?: Again; /** How long the program can take to stop before it gets SIGUSR2, in ms. */ patience?: number };

/** Runs a command with the recorder loaded, and returns its exit code, or the signal that ended it, when it has written its files. A heap snapshot can still be read then: see `heapsRead`. A program that we stopped returns 0. */
export async function record(cmd: string[], o: Options): Promise<number | NodeJS.Signals> {
  if (o.native) cmd = inApp(cmd);
  empty(o.out);
  if (o.drive && o.port && await open(o.port)) throw new Error(`port ${o.port} is already in use, so the requests would go to another program`);
  const paced = pace(o.out, { title: o.title ?? cmd.join(' '), command: cmd.join(' '), again: o.again }, true);
  const alone = !!(o.drive || o.seconds); // its own process group, so that stopping it also stops what a wrapper started
  const stopping = join(tmpdir(), `perfly-stop-${process.pid}-${Date.now()}`); process.on('exit', () => rmSync(stopping, { force: true })); // a child can look for it after the command has ended
  const native = o.native ? await nativeEnv(o.out) : undefined, began = Date.now() * 1000;
  const finish = async () => { let more; try { more = { gone: gone(o.out) }; } catch {} paced(more); if (native && 'end' in native) { await native.end(); native.close(); } };
  let p: ChildProcess; try { p = spawn(cmd[0], cmd.slice(1), { env: { ...recorderEnv(o.out, o.light, o.heap ?? !o.light, o.heap ? undefined : stopping), ...(native && 'env' in native ? native.env : {}) }, stdio: 'inherit', detached: alone }); } catch (e) { await finish(); throw e; } // for example too many arguments
  let endedAt = 0, over = false, failed = false, stopped = false, interrupted = false, told = new Map<number, string>();
  const sent = new Set<NodeJS.Signals>();
  // Ctrl-C and a kill from outside are not ours: the caller must see them. After SIGUSR2 the Node recorder writes its file, then kills its program.
  const byUs = (s: NodeJS.Signals) => stopped && (sent.has(s) || (s === 'SIGKILL' && sent.has('SIGUSR2') && wrote(o.out, p.pid)));
  const done = new Promise<number | NodeJS.Signals>((ok, no) => { p.once('error', no); p.once('exit', (c, s) => { over = true; endedAt = Date.now() * 1000; ok(c ?? (byUs(s!) ? 0 : s!)); }); });
  const timers: NodeJS.Timeout[] = []; void done.finally(() => timers.forEach(clearTimeout)).catch(() => {});
  // Python children read what their variables hold only when this file is there: at another time their parent would wait for that.
  const ending = () => { try { writeFileSync(join(o.out, 'stopping'), ''); } catch {} };
  const send = (signal: NodeJS.Signals) => { sent.add(signal); try { process.kill(alone ? -p.pid! : p.pid!, signal); } catch {} };
  const later = (s: number, signal: NodeJS.Signals, text: string) => timers.push(setTimeout(() => { console.error(text); send(signal); }, s * 1000));
  const stop = () => {
    if (over || stopped || interrupted) return;
    stopped = true; if (alone) told = group(p.pid!); ending(); try { writeFileSync(stopping, ''); } catch {} send('SIGTERM');
    // A process that writes its recording and reads its variables is not one that hangs, and another can wait for it: SIGUSR2 would end that one
    // without its recording. So the time begins again when the last of them is done, for at most 20 s more. The program ends in at most 55 s.
    const patience = o.patience ?? 5000, began = Date.now(); let last = began;
    const watch = setInterval(() => {
      const t = Date.now(); if (working(o.out).some(w => !w.done() && w.pid() === w.own && alive(w.own))) last = t;
      if (t - last < patience && t - began < patience + 20_000) return;
      clearInterval(watch); console.error(`The program did not stop in ${Math.round((t - began) / 1000)} s. The recorder writes its file and ends it.`); send('SIGUSR2');
      later(30, 'SIGKILL', 'The program still ran 30 s after that, so it was killed. Its recording may be missing.');
    }, 50);
    timers.push(watch);
  };
  // Ctrl-C reaches the program itself, or we pass it on to its own group. Then the program ends as it wants to, and we stay to read what it wrote.
  const ctrlC = () => { if (!over) ending(); if (alone && !over) { interrupted = !stopped; try { process.kill(-p.pid!, 'SIGINT'); } catch {} } };
  process.on('SIGINT', ctrlC);
  try {
    if (o.drive) {
      const end = Date.now() + 60_000;
      if (o.port) while (!over && !await open(o.port)) { if (Date.now() > end) { interrupted = false; stop(); throw new Error(`port ${o.port} did not open in 60 s`); } await sleep(50); }
      if (over) throw new Error('the program ended before the requests could start');
      // A drive that fails still leaves a recording worth reading, so the server stops as usual.
      const go = o.drive, code = typeof go === 'function' ? await go().then(() => 0, e => { console.error(`perfly: ${e.message}`); failed = true; return 0; }) : await new Promise<number>(ok => spawn('/bin/sh', ['-c', go], { stdio: ['ignore', 'inherit', 'inherit'] }).once('exit', c => ok(c ?? 1)));
      if (code) console.error(`The --drive command exited with ${code}.`);
      stop();
    } else if (o.seconds) { await Promise.race([sleep(o.seconds * 1000), done]); stop(); }
    const code = await done;
    // A process that still reads its variables or writes its snapshot goes on until that is done. The reader of a snapshot can take longer: nobody waits for it here.
    for (const end = Date.now() + 60_000; Date.now() < end && working(o.out).some(w => !w.done() && w.pid() === w.own && alive(w.own));) await sleep(20);
    // A Pool starts new workers for those that we stopped, for as long as its process still writes. They never got our signal and would stay. One that got it can take its
    // time to end, and so can another command that the program starts at its end, for example to save something. So only what runs the command of a process
    // that the program had before goes, and a copy of the program itself is no worker by that alone.
    told.delete(p.pid!);
    if (told.size) for (const [pid, cmd] of group(p.pid!)) if (!told.has(pid) && [...told.values()].includes(cmd)) try { process.kill(pid, 'SIGKILL'); } catch {}
    if (native) nativeDone(o.out, { pid: p.pid!, cmd, start: began, end: endedAt, bad: code !== 0, ...('end' in native ? await native.end() : native) });
    return failed ? 1 : code;
  } finally {
    process.off('SIGINT', ctrlC); await finish();
  }
}
