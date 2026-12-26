/** Finds where a variable is declared, and the lines that put something in it. The snapshot knows the name, and a function that sees the variable. */
import ts from 'typescript';
import type { View } from './kept.ts';

export type Declared = { line: number; adds: number[] };
const ADDS = new Set(['set', 'add', 'push', 'unshift', 'splice', 'append', 'enqueue']);

/** One file, with what each name in it means. No other file is read. */
export function names(file: string) {
  const program = ts.createProgram([file], { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, allowImportingTsExtensions: true, noEmit: true, types: [] });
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

  /** The innermost function at a place. V8 gives the start of an arrow function, and the parenthesis of others. */
  const functionAt = ({ line, column }: View) => {
    if (line >= source.getLineStarts().length) return; const at = source.getPositionOfLineAndCharacter(line, 0) + column; let found: ts.Node | undefined;
    const look = (n: ts.Node) => { if (n.getStart() > at || n.end <= at) return; if (ts.isFunctionLike(n) || ts.isClassLike(n)) found = n; ts.forEachChild(n, look); };
    ts.forEachChild(source, look); return found;
  };
  /** The variable with this name that a function sees around it. */
  const around = (fn: ts.Node, name: string, hidden: number) => {
    for (let from: ts.Node | undefined = fn.parent; from;) {
      const s = checker.getSymbolsInScope(from, ts.SymbolFlags.Value).find(s => s.name === name), d = declared(s); if (!s || !d) return;
      if (onHeap(s) && hidden-- === 0) return s;
      from = ts.findAncestor(d.parent, x => ts.isBlock(x) || ts.isFunctionLike(x) || ts.isSourceFile(x) || ts.isForStatement(x) || ts.isForOfStatement(x) || ts.isForInStatement(x) || ts.isCatchClause(x) || ts.isCaseBlock(x))?.parent;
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
    const fn = view && functionAt(view), s = top ? exported(name) : !view ? undefined : view.inside ? within(fn ?? source, name) : fn && around(fn, name, view.hidden), d = s && (s.valueDeclaration ?? s.declarations?.[0]);
    return d && d.getSourceFile() === source ? { line: lineOf(d), adds: adds(s) } : undefined;
  };
}
