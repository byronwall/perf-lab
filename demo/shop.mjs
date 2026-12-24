// A small shop, made to look like a real app with a tail: a page that is fast in the middle and slow at p95, for four reasons that overlap.
// It has two processes. The page asks the price service over HTTP. Only `note`, `span` and `handoff` come from the SDK.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { handoff, note, resource, root, span } from '../sdk/js/index.js';

const PORT = +(process.env.PORT ?? 4880), sleep = ms => new Promise(r => setTimeout(r, ms));
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

if (process.argv[2] === 'prices') { // the second process
  createServer(async (q, s) => { await sleep(4 + rnd() * 6); if (rnd() < 0.06) await sleep(70); s.end(JSON.stringify({ price: 12 })); }).listen(PORT + 1, '127.0.0.1');
} else {
  const prices = spawn(process.execPath, [import.meta.filename, 'prices'], { env: { ...process.env, PORT }, stdio: 'inherit' });
  const db = new DatabaseSync(':memory:'); db.exec('create table items (id integer primary key, name text, stock int); create table log (at int)');
  const add = db.prepare('insert into items (name, stock) values (?, ?)'); db.exec('begin'); for (let i = 0; i < 60_000; i++) add.run(`item ${i % 977}`, i % 13); db.exec('commit');
  const list = db.prepare('select id, name, stock from items where id > ? limit 40'), search = db.prepare('select count(*) n from items where name like ?');
  const warehouse = resource('warehouse session', 2), cache = new Map(), queue = [];

  async function loadItems(page) { return list.all(page * 40); }
  async function loadPrice() { return (await fetch(`http://127.0.0.1:${PORT + 1}/price`)).json(); }
  async function loadStock(page) { return warehouse.hold(() => sleep(12 + page % 5)); }
  async function loadBanner() { return (await readFile(import.meta.filename, 'utf8')).length; }
  function renderPage(items, price) { let html = ''; for (const i of items) for (let k = 0; k < 120; k++) html += `<li>${i.name} ${price.price * k}</li>`; return html; }

  const routes = {
    async 'GET /'() { return readFile(new URL('page.html', import.meta.url), 'utf8'); },
    async 'GET /shop'(url) {
      const page = +url.searchParams.get('page'), hit = cache.has(page); note({ cache: hit ? 'hit' : 'miss', page });
      const [items, banner] = await Promise.all([loadItems(page), loadBanner()]);
      const price = await loadPrice();
      if (!hit) { await loadStock(page); cache.set(page, true); setTimeout(() => cache.delete(page), 900).unref(); }
      return span('render page', () => renderPage(items, price)) + banner;
    },
    async 'POST /import'() { const rows = parseImport(); note({ rows }); return String(rows); },
    async 'GET /search'(url) { return JSON.stringify(search.get(`%${url.searchParams.get('q')}%`)); },
    async 'POST /thumb'() { const run = handoff(); await new Promise(ok => queue.push(() => run(() => { resizeThumb(); ok(); }))); return 'ok'; },
  };
  function parseImport() { let n = 0; for (let i = 0; i < 9; i++) n += JSON.parse(JSON.stringify(Array.from({ length: 22_000 }, (_, k) => ({ k, name: `row ${k}` })))).length; return n; }
  function resizeThumb() { const end = performance.now() + 9; while (performance.now() < end); }
  setInterval(() => queue.shift()?.(), 15);
  setInterval(() => root('nightly totals', async () => { await sleep(3); db.prepare('select name, sum(stock) from items group by name').all(); }), 700);

  createServer(async (q, s) => {
    const url = new URL(q.url, 'http://x'), route = routes[`${q.method} ${url.pathname}`];
    if (!route) { s.statusCode = 404; return s.end(); }
    try { s.end(await route(url)); } catch (e) { s.statusCode = 500; s.end(String(e)); }
  }).listen(PORT, '127.0.0.1');
  process.on('SIGTERM', () => { prices.kill(); process.exit(0); });
}
