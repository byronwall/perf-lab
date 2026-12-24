/** Writes the recording as one HTML file: the built page, the recording, its findings and the source lines that they point to. */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { analyze, site, spot, stackOf, type Analysis, type Change, type Finding } from './engine/index.ts';
import { compare } from './compare.ts';
import { load } from './load.ts';
import type { PageData, Source } from '../page/src/shape.ts';
import { LISTS, pack } from '../page/src/pack.ts';
import { lost } from '../page/src/lost.ts';
import { near } from '../page/src/near.ts';

const TEMPLATE = resolve(import.meta.dirname, '../page/dist/index.html'), AROUND = 6, CAP = 400_000;

/** The lines around each place, findings first, then the places that waited or were sampled, until the cap. */
function sources(a: Analysis): Record<string, Source[]> {
  const { rec } = a, want = new Set<number>(), files = new Map<string, string[] | null>(), keep = new Map<string, Set<number>>();
  for (const f of a.findings()) for (const e of f.evidence) { if (e.frame !== undefined && e.frame >= 0) want.add(e.frame); if (e.node !== undefined && e.node >= 0) { want.add(site(rec, rec.nodes[e.node].stack)); want.add(spot(a.graph, stackOf(a.graph, e.node))?.frame ?? -1); want.add(near(a, e.node)); } }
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

/** What to call a function with no name: what it is given to, or the name it is kept under. A frame is on a line inside the function or
 *  on the line where it starts, so this looks up from there to the line that opens it. With neither: the text of the line. */
function nameless(text: string[], line: number): string {
  const inset = (t: string) => t.length - t.trimStart().length, opens = /(?:=>|\bfunction\b[^{]*\)|\blambda\b[^:]*:)/;
  let deep = Infinity;
  for (let n = line - 1; n >= Math.max(0, line - 400); n--) {
    const t = text[n] ?? ''; if (!t.trim() || (n < line - 1 && inset(t) >= deep)) continue;
    deep = Math.min(deep, inset(t));
    if (!opens.test(t) || (n < line - 1 && !/[{(\[,]\s*(?:\/\/.*)?$/.test(t))) continue;
    const head = t.slice(0, t.search(/(?:async\s*)?(?:function\b|lambda\b|\([^()]*\)(?:\s*:\s*[\w<>[\] |]+)?\s*=>|[\w$]+\s*=>)(?!.*(?:=>|\bfunction\b|\blambda\b))/)).trimEnd();
    const given = /([\w$.]+)(?:<[^<>]*>)?\((['"`][^'"`]{1,30}['"`])?[^()]*$/.exec(head), kept = /([\w$.]+)\s*(?::[^=]+)?[=:]\s*$/.exec(head);
    if (kept) return kept[1]; if (given) return `callback of ${given[1]}${given[2] ? `(${given[2]})` : ''}`;
    break;
  }
  if (line === 1) return 'top level';
  const own = (text[line - 1] ?? '').trim(); return own.length > 44 ? `${own.slice(0, 43)}…` : own;
}
function names({ rec }: Analysis): Record<number, string> {
  const files = new Map<string, string[]>(), out: Record<number, string> = {};
  rec.frames.forEach((f, i) => {
    if (f.kind !== 'own' || !/^$|(^|\.)[(<]?(anonymous|module|lambda)[)>]?$/.test(f.name) || !isAbsolute(f.file) || f.line < 1) return;
    let t = files.get(f.file); if (!t) { t = []; try { if (statSync(f.file).mtimeMs <= Date.parse(rec.meta.date) + 1000) t = readFileSync(f.file, 'utf8').split('\n'); } catch {} files.set(f.file, t); }
    const name = nameless(t, f.line); if (name) out[i] = name;
  });
  return out;
}

/** Files of the user's code that changed after the recording began: their lines are not the lines that ran. */
const changed = ({ rec }: Analysis) => [...new Set(rec.frames.filter(f => f.kind === 'own' && isAbsolute(f.file)).map(f => f.file))].filter(f => { try { return statSync(f).mtimeMs > Date.parse(rec.meta.date) + 1000; } catch { return false; } });

/** The first findings fixed one after the other: what all requests save after each step. Stops after about 4 s. */
function order(a: Analysis): PageData['order'] {
  const out: PageData['order'] = [], t0 = Date.now(), changes: Change[] = [];
  for (const f of a.findings().filter(f => f.change && !f.minor).slice(0, 7)) {
    if (Date.now() - t0 > 4000) break;
    const r = a.replay([...changes, ...f.change!]); if (r.invalid) continue;
    let total = 0, sure = 0; a.rec.roots.forEach((_, i) => { const o = r.of(i), us = lost(o) ? 0 : o.saves; total += us; if (o.verdict === 'replay') sure += us; });
    const had = out.at(-1)?.total ?? 0; if (total < had + 100) continue;
    changes.push(...f.change!); out.push({ id: f.id, total, sure: sure > total * 0.5 });
  }
  return out;
}

/** Writes `page.html` into the folder of a recording and returns its path. `before`: a folder to compare it with; the page then holds both. */
export function writePage(dir: string, a: Analysis = analyze(load(dir)), before?: string): string {
  if (!existsSync(TEMPLATE)) throw new Error('the page is not built. Run `pnpm build` once in the perf-lab folder.');
  const b = before === undefined ? undefined : analyze(load(before)), all = b && compare(b, a), word = (f: Finding, m: Record<number, string>, x: Analysis) => { const c = f.change?.[0], fn = c && 'speed' in c ? c.speed.fn : c && 'away' in c ? (c as { away: { fn?: number } }).away.fn : undefined, at = fn === undefined ? undefined : x.rec.frames[fn], n = fn === undefined ? undefined : m[fn] ?? (at?.file ? `code at ${basename(at.file)}:${at.line}` : undefined); return n ? f.title.replace(/\(anonymous\)(?! \()/, n) : f.title; }, was = b ? names(b) : {}, is = b ? names(a) : {}, slim = (f: Finding, m: Record<number, string>, x: Analysis): Finding => ({ ...f, title: word(f, m, x), change: undefined, evidence: [], roots: [], cost: [{ root: -1, us: f.cost.reduce((s, c) => s + c.us, 0) }] });
  const both: PageData['compare'] = all && { result: { ...all, gone: all.gone.map(f => slim(f, was, b!)), fresh: all.fresh.map(f => slim(f, is, a)), still: all.still.map(([x, y]) => [slim(x, was, b!), slim(y, is, a)]) }, before: about(b!, before!), after: about(a, dir) };
  const out = join(dir, 'page.html'), page = readFileSync(TEMPLATE, 'utf8').replace('__PERF_LAB_DATA__', () => payload(a, dir, both));
  writeFileSync(out, b ? page.replace('<script id="recording"', () => `<script id="before" type="text/plain">${payload(b, before!, both)}</script>\n<script id="recording"`) : page);
  return out;
}
const about = (a: Analysis, dir: string) => `${a.rec.meta.title}, ${a.rec.meta.date ? new Date(a.rec.meta.date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'no date'} (${dir})`;
/** A recording and all that the page needs beside it, packed. */
function payload(a: Analysis, dir: string, compare: PageData['compare']): string {
  const lists = Object.fromEntries(Object.entries(LISTS).map(([k, near]) => [k, pack(a.rec[k as keyof typeof LISTS], near)]));
  const data = { rec: { ...a.rec, ...lists }, findings: a.findings(), sources: sources(a), names: names(a), dir: resolve(dir), changed: changed(a), story: a.headline(), pairs: a.pairs(), order: order(a), compare } satisfies Record<keyof PageData, unknown>;
  // JSON has no Infinity. A change with k = Infinity removes the thing.
  return gzipSync(JSON.stringify(data, (_, v) => v === Infinity ? '\u221e' : v)).toString('base64');
}
