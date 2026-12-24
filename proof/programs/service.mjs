// The service answers after N ms.
import { job, isServer, serve, service, sleep, warm } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => { if (q.url !== '/warm') await sleep(n); s.end('ok'); });
else {
  const s = await service(import.meta.url);
  await warm(s.url);
  await job('caller', async () => { await (await fetch(s.url + 'price')).text(); await sleep(20); });
  s.stop();
}
