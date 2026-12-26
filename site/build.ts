/** node site/build.ts: writes site/dist. Run `pnpm site` to build the page of the tool first.
 *  Every number on the site comes from site/demo/shop.txt (the recording), site/data (measured results) or the command's own help. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyze, CAUSE_TEXT, type Cause, type Seg } from '../src/engine/index.ts';
import { unpack } from '../page/src/bytes.ts';

const root = resolve(import.meta.dirname, '..'), site = join(root, 'site'), dist = join(site, 'dist');
const read = (f: string) => readFileSync(join(root, f), 'utf8'), esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const one = (n: number) => n.toFixed(1), pct = (n: number) => `${+n.toFixed(2)}%`;

// ---------- the recording ----------
const packed = read('site/demo/shop.txt'), page = await unpack(new Uint8Array(Buffer.from(packed, 'base64'))), a = analyze(page.rec);
const f = a.findings().find(x => /^POST \/import blocked/.test(x.title)); if (!f) throw new Error('the recording has no request that waited for POST /import: run site/record.ts again');
const id = f.exemplar, L = a.ledger(id), total = L.t1 - L.t0, r = page.rec.roots[id];
type Group = 'blocked' | 'outside' | 'work' | 'gc';
const group = (c: Cause): Group => { const t = CAUSE_TEXT[c]; return /queue|lock|pool|held/.test(t) ? 'blocked' : /garbage/.test(t) ? 'gc' : /own code/.test(t) ? 'work' : 'outside'; };
const spans: { g: Group; t0: number; t1: number }[] = [];
for (const s of L.segs as Seg[]) { const g = group(s.cause), last = spans.at(-1); if (last && (last.g === g || s.t1 - s.t0 < total / 400)) last.t1 = s.t1; else spans.push({ g, t0: s.t0, t1: s.t1 }); }
const bar = (list: typeof spans) => list.map(s => `<i class="${s.g}" style="left:${pct((s.t0 - L.t0) / total * 100)};width:${pct((s.t1 - s.t0) / total * 100)}"></i>`).join('');
const behind = L.segs.filter(s => group(s.cause) === 'blocked').reduce((n, s) => n + s.t1 - s.t0, 0);
const shop = a.groups().find(g => g.name === r.name)!;

// ---------- the proof ----------
type Row = { name: string; before: number; after: number; low: number; high: number; refused: boolean };
const proof = read('site/data/proof.txt'), rows: Row[] = [];
for (const l of proof.split('\n')) {
  const m = /^(\S.*?)\s{2,}([\d.]+)\s+([\d.]+) \([\d.]+-[\d.]+\)\s+(-|[\d.]+(?:-[\d.]+)?)\s+\S+\s+(PASS|FAIL)/.exec(l); if (!m) continue;
  if (m[5] === 'FAIL') throw new Error(`the proof has a failure, and the site says that it has none: ${l}`);
  const [low, high = low] = m[4] === '-' ? [NaN] : m[4].split('-').map(Number); rows.push({ name: m[1], before: +m[2], after: +m[3], low, high, refused: m[4] === '-' });
}
const EDIT: Record<string, string> = JSON.parse(read('site/data/edits.json')), held = proof.indexOf('parts-early'), max = Math.max(...rows.map(x => x.before)), at = (n: number) => pct(n / max * 100);
const proofRow = (x: Row) => { const edit = EDIT[x.name]; if (!edit) throw new Error(`site/data/edits.json does not name ${x.name}`);
  return `<tr><th scope="row">${esc(edit)}${proof.indexOf(`\n${x.name} `) >= held - 1 ? '<sup>*</sup>' : ''}</th><td class="plot"><span class="track"><i class="was" style="left:${at(x.after)};width:${at(x.before - x.after)}"></i><b class="before" style="left:${at(x.before)}"></b>${x.refused ? '' : `<b class="said" style="left:${at(x.low)};width:calc(${at(x.high - x.low)} + 3px)"></b>`}<b class="after" style="left:${at(x.after)}"></b></span></td><td class="n">${one(x.before)}</td><td class="n said-n">${x.refused ? 'refused' : x.low === x.high ? one(x.low) : `${one(x.low)}–${one(x.high)}`}</td><td class="n">${one(x.after)}</td></tr>`; };
const judged = rows.filter(x => !x.refused);

// ---------- the first real program ----------
type Measure = { name: string; unit: string; before: number[]; after: number[] };
const median = (l: number[]) => [...l].sort((x, y) => x - y)[l.length >> 1], board: { measures: Measure[] } = JSON.parse(read('site/data/planboard.json'));
const boardRow = (m: Measure) => { const top = Math.max(...m.before, ...m.after) * 1.02, dots = (l: number[], c: string) => `<span class="dots ${c}"><span class="lab">${c === 'was' ? 'Before' : 'After'}</span><span class="track">${l.map(n => `<b style="left:${pct(n / top * 100)}"></b>`).join('')}</span><span class="n">${median(l).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${m.unit}</span></span>`;
  return `<div class="measure"><h3>${esc(m.name)}</h3>${dots(m.before, 'was')}${dots(m.after, 'now')}</div>`; };

// ---------- text that the tool prints ----------
const tool = (...x: string[]) => execFileSync(process.execPath, [join(root, 'src/cli.ts'), ...x], { cwd: root, encoding: 'utf8' });
const help = tool('--help'), finding = [`${f.id}  ${f.title}`, ...f.evidence.slice(0, 1).map(e => `    Evidence   ${(e as { text: string }).text}`)].join('\n');

const values: Record<string, string> = {
  events: page.rec.roots.length.toLocaleString('en-US'), seconds: one(Math.max(...page.rec.roots.map(x => x.t1)) / 1e6),
  id: String(id), fix: f.id, total: one(total / 1000), cpu: one(L.cpu / 1000), typical: one(shop.p50 / 1000), behind: one(behind / 1000), saved: one(f.saving.worst / 1000), then: one((total - f.saving.worst) / 1000), helped: String(f.roots.length),
  barCpu: bar(spans.filter(s => s.g === 'work' || s.g === 'gc')), barAll: bar(spans),
  proofRows: [...rows].sort((x, y) => y.before - x.before).map(proofRow).join('\n'), edits: String(new Set(rows.map(x => x.name.split(':')[0])).size), results: String(rows.length), judged: String(judged.length), refused: String(rows.length - judged.length),
  board: board.measures.map(boardRow).join('\n'), help: esc(help.trim()), finding: esc(finding), commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
};
const fill = (t: string) => t.replace(/\{\{(\w+)\}\}/g, (_, k: string) => { if (!(k in values)) throw new Error(`no value for {{${k}}}`); return values[k]; });

rmSync(dist, { recursive: true, force: true }); mkdirSync(join(dist, 'demo'), { recursive: true });
for (const x of ['site.css', 'site.js', 'icon.svg', 'images']) cpSync(join(site, x), join(dist, x), { recursive: true });
for (const x of ['@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2']) cpSync(join(root, 'node_modules', x), join(dist, x.split('/').at(-1)!));
writeFileSync(join(dist, 'index.html'), fill(read('site/index.html'))); writeFileSync(join(dist, 'llms.txt'), fill(read('site/llms.txt')).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')); writeFileSync(join(dist, '404.html'), fill(read('site/404.html')));
writeFileSync(join(dist, 'demo/index.html'), read('page/dist/index.html').replace('__PERF_LAB_DATA__', () => packed));
if (/\/Users\/|\/var\/folders/.test(read('site/dist/index.html') + JSON.stringify(page))) throw new Error('a local path is in the site');
console.log(`site/dist: GET /shop #${id}, ${values.total} ms, ${values.behind} ms behind other work, ${values.cpu} ms of CPU. ${rows.length} proof rows.`);
