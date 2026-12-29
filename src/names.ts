/** The names that a person wrote, for code that a build made smaller and put in one file. They come from the source maps that the scripts of a page name. */
import { SourceMap, type SourceMapping } from 'node:module';

/** What the page knows of a script that it made from text: how long it is, how it starts, and the map that it names. */
export type Text = { size: number; head: string; map?: string };
export type Names = { maps: Map<string, { map: SourceMap; /** Characters that a bundler put before the code that the map describes. */ shift: number }>; texts: Record<string, Text>; /** Maps that a script names and that could not be read. */ missing: string[] };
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
      return { name: old ? [...name.split('.').slice(0, -1), old].join('.') : name, file: clean(e.originalSource), line: e.originalLine + 1 };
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
