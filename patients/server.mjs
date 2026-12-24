// A stock server with planted faults. It must never import anything from this repository: the recorder has to find each cause unaided.
// Every route's true cause is in truth.json.
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const derive = promisify(pbkdf2), run = promisify(execFile);
function burn(ms) { const end = performance.now() + ms; let x = 0; while (performance.now() < end) x += Math.sqrt(x + 1); return x; }

class Mutex {
  waiting = []; held = false;
  async acquire() { if (!this.held) { this.held = true; return; } await new Promise(r => this.waiting.push(r)); }
  release() { const next = this.waiting.shift(); if (next) next(); else this.held = false; }
}
class Pool {
  waiting = [];
  constructor(n) { this.free = Array.from({ length: n }, (_, id) => ({ id })); }
  async take() { return this.free.pop() ?? new Promise(r => this.waiting.push(r)); }
  give(c) { const next = this.waiting.shift(); if (next) next(c); else this.free.push(c); }
}
const ledger = new Mutex(), db = new Pool(2);
async function query(ms) { const c = await db.take(); try { await sleep(ms); return c.id; } finally { db.give(c); } }
let shared;
function rates() { return shared ??= sleep(90).then(() => { shared = undefined; return 1; }); }

const routes = {
  async clean() { await sleep(20); },
  async serial() { await loadUser(); await loadOrders(); await loadPrices(); },
  async fanout() { await Promise.all([sleep(10), sleep(15), slowShard(), sleep(12)]); },
  async race() { await Promise.race([sleep(30), sleep(200)]); },
  async hog() { buildReport(120); },
  async victim() { await sleep(10); },
  async lock() { await ledger.acquire(); try { await sleep(40); } finally { ledger.release(); } },
  async pool() { await query(50); },
  async shared() { await rates(); },
  async threads() { await Promise.all(Array.from({ length: 8 }, () => derive('pw', 'salt', 200_000, 64, 'sha512'))); },
  async child() { await run('/bin/sleep', ['0.08']); },
  async chain() { for (let i = 0; i < 20; i++) { await null; burn(4); } },
};
async function loadUser() { await sleep(30); }
async function loadOrders() { await sleep(50); }
async function loadPrices() { await sleep(40); }
async function slowShard() { await sleep(100); }
function buildReport(ms) { return burn(ms); }

const server = createServer(async (req, res) => {
  const route = routes[req.url.slice(1)];
  if (!route) { res.statusCode = 404; return res.end(); }
  try { await route(); res.end('ok\n'); } catch (e) { res.statusCode = 500; res.end(String(e)); }
});
server.listen(+(process.env.PORT ?? 0), '127.0.0.1', () => console.log(`listening ${server.address().port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
