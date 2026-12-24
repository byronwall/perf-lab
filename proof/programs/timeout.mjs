// The caller gives the service 60 ms. After a timeout it does 100 ms of other work, else 30 ms.
import { job, isServer, serve, service, sleep, warm } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => { if (q.url !== '/warm') await sleep(n); s.end('ok'); });
else {
  const s = await service(import.meta.url);
  await warm(s.url);
  await job('caller', async () => {
    const got = await Promise.race([fetch(s.url + 'price').then(r => r.text()), sleep(60)]);
    await sleep(got === undefined ? 100 : 30);
  });
  s.stop();
}
