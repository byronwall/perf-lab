import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { saveInfo, type RunInfo } from './load.ts';
import type { HeapFile } from './recording.ts';

const RECORD = resolve(import.meta.dirname, '../record');

/** With `heap`, a Node program writes a snapshot of its heap at the end, and a second process with this Node turns it into sums. */
export function recorderEnv(out: string, light = false, heap = false): NodeJS.ProcessEnv {
  const e = process.env;
  return { ...e, PERFLY_OUT: resolve(out), ...(light ? { PERFLY_MODE: 'light' } : heap ? { PERFLY_HEAP: process.execPath } : {}),
    NODE_OPTIONS: `${e.NODE_OPTIONS ?? ''} --import "${join(RECORD, 'node.mjs')}"`.trim(),
    PYTHONPATH: [join(RECORD, 'python'), e.PYTHONPATH].filter(Boolean).join(':') };
}

const open = (port: number) => new Promise<boolean>(ok => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); ok(true); }); s.once('error', () => ok(false)); });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A fixed piece of work, about 1 ms, and how long it took in microseconds. It runs in this process, not in the program. */
function unit() { const t = performance.now(); let h = 1; for (let i = 0; i < 1_000_000; i++) h = Math.imul(h ^ i, 16777619); kept ^= h; return (performance.now() - t) * 1000; }
let kept = 0;

/** Writes run.json, and measures the pace of the machine until the function that it returns is called. */
export function pace(out: string, what: { title: string; command: string }): () => void {
  const info: RunInfo = { ...what, date: new Date().toISOString(), machine: `${cpus()[0].model}, ${cpus().length} cores`, pace: [] };
  for (let i = 0; i < 20; i++) unit(); // compiled before the first one counts
  const beat = setInterval(() => { const at = (performance.timeOrigin + performance.now()) * 1000; info.pace!.push([Math.round(at), Math.round(unit())]); }, 100);
  saveInfo(out, info);
  return () => { clearInterval(beat); saveInfo(out, info); };
}

/** Makes the folder, without the files of an older recording. */
export function empty(out: string) { mkdirSync(out, { recursive: true }); for (const f of readdirSync(out)) if (/^(proc|heap)-.*\.json$|^busy-\d+(\.tmp)?$|^stopping$/.test(f)) rmSync(join(out, f)); }

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Who still works on what each process held: `own` is the process itself, and `pid` is that one or its reader. A file with no pid in it is of a process
 *  that writes or replaces its pid at that moment. It must not count as pid 0: a signal to 0 goes to our own group and always arrives. */
const working = (out: string) => readdirSync(out).filter(f => /^busy-\d+$/.test(f)).map(f => { const own = +f.slice(5), file = join(out, f), heap = join(out, `heap-${own}.json`); return { own, file, heap, pid: () => +readFileSync(file, 'utf8') || own, done: () => existsSync(heap) }; });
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

export type Options = { out: string; title?: string; light?: boolean; /** No snapshot of the heap at the end. */ noHeap?: boolean; /** Run this against the server, then stop the server. */ drive?: string | (() => Promise<void>); /** The server is ready when this port answers. */ port?: number; seconds?: number; /** How long the program can take to stop before it gets SIGUSR2, in ms. */ patience?: number };

/** Runs a command with the recorder loaded, and returns its exit code, or the signal that ended it, when it has written its files. A program that we stopped returns 0. */
export async function record(cmd: string[], o: Options): Promise<number | NodeJS.Signals> {
  empty(o.out);
  if (o.drive && o.port && await open(o.port)) throw new Error(`port ${o.port} is already in use, so the requests would go to another program`);
  const paced = pace(o.out, { title: o.title ?? cmd.join(' '), command: cmd.join(' ') });
  const alone = !!(o.drive || o.seconds); // its own process group, so that stopping it also stops what a wrapper started
  const p = spawn(cmd[0], cmd.slice(1), { env: recorderEnv(o.out, o.light, !o.noHeap), stdio: 'inherit', detached: alone });
  let over = false, failed = false, stopped = false, interrupted = false;
  const sent = new Set<NodeJS.Signals>();
  // Ctrl-C and a kill from outside are not ours: the caller must see them. After SIGUSR2 the Node recorder writes its file, then kills its program.
  const byUs = (s: NodeJS.Signals) => stopped && (sent.has(s) || (s === 'SIGKILL' && sent.has('SIGUSR2') && existsSync(join(o.out, `proc-${p.pid}.json`))));
  const done = new Promise<number | NodeJS.Signals>((ok, no) => { p.once('error', no); p.once('exit', (c, s) => { over = true; ok(c ?? (byUs(s!) ? 0 : s!)); }); });
  const timers: NodeJS.Timeout[] = []; void done.finally(() => timers.forEach(clearTimeout)).catch(() => {});
  // Python children read what their variables hold only when this file is there: at another time their parent would wait for that.
  const ending = () => { try { writeFileSync(join(o.out, 'stopping'), ''); } catch {} };
  const send = (signal: NodeJS.Signals) => { sent.add(signal); try { process.kill(alone ? -p.pid! : p.pid!, signal); } catch {} };
  const later = (s: number, signal: NodeJS.Signals, text: string) => timers.push(setTimeout(() => { console.error(text); send(signal); }, s * 1000));
  const stop = () => {
    if (over || stopped || interrupted) return;
    stopped = true; ending(); send('SIGTERM');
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
    const code = await done; await heapsRead(o.out);
    // A Pool starts new workers for those that we stopped, for as long as its process still writes. They never got our signal and would stay.
    if (alone && stopped) try { process.kill(-p.pid!, 'SIGKILL'); } catch {}
    return failed ? 1 : code;
  } finally { process.off('SIGINT', ctrlC); paced(); }
}
