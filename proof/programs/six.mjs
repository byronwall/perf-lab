// 6 requests, one after the other, over one socket that stays open. The service takes N ms for each.
import { Agent, get } from 'node:http';
import { job, isServer, serve, service, sleep } from './lib.mjs';
const n = +process.argv[2];
if (isServer) serve(async (q, s) => { await sleep(n); s.end('ok'); });
else {
  const s = await service(import.meta.url), agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const read = () => new Promise((ok, no) => get({ host: '127.0.0.1', port: s.port, path: '/item', agent }, r => r.resume().once('end', ok)).once('error', no));
  await job('caller', async () => { for (let i = 0; i < 6; i++) await read(); });
  agent.destroy(); s.stop();
}
