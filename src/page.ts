/** Writes the recording as one HTML file: the built page, the recording, its findings and the source lines that they point to. */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { analyze, site, spot, stackOf, type Analysis } from './engine/index.ts';
import { functionKey } from './engine/cpu.ts';
import { compare } from './compare.ts';
import { briefly } from './disk.ts';
import { load } from './load.ts';
import type { PageData, Source } from '../page/src/shape.ts';
import { LISTS, pack } from '../page/src/pack.ts';
import { near } from '../page/src/near.ts';

export const TEMPLATE = resolve(import.meta.dirname, '../page/dist/index.html'), AROUND = 6, CAP = 400_000;

type Line = { file: string; line: number };
/** The lines around each place, the variables and the findings first, then the places that waited or were sampled, until the cap. */
function sources(a: Analysis): Record<string, Source[]> {
  const { rec } = a, want = new Set<number>(), lines: Line[] = rec.kept.flatMap(k => k.variables.flatMap(v => [v.line, ...v.adds.slice(0, 6)].map(line => ({ file: v.file, line })))), files = new Map<string, string[] | null>(), keep = new Map<string, Set<number>>();
  for (const f of a.findings()) for (const e of f.evidence) { if (e.frame !== undefined && e.frame >= 0) want.add(e.frame); if (e.node !== undefined && e.node >= 0) { want.add(site(rec, rec.nodes[e.node].stack)); want.add(spot(a.graph, stackOf(a.graph, e.node))?.frame ?? -1); want.add(near(a, e.node)); } }
  for (const r of a.resources) if (r.site >= 0) want.add(r.site);
  for (const s of rec.samples) want.add(site(rec, s.stack));
  for (const s of rec.stacks) for (const f of s) want.add(f);
  let size = 0;
  for (const i of want) if (rec.frames[i]?.kind === 'own') lines.push(rec.frames[i]);
  for (const f of lines) {
    if (!isAbsolute(f.file) || f.line < 1) continue;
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

/** A line of a bundle or of data can have millions of letters. It is not searched: that takes minutes, and with many functions on it, it does not say which one ran. */
const LONG = 1000;
/** What to call a function with no name: what it is given to, or the name it is kept under. A frame is on a line inside the function or
 *  on the line where it starts, so this looks up from there to the line that opens it. With neither: the text of the line. A line that is too long to search gives no name. */
export function nameless(text: string[], line: number): string {
  return anonymousSite(text, line).name;
}
export function anonymousSite(text: string[], line: number) {
  const inset = (t: string) => t.length - t.trimStart().length, opens = /(?:=>|\bfunction\b[^{]*\)|\blambda\b[^:]*:)/;
  let deep = Infinity;
  for (let n = line - 1; n >= Math.max(0, line - 400); n--) {
    const t = text[n] ?? ''; if (!t.trim() || (n < line - 1 && inset(t) >= deep)) continue;
    deep = Math.min(deep, inset(t));
    const long = t.length > LONG; if (long && n === line - 1) return { name: '', line };
    if ((!long && !opens.test(t)) || (n < line - 1 && !/[{(\[,]\s*(?:\/\/.*)?$/.test(t.slice(-LONG)))) continue;
    if (long) break;
    const head = t.slice(0, t.search(/(?:async\s*)?(?:function\b|lambda\b|\([^()]*\)(?:\s*:\s*[\w<>[\] |]+)?\s*=>|[\w$]+\s*=>)(?!.*(?:=>|\bfunction\b|\blambda\b))/)).trimEnd();
    const given = /([\w$.]+)(?:<[^<>]*>)?\((['"`][^'"`]{1,30}['"`])?[^()]*$/.exec(head), kept = /([\w$.]+)\s*(?::[^=]+)?[=:]\s*$/.exec(head);
    if (kept) return { name: kept[1], line: n + 1 };
    if (given) return { name: `callback of ${given[1]}${given[2] ? `(${given[2]})` : ''}`, line: n + 1 };
    break;
  }
  if (line === 1) return { name: 'top level', line };
  const own = (text[line - 1] ?? '').trim(); return { name: own.length > 44 ? `${own.slice(0, 43)}…` : own, line };
}
function names({ rec }: Analysis) {
  // A timer can point inside a callback. Link only unsampled sites to a recorded
  // opening line. Two callbacks with the same inferred name stay separate.
  const callbacks: Record<number, number> = {}, sampled = new Map<string, number>();
  const stacks = new Set(rec.samples.map(s => s.stack));
  for (const stack of stacks) for (const i of rec.stacks[stack] ?? []) {
    const f = rec.frames[i];
    if (f.kind === 'own' && f.name === '(anonymous)') sampled.set(functionKey(f), i);
  }
  const files = new Map<string, string[]>(), out: Record<number, string> = {};
  rec.frames.forEach((f, i) => {
    if (f.kind !== 'own' || !/^$|(^|\.)[(<]?(anonymous|module|lambda)[)>]?$/.test(f.name) || !isAbsolute(f.file) || f.line < 1) return;
    let t = files.get(f.file); if (!t) { t = []; try { if (statSync(f.file).mtimeMs <= Date.parse(rec.meta.date) + 1000) t = readFileSync(f.file, 'utf8').split('\n'); } catch {} files.set(f.file, t); }
    const { name, line } = anonymousSite(t, f.line);
    if (name) out[i] = name;
    if (f.name === '(anonymous)' && line !== f.line && !sampled.has(functionKey(f))) {
      const opening = sampled.get(functionKey({ ...f, line }));
      if (opening !== undefined) callbacks[i] = opening;
    }
  });
  return { names: out, callbacks };
}

/** Files of the user's code that changed after the recording began: their lines are not the lines that ran. */
export const changed = ({ rec }: Analysis) => [...new Set([...rec.frames.filter(f => f.kind === 'own'), ...rec.kept.flatMap(k => k.variables)].map(f => f.file).filter(isAbsolute))].filter(f => { try { return statSync(f).mtimeMs > Date.parse(rec.meta.date) + 1000; } catch { return false; } });

/** Whether a file is a page that perfly wrote. */
const isPage = (file: string) => { try { return readFileSync(file, 'utf8').includes('<script id="recording" type="text/plain">'); } catch { return false; } };
/** Whether the folder has a page of perfly. */
export const hasPage = (dir: string) => isPage(join(dir, 'page.html'));
/** Writes `page.html` into the folder of a recording and returns its path. `before`: a folder to compare it with; the page then holds both. */
export function writePage(dir: string, a: Analysis = analyze(load(dir)), before?: string): string {
  if (!existsSync(TEMPLATE)) throw new Error('the page is not built. Run `pnpm build` once in the perfly folder.');
  const b = before === undefined ? undefined : analyze(load(before)), all = b && compare(b, a);
  const both: PageData['compare'] = all && { result: all, before: about(b!, before!), after: about(a, dir) };
  const out = join(dir, 'page.html'); if (existsSync(out) && !isPage(out)) throw new Error(`${out} is not from perfly, so it stays as it is`);
  const page = readFileSync(TEMPLATE, 'utf8').replace('__PERFLY_DATA__', () => payload(a, dir, both));
  writeFileSync(out, b ? page.replace('<script id="recording"', () => `<script id="before" type="text/plain">${payload(b, before!, both)}</script>\n<script id="recording"`) : page);
  return out;
}
const about = (a: Analysis, dir: string) => `${a.rec.meta.title}, ${a.rec.meta.date ? new Date(a.rec.meta.date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'no date'} (${dir})`;
/** A recording and all that the page needs beside it, packed. */
function payload(a: Analysis, dir: string, compare: PageData['compare']): string {
  const lists = Object.fromEntries(Object.entries(LISTS).map(([k, near]) => [k, pack(a.rec[k as keyof typeof LISTS], near)]));
  const data = { rec: { ...a.rec, ...lists, disk: undefined }, disk: briefly(a.rec), findings: a.findings(), sources: sources(a), ...names(a), dir: resolve(dir), changed: changed(a), compare } satisfies Record<keyof PageData, unknown>;
  // JSON has no Infinity. A change with k = Infinity removes the thing.
  return gzipSync(JSON.stringify(data, (_, v) => v === Infinity ? '\u221e' : v)).toString('base64');
}
