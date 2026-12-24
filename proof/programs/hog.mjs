// 3 requests wait for two short timers each. A fourth burns N ms: on the loop, or in a worker that already runs.
import { once } from 'node:events';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { burn, job, sleep } from './lib.mjs';
if (!isMainThread) parentPort.on('message', ms => { burn(ms); parentPort.postMessage('done'); });
else {
  const n = +process.argv[2], where = process.argv[3];
  const worker = where ? new Worker(new URL(import.meta.url)) : undefined;
  if (worker) { worker.postMessage(1); await once(worker, 'message'); }
  const crunch = async () => { if (where !== 'worker') return burn(n); worker.postMessage(n); await once(worker, 'message'); };
  await Promise.all([
    job('hog', async () => { await sleep(5); await crunch(); await sleep(10); }),
    ...[0, 1, 2].map(() => job('victim', async () => { await sleep(20); await sleep(20); })),
  ]);
  await worker?.terminate();
}
