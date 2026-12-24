// What the programs share. Each job prints its own time at the end, so the runner can check the recording against it.
import { root } from '../../sdk/js/index.js';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const burn = ms => { const end = performance.now() + ms; while (performance.now() < end); };

const own = [];
export const job = (name, fn) => root(name, {}, async () => { const t = performance.now(); try { return await fn(); } finally { own.push([name, performance.now() - t]); } });
process.on('exit', () => { for (const [name, ms] of own) console.log('own', name, ms.toFixed(2)); });

/** The same file is the caller and, with a last argument `server`, the service that it forks. */
export const isServer = process.argv.at(-1) === 'server';
export function serve(handler) {
  const server = createServer(handler).listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.once('message', () => server.close(() => process.disconnect()));
}
export async function service(file) {
  const child = fork(new URL(file), [...process.argv.slice(2), 'server']), [port] = await once(child, 'message');
  return { port, url: `http://127.0.0.1:${port}/`, stop: () => child.send('stop') };
}
/** The first fetch of a process loads the client. That is not a part of the proof. */
export const warm = url => job('warm', async () => { await (await fetch(url + 'warm')).text(); });
