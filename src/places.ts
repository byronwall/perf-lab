/** The places in a file that add to a variable: which function holds each, and whether that function adds each time it runs. */
import ts from 'typescript';

export type Lines = [number, number];
export type Place = {
  line: number;
  /** The function that holds the line. Empty when it has no name. `top`: the top level of the file. */ name: string; top: boolean;
  /** Its lines, and those of the functions inside it. */ lines: Lines; inner: Lines[];
  /** The lines on which V8 can say that it begins. */ begins: Lines;
  /** Names of other functions that begin there. `unclear`: one of them cannot be told from this one. */ beside: string[]; unclear: boolean;
  /** Only when the function can run without adding: what shows that it came to the part that adds. `calls` are made nowhere else in it. */
  only?: { calls: string[]; /** Lines with no other code of the function. */ lines: Lines };
};
export type Places = { places: Place[]; /** The file exports the variable, or hands it on. So other code can add to it, and no list of places is whole. */ outside: boolean; /** The function that has the variable, when it is not at the top level. */ around?: Place };

const ADDS = new Set(['set', 'add', 'push', 'unshift', 'splice', 'append', 'enqueue']);
/** Calls that take out something that the variable goes on holding. */
const TAKES = new Set(['get', 'at', 'find', 'values']);
type Fn = ts.SignatureDeclaration | ts.ClassStaticBlockDeclaration | ts.SourceFile;

