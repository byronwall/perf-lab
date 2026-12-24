// Sends the planted-fault schedule, one scenario after another, so scenarios do not disturb each other.
// Uses node:http with keep-alive off. Prints one JSON line for each request: what a client saw.
import { request } from 'node:http';
const port = +process.argv[2], sleep = ms => new Promise(r => setTimeout(r, ms));
const get = (path, scenario) => new Promise((ok, no) => {
  const t = performance.now(), q = request({ port, host: '127.0.0.1', path: '/' + path, agent: false }, r => { r.resume(); r.on('end', () => { console.log(JSON.stringify({ scenario, path, status: r.statusCode, ms: +(performance.now() - t).toFixed(1) })); ok(); }); });
  q.on('error', no); q.end();
});
const times = (n, path) => Promise.all(Array.from({ length: n }, () => get(path, path)));
await times(3, 'clean');
for (const p of ['serial', 'fanout', 'race', 'threads', 'child', 'chain']) await get(p, p);
await Promise.all([get('victim', 'blocked'), sleep(3).then(() => get('hog', 'blocked'))]);
await times(4, 'lock'); await times(6, 'pool'); await times(3, 'shared');
