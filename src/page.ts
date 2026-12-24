/** Writes the recording as one HTML file: the built page, the recording, its findings and the source lines that they point to. */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { analyze, site, type Analysis } from './engine/index.ts';
import { load } from './load.ts';
import type { PageData, Source } from '../page/src/shape.ts';

const TEMPLATE = resolve(import.meta.dirname, '../page/dist/index.html'), AROUND = 6, CAP = 400_000;

/** The lines around each place, findings first, then the places that waited or were sampled, until the cap. */
function sources(a: Analysis): Record<string, Source[]> {
  const { rec } = a, want = new Set<number>(), files = new Map<string, string[] | null>(), keep = new Map<string, Set<number>>();
  for (const f of a.findings()) for (const e of f.evidence) { if (e.frame !== undefined && e.frame >= 0) want.add(e.frame); if (e.node !== undefined && e.node >= 0) want.add(site(rec, rec.nodes[e.node].stack)); }
  for (const r of a.resources) if (r.site >= 0) want.add(r.site);
  for (const s of rec.samples) want.add(site(rec, s.stack));
  for (const s of rec.stacks) for (const f of s) want.add(f);
  let size = 0;
  for (const i of want) {
    const f = rec.frames[i];
    if (!f || f.kind !== 'own' || !isAbsolute(f.file) || f.line < 1) continue;
    if (!files.has(f.file)) { let t: string[] | null = null; try { t = readFileSync(f.file, 'utf8').split('\n'); } catch {} files.set(f.file, t); }
    const text = files.get(f.file);
    if (!text) continue;
    let set = keep.get(f.file); if (!set) keep.set(f.file, set = new Set());
    for (let n = Math.max(1, f.line - AROUND); n <= Math.min(text.length, f.line + AROUND) && size < CAP; n++) if (!set.has(n)) { set.add(n); size += Math.min(text[n - 1].length, 400); }
  }
  const out: Record<string, Source[]> = {};
  for (const [file, set] of keep) {
    const text = files.get(file)!, list: Source[] = [];
    for (const n of [...set].sort((x, y) => x - y)) { const line = text[n - 1].slice(0, 400), last = list[list.length - 1]; if (last && last.from + last.lines.length === n) last.lines.push(line); else list.push({ from: n, lines: [line] }); }
    out[file] = list;
  }
  return out;
}

/** Files of the user's code that changed after the recording began: their lines are not the lines that ran. */
const changed = ({ rec }: Analysis) => [...new Set(rec.frames.filter(f => f.kind === 'own' && isAbsolute(f.file)).map(f => f.file))].filter(f => { try { return statSync(f).mtimeMs > Date.parse(rec.meta.date) + 1000; } catch { return false; } });

/** Writes `page.html` into the folder of a recording and returns its path. */
export function writePage(dir: string, a: Analysis = analyze(load(dir))): string {
  if (!existsSync(TEMPLATE)) throw new Error('the page is not built. Run `pnpm build` once in the perf-lab folder.');
  const data: PageData = { rec: a.rec, findings: a.findings(), sources: sources(a), dir: resolve(dir), changed: changed(a) };
  // JSON has no Infinity. A change with k = Infinity removes the thing.
  const json = JSON.stringify(data, (_, v) => v === Infinity ? '\u221e' : v), out = join(dir, 'page.html');
  writeFileSync(out, readFileSync(TEMPLATE, 'utf8').replace('__PERF_LAB_DATA__', () => gzipSync(json).toString('base64')));
  return out;
}
