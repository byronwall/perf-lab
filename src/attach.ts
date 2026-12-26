/** Records a Node program that already runs, through its inspector. The program does not restart and goes on afterwards. */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { empty, heapsRead, pace } from './run.ts';
import type { Again } from './recording.ts';

const lsof = (...a: string[]) => { try { return execFileSync('lsof', ['-nP', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return String((e as { stdout?: string }).stdout ?? ''); } };
const ports = (pid: number) => [...new Set([...lsof('-a', '-p', `${pid}`, '-iTCP', '-sTCP:LISTEN', '-Fn').matchAll(/:(\d+)$/gm)].map(m => +m[1]))];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** `4880` is a process, `:4880` is what listens on that port. */
function find(target: string): number {
  if (!target.startsWith(':')) { if (!/^\d+$/.test(target)) throw new Error(`${target} is no process id. For a port, write :${target}`); return +target; }
  const pids = [...lsof(`-iTCP${target}`, '-sTCP:LISTEN', '-Fp').matchAll(/^p(\d+)$/gm)].map(m => +m[1]);
  if (!pids.length) throw new Error(`nothing listens on port ${target.slice(1)}`);
  if (pids.length > 1) throw new Error(`more than one process listens on port ${target.slice(1)}: ${pids.join(', ')}. Give the process id.`);
  return pids[0];
}

async function inspector(at: number[]): Promise<string | undefined> {
  for (const p of at) try {
    const list = await (await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(500) })).json();
    if (list[0]?.webSocketDebuggerUrl) return list[0].webSocketDebuggerUrl;
  } catch {}
}

export type Attach = { out: string; title?: string; seconds?: number; light?: boolean; noHeap?: boolean; drive?: string; again?: Again };
export async function attach(target: string, o: Attach): Promise<void> {
  const pid = find(target), exe = /^n(.*)$/m.exec(lsof('-a', '-p', `${pid}`, '-d', 'txt', '-Fn'))?.[1] ?? '';
  // SIGUSR1 opens the inspector of Node, and ends most other programs.
  if (!/^node(js)?\b/.test(basename(exe))) throw new Error(`process ${pid} is ${exe ? basename(exe) : 'not there'}, not node. Attach works with Node only. Start other programs with: perfly why -- CMD`);
  let url = await inspector(ports(pid)); const opened = !url;
  if (!url) {
    const old = ports(pid); process.kill(pid, 'SIGUSR1');
    for (let i = 0; i < 40 && !url; i++) { await sleep(50); url = await inspector(ports(pid).filter(p => !old.includes(p))); }
    if (!url) throw new Error(`process ${pid} did not open its inspector. Another program may have port 9229.`);
  }
  empty(o.out);
  const ws = new WebSocket(url); let n = 0; const waits = new Map<number, (m: any) => void>();
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('the inspector refused the connection')); });
  ws.onmessage = e => { const m = JSON.parse(String(e.data)); waits.get(m.id)?.(m); waits.delete(m.id); };
  const gone = new Promise<never>((_, no) => { ws.onclose = () => no(new Error('the program ended while it was recorded')); }); gone.catch(() => {});
  const run = async (expression: string) => {
    const id = ++n, r = await Promise.race([gone, new Promise<any>(ok => { waits.set(id, ok); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); })]);
    if (r.error || r.result.exceptionDetails) throw new Error(`the recorder did not start: ${r.error?.message ?? r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}`);
    return r.result.result.value;
  };
  const env = { PERFLY_OUT: resolve(o.out), PERFLY_ATTACH: '1', ...(o.light ? { PERFLY_MODE: 'light' } : o.noHeap ? {} : { PERFLY_HEAP: process.execPath }) };
  const file = `file://${encodeURI(resolve(import.meta.dirname, '../record/node.mjs'))}?${Date.now()}`; // a new copy each time
  const command = await run(`(async () => {
    const vm = process.getBuiltinModule('vm'), env = ${JSON.stringify(env)};
    Object.assign(process.env, env);
    try { await new vm.Script(${JSON.stringify(`import(${JSON.stringify(file)})`)}, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).runInThisContext(); }
    finally { for (const k in env) delete process.env[k]; }
    return process.argv.map(a => a.split('/').at(-1)).join(' ');
  })()`);
  const done = pace(o.out, { title: o.title ?? command, command: `attached to ${command} (process ${pid})`, again: o.again });
  const stop = new Promise<void>(ok => process.once('SIGINT', () => ok()));
  try {
    if (o.drive) await Promise.race([stop, gone, new Promise<void>(ok => spawn('/bin/sh', ['-c', o.drive!], { stdio: ['ignore', 'inherit', 'inherit'] }).once('exit', () => ok()))]);
    else { console.error(`Recording process ${pid} for ${o.seconds ?? 10} s. Use the app now. Ctrl-C stops sooner.`); await Promise.race([stop, gone, sleep((o.seconds ?? 10) * 1000)]); }
    await run(`globalThis[Symbol.for('perfly')].stop(), 1`);
    if (opened) await run(`setTimeout(() => process.getBuiltinModule('inspector').close(), 100).unref(), 1`);
  } finally { done(); ws.close(); }
  if (!existsSync(join(o.out, `proc-${pid}.json`))) throw new Error(`the recorder wrote no file. Look for failed-${pid}.txt in ${o.out}`);
  await heapsRead(o.out);
}
