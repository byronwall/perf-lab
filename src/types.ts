/** The object types of the code that ran and of what it imports, and the field names that stand in that code. An object of a heap snapshot
 *  gets the type that has its fields. A snapshot does not know types, so a match only says that the fields fit. */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { hostOf } from './sources.ts';

/** `open`: the field can be missing from the snapshot. It is optional, or it can be a number: a snapshot leaves out small whole numbers. */
type Type = { name: string; file: string; line: number; fields: Map<string, /** open */ boolean> };
export type Match = { name: string; file: string; line: number; /** Another type can fit too: more than one does, only one field shows, or the program may not use this one. */ like: boolean };
export type Source = {
  /** Whether the project has object types at all. */ typed: boolean;
  /** The type for an object with these fields. */ match: (fields: string[]) => Match | undefined;
  /** Whether a field name is in the code, as a name and not in quotes. A key that is not can be data of the program. */ known: (name: string) => boolean;
};

export class Late extends Error {}

/** A folder with more files than this gives the types of the first ones only. */
const MOST = 3000;
const BUILT = /\/(dist|build)\//, CODE = /\.[cm]?[jt]sx?$/, TEST = /\.(test|spec)\.[cm]?[jt]sx?$/, TYPED = /\.([cm]?ts|tsx)$/, SKIP = /^(node_modules|dist|tmp|\..*)$/;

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

/** Finds what a file imports as TypeScript does, with the `paths` of the `tsconfig.json` next to it. Nothing from `node_modules`. */
function resolveIn(host: ts.CompilerHost, options: ts.CompilerOptions) {
  const configs = new Map<string, ts.CompilerOptions>();
  const optionsFor = (from: string) => {
    const config = ts.findConfigFile(dirname(from), ts.sys.fileExists); if (!config) return options;
    let o = configs.get(config);
    if (!o) {
      // Without its list of files, which takes long to make.
      const c = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config ?? {}, { ...ts.sys, readDirectory: () => [] }, dirname(config), undefined, config).options;
      configs.set(config, o = { ...options, paths: c.paths, baseUrl: c.baseUrl, pathsBasePath: c.pathsBasePath });
    }
    return o;
  };
  host.resolveModuleNameLiterals = (literals, from) => literals.map(l => {
    const m = ts.resolveModuleName(l.text, from, optionsFor(from), host).resolvedModule;
    return { resolvedModule: m && !m.resolvedFileName.includes('/node_modules/') ? m : undefined };
  });
  host.resolveTypeReferenceDirectiveReferences = names => names.map(() => ({ resolvedTypeReferenceDirective: undefined }));
}

/** Reads the files that ran and what they import, also only for its types. When no TypeScript ran and the program runs from a built folder,
 *  its sources are not known, so it reads the whole project. Throws `Late` when that takes more than `most` ms. */
export function sourceOf(running: string[], most = 20_000): Source {
  const until = performance.now() + most, check = () => { if (performance.now() > until) throw new Late(); };
  const own = running.filter(f => CODE.test(f) && !f.includes('/node_modules/') && existsSync(f)), roots = new Set(own); let whole = false;
  if (!own.some(f => TYPED.test(f))) for (const f of own) { const root = rootOf(f); if (root && BUILT.test(f.slice(root.length))) { whole = true; filesOf(root, roots); } }
  const options: ts.CompilerOptions = { noEmit: true, allowJs: true, types: [], strict: true, lib: ['lib.es2022.d.ts'], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true, jsx: ts.JsxEmit.Preserve };
  const host = hostOf(options, check); resolveIn(host, options);
  const program = ts.createProgram([...roots], options, host);
  const names = new Set<string>(), types: Type[] = [];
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
  for (const source of program.getSourceFiles()) {
    const file = source.fileName;
    if (program.isSourceFileDefaultLibrary(source) || file.includes('/node_modules/') || !CODE.test(file)) continue;
    const isTyped = TYPED.test(file);
    const visit = (n: ts.Node) => {
      if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isPropertyDeclaration(n) || ts.isPropertySignature(n) || ts.isMethodDeclaration(n) || ts.isMethodSignature(n) || ts.isAccessor(n) || ts.isPropertyAccessExpression(n)) named(n.name);
      else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) named(n.propertyName ?? n.name);
      // A type that TypeScript cannot work out gives no fields. The others stay.
      else if (isTyped && (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n))) { check(); try { declare(n, file, source); } catch {} }
      ts.forEachChild(n, visit);
    };
    visit(source);
  }

  return matcher({ types, names, ran, whole });
}

function matcher({ types, names, ran, whole }: { types: Type[]; names: Set<string>; /** The files that ran. */ ran: Set<string>; /** The types are from the whole folder. */ whole: boolean }): Source {
  const by = new Map<string, Type[]>();
  for (const t of types) for (const f of t.fields.keys()) { const l = by.get(f); if (l) l.push(t); else by.set(f, [t]); }
  const match = (fields: string[]): Match | undefined => {
    if (!fields.length) return;
    const have = new Set(fields), shortest = fields.map(f => by.get(f) ?? []).reduce((a, b) => b.length < a.length ? b : a);
    const fits = shortest.filter(t => fields.every(f => t.fields.has(f)) && [...t.fields].every(([f, open]) => open || have.has(f)));
    // A type of a file that ran comes first, then the one with the fewest fields that are not there.
    fits.sort((a, b) => +ran.has(b.file) - +ran.has(a.file) || a.fields.size - b.fields.size);
    // Two types can begin on one line. The parts of a union have one name, and count as one.
    const best = fits[0], several = new Set(fits.map(t => `${t.file}:${t.line}:${t.name}`)).size > 1;
    // One field says little: the object can have numbers that the snapshot leaves out. So it names a type only when no other fits.
    const one = fields.length === 1;
    return !best || one && several ? undefined : { name: best.name, file: best.file, line: best.line, like: one || several || whole };
  };
  return { typed: types.length > 0, match, known: f => names.has(f) };
}