export function placesOf(file: string, v: { name: string; line: number }): Places | undefined {
  const program = ts.createProgram([file], { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, allowImportingTsExtensions: true, noEmit: true, types: [] });
  const source = program.getSourceFile(file); if (!source) return;
  const checker = program.getTypeChecker(), at = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1, lineOf = (n: ts.Node) => at(n.getStart());
  const isFn = (n: ts.Node): n is Fn => ts.isFunctionLike(n) || ts.isSourceFile(n) || ts.isClassStaticBlockDeclaration(n), fnOf = (n: ts.Node) => ts.findAncestor(n.parent, isFn) as Fn;
  const ids: ts.Identifier[] = [], fns: Fn[] = []; const visit = (n: ts.Node) => { if (ts.isIdentifier(n)) ids.push(n); if (isFn(n) && !ts.isSourceFile(n)) fns.push(n); ts.forEachChild(n, visit); }; visit(source);
  const meaning = (n: ts.Identifier) => ts.isShorthandPropertyAssignment(n.parent) ? checker.getShorthandAssignmentValueSymbol(n.parent) : ts.isExportSpecifier(n.parent) ? checker.getExportSpecifierLocalTargetSymbol(n.parent) : checker.getSymbolAtLocation(n);
  const own = ids.find(n => n.text === v.name && lineOf(n) === v.line && (ts.isVariableDeclaration(n.parent) || ts.isBindingElement(n.parent) || ts.isParameter(n.parent)) && n.parent.name === n) ?? ids.find(n => n.text === v.name && (ts.isVariableDeclaration(n.parent) || ts.isParameter(n.parent)) && n.parent.name === n && lineOf(n.parent) === v.line), symbol = own && meaning(own);
  if (!own || !symbol) return;
  const usesOf = (s: ts.Symbol) => ids.filter(n => n.text === s.name && meaning(n) === s);
  let outside = ts.isVariableDeclaration(own.parent) && !!(ts.getCombinedModifierFlags(own.parent) & ts.ModifierFlags.Export);
  const adds = new Set<ts.Node>(), seen = new Set<ts.Symbol>();
  /** Each use of a variable: does it add, does it take something out that is changed later, or does the value leave? */
  const follow = (s: ts.Symbol, whole: boolean) => {
    if (seen.has(s)) return; seen.add(s);
    for (const n of usesOf(s)) {
      const decl = n.parent; if ((ts.isVariableDeclaration(decl) || ts.isParameter(decl) || ts.isBindingElement(decl)) && decl.name === n) continue;
      let top: ts.Node = n; while ((ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent) || ts.isNonNullExpression(top.parent) || ts.isParenthesizedExpression(top.parent)) && top.parent.expression === top) top = top.parent;
      const up = top.parent, call = ts.isCallExpression(up) && up.expression === top && ts.isPropertyAccessExpression(top) ? top.name.text : '';
      const assign = ts.isBinaryExpression(up) && up.left === top && up.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && up.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
      // `s = other` gives a variable that only took something out another value. It adds nothing to what it came from.
      if (assign) { const r = up.right, none = r.kind === ts.SyntaxKind.NullKeyword || r.kind === ts.SyntaxKind.FalseKeyword || ts.isIdentifier(r) && r.text === 'undefined'; if (!none && (whole || top !== n)) adds.add(up); }
      else if (ADDS.has(call)) adds.add(up);
      else {
        // What it takes out: a variable of its own, or changed at once.
        let out: ts.Node | undefined = TAKES.has(call) ? up : ts.isElementAccessExpression(top) ? top : undefined;
        if (out) {
          while (ts.isNonNullExpression(out.parent) || ts.isParenthesizedExpression(out.parent) || ts.isAsExpression(out.parent) || ts.isAwaitExpression(out.parent)) out = out.parent;
          let far: ts.Node = out; while ((ts.isPropertyAccessExpression(far.parent) || ts.isElementAccessExpression(far.parent) || ts.isNonNullExpression(far.parent)) && far.parent.expression === far) far = far.parent;
          const p: ts.Node = far.parent, d: ts.Node = out.parent;
          if (far !== out && ts.isCallExpression(p) && p.expression === far && ts.isPropertyAccessExpression(far) && ADDS.has(far.name.text) || far !== out && ts.isBinaryExpression(p) && p.left === far && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) adds.add(p);
          const name = ts.isVariableDeclaration(d) && d.initializer === out && ts.isIdentifier(d.name) ? d.name : ts.isForOfStatement(d) && d.expression === out && ts.isVariableDeclarationList(d.initializer) && ts.isIdentifier(d.initializer.declarations[0].name) ? d.initializer.declarations[0].name : undefined, t = name && meaning(name);
          if (t) follow(t, false);
        } else if (whole && top === n && leaves(n)) outside = true;
      }
    }
  };
  const leaves = (n: ts.Node): boolean => {
    const p = n.parent;
    if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isConditionalExpression(p) && p.condition !== n) return leaves(p);
    if (ts.isBinaryExpression(p) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(p.operatorToken.kind)) return leaves(p);
    return ts.isExportSpecifier(p) || ts.isExportAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p) && p.initializer === n || ts.isArrayLiteralExpression(p) || ts.isReturnStatement(p) || ts.isArrowFunction(p) || ts.isYieldExpression(p)
      || (ts.isCallExpression(p) || ts.isNewExpression(p)) && !!p.arguments?.some(a => a === n) || ts.isVariableDeclaration(p) && p.initializer === n || ts.isPropertyDeclaration(p) && p.initializer === n || ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  };
  follow(symbol, true);

  const nameOf = (f: Fn): string => { if (ts.isSourceFile(f) || ts.isClassStaticBlockDeclaration(f)) return ''; if (ts.isConstructorDeclaration(f)) return f.parent.name?.text ?? ''; const n = f.name ?? (ts.isVariableDeclaration(f.parent) || ts.isPropertyAssignment(f.parent) || ts.isPropertyDeclaration(f.parent) ? f.parent.name : undefined); return n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n)) ? n.text : ''; };
  const lines = (n: ts.Node): Lines => [lineOf(n), at(n.end)];
  const begins = (f: Fn): Lines => ts.isSourceFile(f) ? [1, 1] : [lineOf(f), Math.max(lineOf(f), at(f.getChildren(source).find(c => c.kind === ts.SyntaxKind.OpenParenToken)?.getStart() ?? f.getStart()))];
  /** Everything of one function, without the functions inside it. */
  const within = (f: ts.Node, each: (n: ts.Node) => void) => ts.forEachChild(f, function go(n) { each(n); if (!isFn(n)) ts.forEachChild(n, go); });
  const place = (add: ts.Node): Place => {
    const f = fnOf(add), b = begins(f), name = nameOf(f), same = fns.filter(o => o !== f && begins(o)[0] <= b[1] && begins(o)[1] >= b[0]), beside = same.map(nameOf);
    const out: Place = { line: lineOf(add), name, top: ts.isSourceFile(f), lines: lines(f), inner: fns.filter(o => o !== f && o.pos >= f.pos && o.end <= f.end).map(lines), begins: b, beside: beside.filter(Boolean), unclear: beside.some(o => o === name) };
    // The part of the function that adds: the nearest branch around it, after the last way out before it.
    let part: ts.Node | undefined;
    if (ts.isBinaryExpression(add) && [ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(add.operatorToken.kind)) part = add.right;
    for (let n = add; !part && n.parent !== f; n = n.parent) { const p = n.parent; if (ts.isIfStatement(p) && p.expression !== n || ts.isConditionalExpression(p) && p.condition !== n || ts.isCaseOrDefaultClause(p) || ts.isCatchClause(p) || ts.isBinaryExpression(p) && p.right === n && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) part = n; }
    const branch = part ?? ('body' in f && f.body ? f.body : f); let from = branch.getStart(), early = false;
    within(f, n => { if ((ts.isReturnStatement(n) || ts.isContinueStatement(n) || ts.isBreakStatement(n) && !ts.isCaseOrDefaultClause(n.parent)) && n.end <= add.getStart()) { early = true; if (n.pos >= branch.pos) { let s: ts.Node = n; while (s.parent !== branch && s.parent.end < add.getStart()) s = s.parent; from = Math.max(from, s.end); } } });
    if (!part && !early) return out;
    const inPart = (n: ts.Node) => n.getStart() >= from && n.end <= branch.end, called = (n: ts.Node) => ts.isCallExpression(n) || ts.isNewExpression(n) ? ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : '' : '';
    const calls = new Set<string>(), others = new Set<string>(); within(f, n => { const c = called(n); if (c) (inPart(n) ? calls : others).add(c); });
    const text = source.text, starts = source.getLineStarts(), a = at(text.slice(from).search(/\S/) + from), z = at(branch.end), clear = (s: string) => /^[\s{}();,]*$/.test(s.replace(/\/\/.*/, ''));
    const next = starts[z] ?? text.length;
    out.only = { calls: [...calls].filter(c => !others.has(c)), lines: [clear(text.slice(starts[a - 1], from)) ? a : a + 1, clear(text.slice(branch.end, next)) ? z : z - 1] };
    return out;
  };
  return { places: [...adds].map(place).sort((x, y) => x.line - y.line), outside, ...(ts.isSourceFile(fnOf(own)) ? {} : { around: place(own) }) };
}
