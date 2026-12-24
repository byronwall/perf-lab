// The service streams 10 chunks, one every N ms. The client reads each one as it comes.
import { job, isServer, serve, service, sleep, warm } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => {
  if (q.url !== '/warm') for (let i = 0; i < 10; i++) { await sleep(n); s.write(`chunk ${i}\n`); }
  s.end();
});
else {
  const s = await service(import.meta.url);
  await warm(s.url);
  await job('caller', async () => { let size = 0; for await (const c of (await fetch(s.url + 'feed')).body) size += c.length; if (size !== 80) throw new Error(`${size} bytes`); });
  s.stop();
}
