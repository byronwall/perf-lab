/** node site/shoot.ts [--images]: opens site/dist in Chrome under /perf-lab/, checks it, and saves a picture of each width in tmp/site-look.
 *  --images first makes the pictures that the site shows (site/images), then needs `node site/build.ts` again. Takes about 20 s. */
import { createServer } from 'node:http';
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

const site = import.meta.dirname, dist = join(site, 'dist'), look = resolve(site, '../tmp/site-look'), TYPE: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
mkdirSync(look, { recursive: true }); mkdirSync(join(site, 'images'), { recursive: true });
const server = createServer((q, s) => { let f = decodeURIComponent(new URL(q.url!, 'http://x').pathname); if (!f.startsWith('/perf-lab/')) { s.statusCode = 404; return s.end(); } f = join(dist, f.slice(10)); if (f.endsWith('/') || !extname(f)) f = join(f, 'index.html'); if (!existsSync(f)) { s.statusCode = 404; return s.end(); } s.setHeader('content-type', TYPE[extname(f)] ?? 'application/octet-stream'); s.end(readFileSync(f)); });
await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/perf-lab/`;
const shell = process.env.CHROME ?? globSync(`${homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell`).sort().at(-1);
const browser = await chromium.launch({ executablePath: shell, args: ['--use-mock-keychain', '--password-store=basic'] }), bad: string[] = [];
async function open(width: number, height: number, colorScheme: 'light' | 'dark', path = '', deviceScaleFactor = 1): Promise<Page> {
  const p = await (await browser.newContext({ viewport: { width, height }, colorScheme, deviceScaleFactor })).newPage();
  p.on('pageerror', e => bad.push(`${width}: ${e.message}`)); p.on('console', m => { if (m.type() === 'error') bad.push(`${width}: ${m.text()}`); }); p.on('response', r => { if (r.status() >= 400) bad.push(`${width}: ${r.status()} ${r.url()}`); });
  await p.goto(base + path); await p.waitForTimeout(1500); return p;
}
const save = async (p: Page, file: string, box?: { x: number; y: number; width: number; height: number }) => {
  const png = await p.screenshot({ clip: box }); if (!file.endsWith('.webp')) return writeFileSync(file, png);
  const url = await p.evaluate(async b => { const i = new Image(); i.src = `data:image/png;base64,${b}`; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; c.getContext('2d')!.drawImage(i, 0, 0); return c.toDataURL('image/webp', .9); }, png.toString('base64'));
  writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
};

if (process.argv.includes('--images')) {
  const id = /data-hash="(r=\d+)"/.exec(readFileSync(join(dist, 'index.html'), 'utf8'))![1];
  for (const c of ['light', 'dark'] as const) { const p = await open(1280, 620, c, `demo/#${id}`, 2); await save(p, join(site, 'images', c === 'dark' ? 'event-dark.webp' : 'event.webp')); }
  const p = await open(1200, 630, 'light'); await save(p, join(site, 'images/og.png'));
} else {
  await Promise.all(([[1440, 900, 'light'], [1440, 900, 'dark'], [1920, 1080, 'light'], [1125, 800, 'light'], [800, 900, 'light'], [390, 844, 'light'], [390, 844, 'dark']] as const).map(async ([w, h, c]) => {
    const p = await open(w, h, c), name = `${w}-${c}`; await save(p, join(look, `${name}.png`));
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (wide > 0) bad.push(`${name}: ${wide} px too wide`);
    if (w >= 1125) { const end = await p.evaluate(() => document.querySelector('.frame')!.getBoundingClientRect().bottom); if (end > h) bad.push(`${name}: the demo ends ${Math.round(end - h)} px below the window`); }
    await p.evaluate(() => { for (const i of document.images) i.loading = 'eager'; }); await p.screenshot({ path: join(look, `${name}-full.png`), fullPage: true }); await p.context().close();
  }));
  const p = await open(1440, 900, 'light'), top = () => p.evaluate(() => document.querySelector('.under')!.getBoundingClientRect().top), was = await top();
  for (const [i, key] of (['ArrowRight', 'ArrowRight', 'Home', 'End'] as const).entries()) {
    if (!i) await p.locator('#t1').focus(); await p.keyboard.press(key); await p.waitForTimeout(900);
    const [hash, want] = await p.evaluate(() => [document.querySelector('iframe')!.contentWindow!.location.hash.slice(1), (document.activeElement as HTMLElement).dataset.hash]); if (hash !== want) bad.push(`step ${i}: the demo is at ${hash}, not ${want}`);
    if (Math.abs(await top() - was) > .5) bad.push(`step ${i} moved the page`); await p.screenshot({ path: join(look, `step-${i}.png`) });
  }
  { const q = await open(1440, 900, 'light', '?step=slow'), [hash, want] = await q.evaluate(() => [document.querySelector('iframe')!.contentWindow!.location.hash.slice(1), (document.querySelector('[aria-selected=true]') as HTMLElement).dataset.hash]); if (!want || hash !== want) bad.push(`?step=slow opens ${hash}, not ${want}`); await q.context().close(); }
  const links = await p.evaluate(() => { const l = [...document.querySelectorAll('a[href]')].map(a => (a as HTMLAnchorElement).href); return { l: [...new Set(l)], lost: [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href')!).filter(h => !document.querySelector(h)) }; });
  bad.push(...links.lost.map(x => `no target for ${x}`));
  await Promise.all(links.l.filter(x => !x.includes('#')).map(async x => { const r = await fetch(x, { redirect: 'follow' }).catch(() => undefined); if (!r?.ok) bad.push(`${r?.status ?? 'no answer'} ${x}`); }));
}
await browser.close(); server.close(); console.log(bad.length ? bad.join('\n') : 'All checks pass.'); process.exitCode = bad.length ? 1 : 0;
