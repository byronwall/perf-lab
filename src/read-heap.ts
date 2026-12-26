/** The program that turns a heap snapshot into sums: node read-heap.ts OUT ID PID. The recorder starts it, and it reads the snapshot from file
 *  descriptor 3. That file has no name any more, so it is gone when this ends, whatever happens. It writes heap-ID.json. */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { names, type Declared } from './declared.ts';
import { readHeap } from './heap.ts';
import { kept, scriptsOf, type Found, type Group, type InCode } from './kept.ts';
import type { HeapFile, Kept } from './recording.ts';
import { Late, sourceOf } from './types.ts';

const RECORDER = `file://${encodeURI(resolve(import.meta.dirname, '../record'))}/`;

/** Gives each variable its line. */
export function placed(pid: number, { viewOf, variables, byType, ...rest }: Found): Omit<Kept, 'end'> {
  const files = new Map<string, ReturnType<typeof names>>(), known = new Map<Group, Declared>();
  const place = (g: Group) => {
    let p = known.get(g); if (p) return p;
    // A file that is gone, or that is no code we can read, gives no line. The sums stay.
    try { if (existsSync(g.file)) { let f = files.get(g.file); if (!f) files.set(g.file, f = names(g.file)); p = f(g.name, viewOf(g), !g.scopes.length); } } catch {}
    known.set(g, p ??= { name: g.name, line: 0, adds: [] }); return p;
  };
  return { pid, ...rest, variables: variables.map(({ of, also, ...v }) => ({ file: of.file, ...place(of), ...v, also: also.map(a => { const { name, line } = place(a.of); return { name, file: a.of.file, line, bytes: a.bytes }; }) })) };
}

/** Says whether a name is in the code of a file, outside of quotes. A JSON file has no code. */
function codeReader(): InCode {
  const texts = new Map<string, string>(), read = (file: string) => { try { return file.endsWith('.json') ? '' : readFileSync(file, 'utf8'); } catch { return ''; } };
  return (file, name) => {
    let t = texts.get(file); if (t === undefined) texts.set(file, t = read(file)); if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)) return false;
    const edge = (c: string | undefined) => !c || !/[\p{L}\p{N}_$'"`]/u.test(c);
    for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + 1)) if (edge(t[i - 1]) && edge(t[i + name.length])) return true;
    return false;
  };
}

if (import.meta.main) {
  const [out, id, pid] = process.argv.slice(2), file = join(out, `heap-${id}.json`);
  const write = (x: HeapFile) => { writeFileSync(`${file}.part`, JSON.stringify(x)); renameSync(`${file}.part`, file); };
  // The message of an error can quote the snapshot, which holds the program's text. So it says only where it failed.
  try {
    const heap = readHeap(3), found = kept(heap, RECORDER, codeReader()), out: Omit<Kept, 'end'> = placed(+pid, found);
    // Without the types, the sums of the variables stay, and the recording says why.
    try { out.types = found.byType(sourceOf(scriptsOf(heap, RECORDER))); } catch (e) { out.untyped = e instanceof Late ? 'late' : 'failed'; }
    write({ kept: out });
  } catch (e) { write({ failed: `its reader failed (${(e as Error).name})` }); process.exitCode = 1; }
}
