// The service writes the head after N ms and the rest 40 ms later. The client waits for the whole text.
import { job, isServer, serve, service, sleep, warm } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => {
  if (q.url === '/warm') return s.end('ok');
  await sleep(n); s.write('head');
  await sleep(40); s.end('body');
});
else {
  const s = await service(import.meta.url);
  await warm(s.url);
  await job('caller', async () => { await (await fetch(s.url + 'page')).text(); });
  s.stop();
}
