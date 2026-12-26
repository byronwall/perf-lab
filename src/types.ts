/** The object types of the project of the running files, and the field names that stand in its code. An object of a heap snapshot gets the
 *  type that has its fields. A snapshot does not know types, so a match only says that the fields fit. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import ts from 'typescript';

/** `open`: the field can be missing from the snapshot. It is optional, or it can be a number: a snapshot leaves out small whole numbers. */
type Type = { name: string; file: string; line: number; fields: Map<string, /** open */ boolean> };
export type Match = { name: string; file: string; line: number; /** More than one type fits. */ like: boolean };
export type Source = {
  /** Whether the project has object types at all. */ typed: boolean;
  /** The type for an object with these fields. */ match: (fields: string[]) => Match | undefined;
  /** Whether a field name is in the code, as a name and not in quotes. A key that is not can be data of the program. */ known: (name: string) => boolean;
};

/** A project with more files than this gives the types of the first ones only. */
const MOST = 3000;
const CODE = /\.[cm]?[jt]sx?$/, TEST = /\.(test|spec)\.[cm]?[jt]sx?$/, TYPED = /\.([cm]?ts|tsx)$/, SKIP = /^(node_modules|dist|tmp|\..*)$/;

/** The nearest folder with a `package.json`. The home folder is no project. */
function rootOf(file: string) {
  for (let d = dirname(file); d !== dirname(d) && d !== homedir(); d = dirname(d)) if (existsSync(join(d, 'package.json'))) return d;
}
/** All code files of a folder. Links are not followed, so this ends. */
function filesOf(root: string, out: Set<string>) {
  const todo = [root];
  while (todo.length && out.size < MOST) {
    const d = todo.pop()!;
    let list; try { list = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of list) if (e.isDirectory()) { if (!SKIP.test(e.name)) todo.push(join(d, e.name)); } else if (e.isFile() && CODE.test(e.name) && !TEST.test(e.name) && out.size < MOST) out.add(join(d, e.name));
  }
}

/** Whether a value of this type can be a number. What is not known can be one. */
const number = (t: ts.Type): boolean => !!(t.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable | ts.TypeFlags.Undefined))
  || t.isUnionOrIntersection() && t.types.some(number);

type Read = { types: Type[]; names: Set<string>; /** The files that ran. */ ran: Set<string> };

/** Reads the sources in a thread of their own: it takes about as long as the reading of a large heap, and both can go on at once. */
export function sourceOf(running: string[]): Promise<Source> {
  return new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { running } }), late = setTimeout(() => { void w.terminate(); no(new Error('the sources take too long')); }, 20_000);
    w.once('message', (r: Read) => ok(matcher(r))).once('error', no).once('exit', () => { clearTimeout(late); no(new Error('the sources were not read')); });
  });
}

function read(running: string[]): Read {
  const own = running.filter(f => CODE.test(f) && !f.includes('/node_modules/') && existsSync(f)), files = new Set(own), roots = new Set(own.map(rootOf).filter(r => r !== undefined));
  for (const r of roots) filesOf(r, files);
  const typed = [...files].filter(f => TYPED.test(f)), names = new Set<string>(), types: Type[] = [];
  const program = ts.createProgram(typed, { noEmit: true, noResolve: true, types: [], strict: true, lib: ['lib.es2022.d.ts'], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true, jsx: ts.JsxEmit.Preserve });
  const checker = program.getTypeChecker(), ran = new Set(own);
  const named = (n: ts.Node | undefined) => { if (n && (ts.isIdentifier(n) || ts.isPrivateIdentifier(n))) names.add(n.text); };
  const declare = (n: ts.InterfaceDeclaration | ts.TypeAliasDeclaration, file: string, source: ts.SourceFile) => {
    const symbol = checker.getSymbolAtLocation(n.name); if (!symbol) return;
    const t = checker.getDeclaredTypeOfSymbol(symbol), line = source.getLineAndCharacterOfPosition(n.name.getStart(source)).line + 1;
    // Each part of a union is a type of its own with the same name.
    for (const part of t.isUnion() ? t.types : [t]) {
      if (!(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) || part.getCallSignatures().length || checker.isArrayType(part) || checker.isTupleType(part)) continue;
      const fields = new Map<string, boolean>();
      for (const p of checker.getPropertiesOfType(part)) if (!p.name.startsWith('__@')) fields.set(p.name, !!(p.flags & ts.SymbolFlags.Optional) || number(checker.getTypeOfSymbolAtLocation(p, n)));
      if (fields.size) types.push({ name: n.name.text, file, line, fields });
    }
  };
  for (const file of files) {
    let source = program.getSourceFile(file);
    if (!source) try { source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true); } catch { continue; }
    const s = source, isTyped = TYPED.test(file);
    const visit = (n: ts.Node) => {
      if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isPropertyDeclaration(n) || ts.isPropertySignature(n) || ts.isMethodDeclaration(n) || ts.isMethodSignature(n) || ts.isAccessor(n) || ts.isPropertyAccessExpression(n)) named(n.name);
      else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) named(n.propertyName ?? n.name);
      // A type that TypeScript cannot work out gives no fields. The others stay.
      else if (isTyped && (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n))) try { declare(n, file, s); } catch {}
      ts.forEachChild(n, visit);
    };
    visit(s);
  }

  return { types, names, ran };
}

function matcher({ types, names, ran }: Read): Source {
  const by = new Map<string, Type[]>();
  for (const t of types) for (const f of t.fields.keys()) { const l = by.get(f); if (l) l.push(t); else by.set(f, [t]); }
  const match = (fields: string[]): Match | undefined => {
    // One field says too little: the object can have numbers that the snapshot leaves out.
    if (fields.length < 2) return;
    const have = new Set(fields), shortest = fields.map(f => by.get(f) ?? []).reduce((a, b) => b.length < a.length ? b : a);
    const fits = shortest.filter(t => fields.every(f => t.fields.has(f)) && [...t.fields].every(([f, open]) => open || have.has(f)));
    // A type of a file that ran comes first, then the one with the fewest fields that are not there.
    fits.sort((a, b) => +ran.has(b.file) - +ran.has(a.file) || a.fields.size - b.fields.size);
    const best = fits[0];
    return best && { name: best.name, file: best.file, line: best.line, like: new Set(fits.map(t => `${t.file}:${t.line}`)).size > 1 };
  };
  return { typed: types.length > 0, match, known: f => names.has(f) };
}

if (!isMainThread && workerData?.running) parentPort!.postMessage(read(workerData.running));
