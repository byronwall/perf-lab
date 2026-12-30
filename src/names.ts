/** The names that a person wrote, for code that a build made smaller and put in one file. They come from the source maps that the scripts of a page name. */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { SourceMap, type SourceMapping } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Frame, ProcessFile } from './recording.ts';

/** What the page knows of a script that it made from text: how long it is, how it starts, and the map that it names. */
export type Text = { size: number; head: string; map?: string };
export type Names = { maps: Map<string, { map: SourceMap; /** Characters that a bundler put before the code that the map describes. */ shift: number; /** The folder of a map on this disk. */ dir?: string }>; texts: Record<string, Text>; /** Maps that a script names and that could not be read. */ missing: string[] };
export type Place = { name: string; file: string; line: number };

const find = (m: SourceMap, line: number, col: number) => { const e = m.findEntry(line, col) as Partial<SourceMapping> & { name?: string }; return e.originalSource ? e as SourceMapping & { name?: string } : undefined; };
// Vite puts this before a worker that it keeps inside the script of the page.
const VITE = /^\(self\.URL \|\| self\.webkitURL\)\.revokeObjectURL\(self\.location\.href\);/;

/** Reads the map of each script in `used`. `named` says which map a script names. A script that is not there is read. `load` gives the text at an address, with the page's own cookies. */
export async function readNames(used: Set<string>, texts: Record<string, Text>, named: Map<string, string>, load: (url: string) => Promise<string | undefined>): Promise<Names> {
  const bases = [...used].filter(u => /^https?:/.test(u)), read = new Map<string, Promise<SourceMap | undefined>>(), out: Names = { maps: new Map(), texts, missing: [] };
  const get = (u: string) => read.get(u) ?? read.set(u, (async () => { try { const t = u.startsWith('data:') ? await (await fetch(u)).text() : await load(u); return t ? new SourceMap(JSON.parse(t.replace(/^\)\]\}'?[^\n]*\n/, ''))) : undefined; } catch { return undefined; } })()).get(u)!;
  await Promise.all([...used].map(async url => {
    const m = named.get(url) ?? (/^https?:/.test(url) ? [...(await load(url) ?? '').matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1] : undefined); if (!m) return;
    // The address in a worker made from text is relative to the script that has the text. That is one of the page's own.
    const at = [...new Set((/^(blob|data):/.test(url) ? bases : [url]).flatMap(b => { try { return [new URL(m, b).href]; } catch { return []; } }))];
    for (const a of at) { const map = await get(a); if (map) { out.maps.set(url, { map, shift: VITE.exec(texts[url]?.head ?? '')?.[0].length ?? 0 }); return; } }
    if (!out.missing.includes(m.slice(0, 200))) out.missing.push(m.slice(0, 200));
  }));
  return out;
}

/** Gives the place of a function in the source. `line` and `col` count from 1. */
export function placer(names?: Names) {
  const said = new Map<string, string>();
  return (name: string, file: string, line: number, col: number): Place => {
    const m = names?.maps.get(file), l = line - 1, c = col - 1 - (m && l === 0 ? m.shift : 0), e = m && c >= 0 ? find(m.map, l, c) : undefined;
    if (m && e) {
      // A build changes `toRgb` to `a`. The map has the old name at the place of the new one: before `(` in `a(`, or before `=` in `a=(`.
      let old = ''; const own = name.split('.').at(-1)!;
      if (own) for (const back of [own.length, own.length + 1]) { const x = c >= back ? find(m.map, l, c - back) : undefined; if (x?.name && x.generatedLine === l && x.generatedColumn === c - back) { old = x.name; break; } }
      return { name: old ? [...name.split('.').slice(0, -1), old].join('.') : name, file: m.dir && !/^[\w-]+:/.test(e.originalSource) ? resolve(m.dir, e.originalSource) : clean(e.originalSource), line: e.originalLine + 1 };
    }
    if (!/^(blob|data):/.test(file)) return { name, file, line };
    // Each worker has an address of its own, also when all of them run the same text.
    const t = names?.texts[file], key = t ? `${t.size} ${t.head}` : file.startsWith('data:') ? file : 'blob'; let s = said.get(key);
    if (!s) said.set(key, s = `code made from text${said.size ? ` ${said.size + 1}` : ''}`);
    return { name, file: s, line };
  };
}

/** `../../src/color.ts` and `webpack://app/./src/color.ts` are `src/color.ts` in the project. */
const clean = (s: string) => s.replace(/^webpack:\/\/[^/]*\//, '').replace(/^\0/, '').replace(/\?.*$/, '').replace(/^(\.{1,2}\/)+/, '');

/** The map of a script on this disk, if both were there when the program ended. A build after that says nothing about the program that ran. */
function mapOf(path: string, end: number): { map: SourceMap; shift: number; dir: string } | undefined {
  try {
    const file = existsSync(path) ? path : decodeURIComponent(path); // the address of a module has %20 for a space
    const old = (f: string) => statSync(f).mtimeMs * 1000 <= end;
    if (!old(file)) return;
    const url = [...readFileSync(file, 'utf8').matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1]; if (!url) return;
    const data = /^data:[^,]*?(;base64)?,(.*)$/s.exec(url), at = data ? file : resolve(dirname(file), decodeURIComponent(url));
    if (!data && !old(at)) return;
    const map = JSON.parse(data ? data[1] ? Buffer.from(data[2], 'base64').toString() : decodeURIComponent(data[2]) : readFileSync(at, 'utf8'));
    return { map: new SourceMap(map), shift: 0, dir: join(dirname(at), map.sourceRoot && !/^[\w-]+:/.test(map.sourceRoot) ? map.sourceRoot : '') };
  } catch { return; }
}

const NAMES = 'names.json', keyOf = (f: Frame) => `${f.file}\t${f.line}\t${f.col}\t${f.def === undefined ? '' : 'begins'}\t${f.name}`;
const keptIn = (folder: string): Record<string, Place> => { try { return JSON.parse(readFileSync(join(folder, NAMES), 'utf8')).names; } catch { return {}; } };
/** The place in the source of a frame as the recorder wrote it, after `nameFrames` looked. */
export const placesOf = (folder: string) => { const kept = keptIn(folder); return (f: Frame): Place => Object.hasOwn(kept, keyOf(f)) ? kept[keyOf(f)] : { name: f.name, file: f.file, line: f.line }; };
/** Gives the frames of a Node program the places in its source, and puts frames of one place together. The places are found once, when a
 *  recording is first read, and kept in its folder: the next build changes the maps. */
export function nameFrames(folder: string, files: ProcessFile[]) {
  const file = join(folder, NAMES), key = keyOf, kept = keptIn(folder); let more = false;
  const names: Names = { maps: new Map(), texts: {}, missing: [] }, read = new Set<string>(), place = placer(names);
  for (const p of files) {
    const said = new Map<string, Set<string>>(), own = p.frames.filter(f => f.col !== undefined && f.kind === 'own');
    // First the places where functions begin: there a map has the name of the function. A step only has the place of a call.
    for (const f of own.sort((a, b) => +(a.def === undefined) - +(b.def === undefined))) {
      const k = key(f), id = `${f.file}\t${f.name}`;
      if (!Object.hasOwn(kept, k)) {
        if (!read.has(f.file)) { read.add(f.file); const m = mapOf(f.file, p.end); if (m) names.maps.set(f.file, m); }
        if (!names.maps.has(f.file)) continue;
        const to = place(f.name === '(anonymous)' ? '' : f.name, f.file, f.line, f.col!), known = said.get(id); if (to.file === f.file) continue;
        kept[k] = { ...to, name: f.name === '(anonymous)' ? f.name : f.def !== undefined ? to.name : known?.size === 1 ? [...known][0] : f.name }; more = true;
      }
      if (f.def !== undefined) (said.get(id) ?? said.set(id, new Set()).get(id)!).add(kept[k].name);
    }
    const frames: Frame[] = [], at = new Map<string, number>();
    const to = p.frames.map(f => {
      const { col: _, ...old } = f, n = f.col !== undefined && f.kind === 'own' && Object.hasOwn(kept, key(f)) ? kept[key(f)] : undefined;
      const x: Frame = !n ? old : { ...old, ...n, ...(old.def === undefined ? {} : { def: n.line }), kind: /node_modules|^webpack\//.test(n.file) ? 'lib' : 'own' }, k = JSON.stringify([x.name, x.file, x.line, x.kind, x.def]);
      return at.get(k) ?? at.set(k, frames.push(x) - 1).get(k)!;
    });
    if (frames.length < p.frames.length || p.frames.some(f => f.col !== undefined)) { p.frames = frames; p.stacks = p.stacks.map(s => s.map(f => to[f])); }
  }
  if (more) try { writeFileSync(file, JSON.stringify({ names: kept })); } catch {} // a folder that cannot be written: the places are found again the next time
}
/** Whether this file is the one of nameFrames. */
export const isNames = (folder: string, f: string) => f === NAMES && existsSync(join(folder, f)) && readFileSync(join(folder, f)).toString('latin1', 0, 11) === '{"names":{"';
