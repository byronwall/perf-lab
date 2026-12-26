/** Draws one finding, or what a change did, as PNG and SVG. The built page draws it, and Chrome's own flags write the file. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyze, fnName, site, type Analysis, type Finding } from './engine/index.ts';
import { chromePath } from './browser.ts';
import { compare, headline } from './compare.ts';
import { load } from './load.ts';
import { PRODUCT } from './name.ts';
import { changed, TEMPLATE, writePage } from './page.ts';
import type { Picture } from '../page/src/shape.ts';

const SIZE = [1200, 630];
type Of<T extends Picture['of']> = Omit<Extract<Picture, { of: T }>, 'theme' | 'product' | 'date' | 'machine' | 'link'>;

function ofFinding(a: Analysis, f: Finding): Of<'finding'> {
  const { rec } = a, hot = new Set(f.roots), spots = new Map<string, [number, number, 0 | 1]>(), ended = rec.roots.flatMap((r, i) => r.t1 >= 0 ? [i] : []), pace = (rec.meta.pace ?? []).map(p => p[1]).sort((x, y) => x - y);
  // Events that would lie on the same spot of the picture are one spot, so its size does not grow with the recording.
  for (const i of ended) { const r = rec.roots[i], us = r.t1 - r.t0, key = `${Math.round(r.t0 / rec.meta.end * 250)} ${Math.round(Math.log10(us + 1) * 50)}`; if (!spots.has(key) || hot.has(i)) spots.set(key, [r.t0, us, hot.has(i) ? 1 : 0]); }
  const own = (i: number) => rec.frames[i]?.kind === 'own' && rec.frames[i].line > 0, at = f.evidence.map(e => e.frame !== undefined && own(e.frame) ? e.frame : e.node !== undefined && e.node >= 0 ? site(rec, rec.nodes[e.node].stack) : -1).find(own), fr = at === undefined ? undefined : rec.frames[at];
  let text = ''; if (fr && !changed(a).includes(fr.file)) try { text = readFileSync(fr.file, 'utf8').split('\n')[fr.line - 1]?.trim().slice(0, 300) ?? ''; } catch {}
  const L = f.exemplar < 0 ? undefined : a.ledger(f.exemplar);
  return { of: 'finding', title: rec.meta.title, command: rec.meta.command, finding: { ...f, change: undefined, cost: [] }, findings: a.findings().length, end: rec.meta.end, events: ended.length, spots: [...spots.values()], slow: pace.length ? pace.reduce((s, x) => s + x, 0) / pace.length / pace[Math.floor(pace.length / 10)] : 0,
    example: L && { name: rec.roots[f.exemplar].name, root: f.exemplar, us: L.t1 - L.t0, at: [f.at[0] - L.t0, f.at[1] - L.t0], segs: L.segs.map(s => [s.t0 - L.t0, s.t1 - L.t0, s.cause]) }, code: fr && { name: fnName(rec, at!), file: fr.file.split('/').slice(-2).join('/'), line: fr.line, text } };
}

/** Writes four files into the folder of the recording: PNG and SVG, light and dark. `before`: an earlier recording; the picture is then what changed. */
export function draw(dir: string, o: { finding?: string; before?: string }): { files: string[]; link: string; says: string } {
  const chrome = chromePath(); if (!existsSync(TEMPLATE)) throw new Error('the page is not built. Run `pnpm build` once in the perfly folder.');
  const a = analyze(load(dir)), b = o.before === undefined ? undefined : analyze(load(o.before)), page = join(dir, 'page.html');
  const f = b ? undefined : a.findings().find(f => f.id === (o.finding ?? 'F1')); if (!b && !f) throw new Error(o.finding ? `there is no finding ${o.finding}. \`explain ${dir} --all\` lists them.` : 'the recording has no finding');
  if (b || !existsSync(page)) writePage(dir, a, o.before);
  const hash = b ? '#v=compare' : `#f=${f!.id}`, what = b ? { of: 'change' as const, titles: [b.rec.meta.title, a.rec.meta.title] as [string, string], result: compare(b, a) } : ofFinding(a, f!);
  const more = { product: PRODUCT, link: `page.html${hash}`, machine: a.rec.meta.machine, date: a.rec.meta.date ? new Date(a.rec.meta.date).toLocaleDateString('en-US', { dateStyle: 'medium' }) : '' };
  const tmp = mkdtempSync(join(tmpdir(), 'perfly-picture-')), html = join(tmp, 'picture.html'), template = readFileSync(TEMPLATE, 'utf8'), files: string[] = [];
  const run = (...args: string[]) => execFileSync(chrome, ['--headless', `--user-data-dir=${join(tmp, 'chrome')}`, '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', `--window-size=${SIZE}`, '--virtual-time-budget=5000', ...args, pathToFileURL(html).href], { maxBuffer: 64e6, timeout: 120_000, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  try {
    for (const theme of ['light', 'dark'] as const) {
      const out = join(dir, `picture-${b ? 'change' : f!.id}-${theme}`), data = JSON.stringify({ ...what, ...more, theme } satisfies Picture).replaceAll('<', '\\u003c');
      writeFileSync(html, template.replace('__PERFLY_DATA__', () => `picture:${data}`));
      const svg = /<svg[^>]*id="picture"[\s\S]*?<\/svg>/.exec(run('--dump-dom'))?.[0]; if (!svg) throw new Error('Chrome did not draw the picture');
      writeFileSync(`${out}.svg`, svg.replace(' id="picture"', '').replaceAll('&nbsp;', '&#160;')); // Chrome writes HTML, and XML has no name for this space
      run('--force-device-scale-factor=2', `--screenshot=${resolve(out)}.png`); files.push(`${out}.png`, `${out}.svg`);
    }
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
  return { files, link: pathToFileURL(resolve(page)).href + hash, says: b ? headline(compare(b, a)).title : f!.title };
}
