// 6 fetches, one after the other, on the kept-alive connection of the global fetch. The service takes N ms for each.
import { job, isServer, serve, service, sleep, warm } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => { if (q.url !== '/warm') await sleep(n); s.end('ok'); });
else {
  const s = await service(import.meta.url);
  await warm(s.url);
  await job('caller', async () => { for (let i = 0; i < 6; i++) await (await fetch(s.url + 'item')).text(); });
  s.stop();
}
