// Three waits that do not need each other: `serial` or `parallel`.
import { job, sleep } from './lib.mjs';
await job('order', async () => {
  if (process.argv[2] === 'parallel') await Promise.all([sleep(40), sleep(30), sleep(20)]);
  else { await sleep(40); await sleep(30); await sleep(20); }
});
