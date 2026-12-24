// The service of parts.mjs. The client starts 85 ms of work when the first part arrives, then reads the rest.
import { burn, job, isServer, serve, service, sleep, warm } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => {
  if (q.url === '/warm') return s.end('ok');
  await sleep(n); s.write('head');
  await sleep(40); s.end('body');
});
else {
  const s = await service(import.meta.url);
  await warm(s.url);
  await job('caller', async () => {
    const reader = (await fetch(s.url + 'page')).body.getReader();
    await reader.read();
    burn(85);
    while (!(await reader.read()).done);
  });
  s.stop();
}
