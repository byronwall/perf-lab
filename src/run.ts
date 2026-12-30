import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ours, saveInfo, wrote, type RunInfo } from './load.ts';
import type { Again, HeapFile } from './recording.ts';
import { inApp, nativeDone, nativeEnv } from './native.ts';

const RECORD = resolve(import.meta.dirname, '../record');

/** With `heap`, a Node program writes a snapshot of its heap at the end, and a second process with this Node turns it into sums. `stop`: only when somebody stops the program. perfly makes this file when it does. */
export function recorderEnv(out: string, light = false, heap = false, stop?: string): NodeJS.ProcessEnv {
  const e = process.env;
  return { ...e, PERFLY_OUT: resolve(out), PERFLY_HOME: process.cwd(), ...(light ? { PERFLY_MODE: 'light' } : {}), ...(heap ? { PERFLY_HEAP: process.execPath } : {}), ...(stop ? { PERFLY_HEAP_WHEN: stop } : {}),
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

/** Writes run.json, and measures the pace of the machine until the function that it returns is called. */
export function pace(out: string, what: Pick<RunInfo, 'title' | 'command' | 'again'>): () => void {
  const info: RunInfo = { ...what, date: new Date().toISOString(), machine: `${cpus()[0].model}, ${cpus().length} cores`, pace: [] };
  for (let i = 0; i < 30; i++) { loop(); objects(); } // compiled before the first one counts
  saveInfo(out, info); // before the timer, which would keep us alive when this fails
  const beat = setInterval(() => { const at = (performance.timeOrigin + performance.now()) * 1000; info.pace!.push([Math.round(at), loop(), objects()]); }, 100);
  return () => { clearInterval(beat); saveInfo(out, info); };
}

/** Makes the folder, without the files of an older recording. */
export function empty(out: string) { mkdirSync(out, { recursive: true }); for (const f of readdirSync(out)) if (ours(out, f)) rmSync(join(out, f)); }

/** Whether a snapshot is still to be read. */
export const heapsLeft = (out: string) => readdirSync(out).some(f => f.startsWith('busy-') && ours(out, f));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Waits until each snapshot is read. Its reader, or the program that wrote it, can also end without an answer. */
export async function heapsRead(out: string, most = 60_000) {
  for (const f of readdirSync(out).filter(f => f.startsWith('busy-') && ours(out, f))) {
    const file = join(out, f), heap = join(out, `heap-${f.slice(5)}.json`), end = Date.now() + most, pid = () => +readFileSync(file, 'utf8');
    while (!existsSync(heap) && alive(pid()) && Date.now() < end) await sleep(20);
    // A reader that hangs is ours to stop. While the file still has the pid of the program, that one writes.
    if (!existsSync(heap) && pid() > 0 && pid() !== +f.slice(5)) try { process.kill(pid(), 'SIGKILL'); } catch {}
    if (!existsSync(heap)) writeFileSync(heap, JSON.stringify({ failed: 'its reading was stopped' } satisfies HeapFile));
    rmSync(file);
  }
}

export type Options = { out: string; title?: string; light?: boolean; /** A snapshot of the heap at the end: always, or never. Without this, only of a program that is stopped. */ heap?: boolean; /** Run this against the server, then stop the server. */ drive?: string | (() => Promise<void>); /** The server is ready when this port answers. */ port?: number; seconds?: number; /** Also record a native program: its stacks and its waits. */ native?: boolean; again?: Again };

/** Runs a command with the recorder loaded, and returns its exit code, or the signal that ended it, when it has written its files. A heap snapshot can still be read then: see `heapsRead`. A program that we stopped returns 0. */
export async function record(cmd: string[], o: Options): Promise<number | NodeJS.Signals> {
  if (o.native) cmd = inApp(cmd);
  empty(o.out);
  if (o.drive && o.port && await open(o.port)) throw new Error(`port ${o.port} is already in use, so the requests would go to another program`);
  const paced = pace(o.out, { title: o.title ?? cmd.join(' '), command: cmd.join(' '), again: o.again });
  const alone = !!(o.drive || o.seconds); // its own process group, so that stopping it also stops what a wrapper started
  const stopping = join(tmpdir(), `perfly-stop-${process.pid}-${Date.now()}`); process.on('exit', () => rmSync(stopping, { force: true })); // a child can look for it after the command has ended
  const native = o.native ? await nativeEnv(o.out) : undefined, began = Date.now() * 1000;
  const finish = async () => { paced(); if (native && 'end' in native) { await native.end(); native.close(); } };
  let p: ChildProcess; try { p = spawn(cmd[0], cmd.slice(1), { env: { ...recorderEnv(o.out, o.light, o.heap ?? !o.light, o.heap ? undefined : stopping), ...(native && 'env' in native ? native.env : {}) }, stdio: 'inherit', detached: alone }); } catch (e) { await finish(); throw e; } // for example too many arguments
  let endedAt = 0, over = false, failed = false, stopped = false, interrupted = false;
  const sent = new Set<NodeJS.Signals>();
  // Ctrl-C and a kill from outside are not ours: the caller must see them. After SIGUSR2 the Node recorder writes its file, then kills its program.
  const byUs = (s: NodeJS.Signals) => stopped && (sent.has(s) || (s === 'SIGKILL' && sent.has('SIGUSR2') && wrote(o.out, p.pid)));
  const done = new Promise<number | NodeJS.Signals>((ok, no) => { p.once('error', no); p.once('exit', (c, s) => { over = true; endedAt = Date.now() * 1000; ok(c ?? (byUs(s!) ? 0 : s!)); }); });
  const timers: NodeJS.Timeout[] = []; void done.finally(() => timers.forEach(clearTimeout)).catch(() => {});
  const send = (signal: NodeJS.Signals) => { sent.add(signal); try { process.kill(alone ? -p.pid! : p.pid!, signal); } catch {} };
  const later = (s: number, signal: NodeJS.Signals, text: string) => timers.push(setTimeout(() => { console.error(text); send(signal); }, s * 1000));
  const stop = () => {
    if (over || stopped || interrupted) return;
    stopped = true; try { writeFileSync(stopping, ''); } catch {} send('SIGTERM');
    later(5, 'SIGUSR2', 'The program did not stop in 5 s. The recorder writes its file and ends it.');
    later(35, 'SIGKILL', 'The program still ran after 35 s, so it was killed. Its recording may be missing.');
  };
  // Ctrl-C reaches the program itself, or we pass it on to its own group. Then the program ends as it wants to, and we stay to read what it wrote.
  const ctrlC = () => { if (alone && !over) { interrupted = !stopped; try { process.kill(-p.pid!, 'SIGINT'); } catch {} } };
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
    if (native) nativeDone(o.out, { pid: p.pid!, cmd, start: began, end: endedAt, bad: code !== 0, ...('end' in native ? await native.end() : native) });
    return failed ? 1 : code;
  } finally {
    process.off('SIGINT', ctrlC); await finish();
  }
}
