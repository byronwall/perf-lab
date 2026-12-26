/** Finds where a variable is declared, and the lines that put something in it. The snapshot knows the name, and a function that sees the variable. */
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { View } from './kept.ts';
import { hostOf } from './sources.ts';

export type Declared = { /** As the file declares it: it can be exported with another name. */ name: string; line: number; adds: number[] };
const ADDS = new Set(['set', 'add', 'push', 'unshift', 'splice', 'append', 'enqueue']);

/** One file, with what each name in it means. No other file is read. */
export function names(file: string) {
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, allowImportingTsExtensions: true, noEmit: true, types: [] };
  const program = ts.createProgram([file], options, hostOf(options));
  const source = program.getSourceFile(file); if (!source) return () => undefined;
  const checker = program.getTypeChecker(), lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const functionOf = (n: ts.Node | undefined) => ts.findAncestor(n, x => ts.isFunctionLike(x) || ts.isSourceFile(x) || ts.isClassStaticBlockDeclaration(x))!;
  const all = new Map<string, ts.Identifier[]>();
  const visit = (n: ts.Node) => { if (ts.isIdentifier(n)) (all.get(n.text) ?? all.set(n.text, []).get(n.text)!).push(n); ts.forEachChild(n, visit); };
  visit(source);

  const meaning = (n: ts.Identifier) => ts.isShorthandPropertyAssignment(n.parent) ? checker.getShorthandAssignmentValueSymbol(n.parent) : ts.isExportSpecifier(n.parent) ? checker.getExportSpecifierLocalTargetSymbol(n.parent) : checker.getSymbolAtLocation(n);
  const uses = (s: ts.Symbol) => (all.get(s.name) ?? []).filter(n => meaning(n) === s);
  const isVariable = (d: ts.Node | undefined): d is ts.Declaration => !!d && (ts.isVariableDeclaration(d) || ts.isBindingElement(d) || ts.isParameter(d) || ts.isClassLike(d) || ts.isFunctionLike(d) || ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d));
  const declared = (s: ts.Symbol | undefined) => { const d = s?.valueDeclaration ?? s?.declarations?.[0]; return isVariable(d) ? d : undefined; };
  /** Only a variable that an inner function uses is on the heap. The others with its name are on the stack. */
  const onHeap = (s: ts.Symbol) => { const d = declared(s); return !!d && uses(s).some(n => functionOf(n) !== functionOf(d.parent)); };

  /** Whether a function begins at a place, as V8 sees it: at the parenthesis, at the start of an arrow function, at `class`, or, for what sets
   *  the fields of a class, at a field. */
  const begins = (n: ts.Node, at: number) => {
    const start = (kind: ts.SyntaxKind) => n.getChildren(source).find(c => c.kind === kind)?.getStart();
    return ts.isClassLike(n) ? start(ts.SyntaxKind.ClassKeyword) === at || n.members.some(m => m.getStart() === at) : start(ts.SyntaxKind.OpenParenToken) === at || ts.isArrowFunction(n) && n.getStart() === at;
  };
  /** Whether the file is the code that ran. tsx and other tools change it on the way, and a file can be edited. Node puts blanks in the place of types, and
   *  the address of the file at the end.
   *  The snapshot has only the first letters of the code, and its size: one or two bytes for each letter, after 16 bytes, in steps of 8.
   *  A very large text is outside of the heap: exactly 32 bytes more than its letters. */
  const ran = ({ start, bytes }: View['code']) => {
    const { length } = source.text, n = Math.min(start.length, 1000, length), address = `\n\n//# sourceURL=${pathToFileURL(file)}`.length;
    for (let i = 0; i < n; i++) if (start[i] !== source.text[i] && start[i] !== ' ' && start[i] !== ';') return false;
    return n > 0 && (bytes < 1000 || [length, length * 2, length + address, (length + address) * 2].some(b => bytes - 16 >= b && bytes - 16 < b + 8 || bytes - 32 === b));
  };
  /** The function that begins at a place and has this name. */
  const functionAt = ({ name, line, column }: View) => {
    const starts = source.getLineStarts(); if (line >= starts.length) return; const at = starts[line] + column; if (at >= (starts[line + 1] ?? source.end)) return; let found: ts.Node | undefined;
    const look = (n: ts.Node) => { if (n.getStart() > at || n.end <= at) return; if ((ts.isFunctionLike(n) || ts.isClassLike(n)) && begins(n, at)) found = n; ts.forEachChild(n, look); };
    ts.forEachChild(source, look); if (!found) return;
    const own = ts.isFunctionDeclaration(found) || ts.isFunctionExpression(found) || ts.isMethodDeclaration(found) || ts.isClassLike(found) ? found.name : undefined, given = own ?? (ts.isArrowFunction(found) && ts.isVariableDeclaration(found.parent) ? found.parent.name : undefined);
    return name && given && ts.isIdentifier(given) && given.text !== name ? undefined : found;
  };
  /** The variable with this name that a function sees around it. */
  const around = (fn: ts.Node, name: string, hidden: number) => {
    for (let from: ts.Node | undefined = fn.parent; from;) {
      const s = checker.getSymbolsInScope(from, ts.SymbolFlags.Value).find(s => s.name === name), d = declared(s); if (!s || !d) return;
      if (onHeap(s) && hidden-- === 0) return s;
      // A `var` belongs to its function, not to the block that it stands in.
      const isVar = ts.isVariableDeclarationList(d.parent) && !(d.parent.flags & ts.NodeFlags.BlockScoped);
      const scope = ts.findAncestor(d.parent, x => ts.isFunctionLike(x) || ts.isSourceFile(x) || !isVar && (ts.isBlock(x) || ts.isForStatement(x) || ts.isForOfStatement(x) || ts.isForInStatement(x) || ts.isCatchClause(x) || ts.isCaseBlock(x)));
      // The body of a function and its parameters are one scope to TypeScript, so its variables would be found again.
      from = scope && ts.isBlock(scope) && ts.isFunctionLike(scope.parent) ? scope.parent.parent : scope?.parent;
    }
  };
  /** The one variable with this name in the function itself. */
  const within = (fn: ts.Node, name: string) => {
    const found = new Set((all.get(name) ?? []).map(meaning).filter((s): s is ts.Symbol => !!s && !!declared(s) && functionOf(declared(s)!.parent) === fn && onHeap(s)));
    return found.size === 1 ? [...found][0] : undefined;
  };
  /** What the file exports with this name, or has at its top level. */
  const exported = (name: string) => {
    const m = checker.getSymbolAtLocation(source), s = m && checker.getExportsOfModule(m).find(s => s.name === name);
    return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s ?? checker.getSymbolsInScope(source, ts.SymbolFlags.Value).find(s => s.name === name);
  };

  /** Lines such as `x.set(…)`, `x.y.push(…)`, `x[k] = …` and `x = …`. */
  const adds = (s: ts.Symbol) => {
    const lines = new Set<number>();
    for (const n of uses(s)) {
      let top: ts.Node = n; while ((ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent) || ts.isNonNullExpression(top.parent)) && top.parent.expression === top) top = top.parent;
      const up = top.parent, call = ts.isCallExpression(up) && up.expression === top && ts.isPropertyAccessExpression(top) && ADDS.has(top.name.text);
      const assign = ts.isBinaryExpression(up) && up.left === top && up.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && up.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ![ts.SyntaxKind.NullKeyword, ts.SyntaxKind.FalseKeyword].includes(up.right.kind) && !(ts.isIdentifier(up.right) && up.right.text === 'undefined');
      if (call || assign) lines.add(lineOf(up));
    }
    return [...lines].sort((a, b) => a - b);
  };

  return (name: string, view: View | undefined, top: boolean): Declared | undefined => {
    // The top level of a module is a function that begins at 0.
    const fn = view && ran(view.code) && (functionAt(view) ?? (view.inside && view.line + view.column === 0 ? source : undefined)), s = top ? exported(name) : fn ? (view.inside ? within(fn, name) : around(fn, name, view.hidden)) : undefined, d = s && (s.valueDeclaration ?? s.declarations?.[0]);
    return d && d.getSourceFile() === source ? { name: s.name, line: lineOf(d), adds: adds(s) } : undefined;
  };
}
