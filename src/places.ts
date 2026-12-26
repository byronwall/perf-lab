/** The places in a file that add to a variable: which function holds each, and what shows that it came to the line that adds. */
import ts from 'typescript';
import type { Lines, Place, Places } from './recording.ts';
import { fnOf, isFn, usesOf, type Fn, type Read, type Uses } from './uses.ts';

/** `own`: where the variable is declared. */
export function placesOf(read: Read, symbol: ts.Symbol, own: ts.Declaration): Places {
  const { source } = read, at = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1, lineOf = (n: ts.Node) => at(n.getStart());
  const fns = functions(source), { adds, why } = follow(read, symbol, own);

  const nameOf = (f: Fn): string => { if (ts.isSourceFile(f) || ts.isClassStaticBlockDeclaration(f)) return ''; if (ts.isConstructorDeclaration(f)) return f.parent.name?.text ?? ''; const n = f.name ?? (ts.isVariableDeclaration(f.parent) || ts.isPropertyAssignment(f.parent) || ts.isPropertyDeclaration(f.parent) ? f.parent.name : undefined); return n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n)) ? n.text : ''; };
  const called = (n: ts.Node) => ts.isCallExpression(n) || ts.isNewExpression(n) ? ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : '' : '';
  /** Names of functions of the file that can throw, also through what they call. */
  const throws = new Set(['parse']); for (let n = 0; n !== throws.size;) { n = throws.size; for (const f of fns) if (!throws.has(nameOf(f)) && nameOf(f)) ts.forEachChild(f, function go(x) { if (ts.isThrowStatement(x) || throws.has(called(x))) throws.add(nameOf(f)); ts.forEachChild(x, go); }); }
  const lines = (n: ts.Node): Lines => [lineOf(n), at(n.end)];
  const begins = (f: Fn): Lines => ts.isSourceFile(f) ? [1, 1] : [lineOf(f), Math.max(lineOf(f), at(f.getChildren(source).find(c => c.kind === ts.SyntaxKind.OpenParenToken)?.getStart() ?? f.getStart()))];
  /** Everything of one function, without the functions inside it. */
  const within = (f: ts.Node, each: (n: ts.Node) => void) => ts.forEachChild(f, function go(n) { each(n); if (!isFn(n)) ts.forEachChild(n, go); });
  /** The functions right inside one. What is deeper lies in them. */
  const inside = (f: Fn) => { const out: Lines[] = []; ts.forEachChild(f, function go(n) { if (isFn(n)) out.push(lines(n)); else ts.forEachChild(n, go); }); return out; };
  const place = (add: ts.Node): Place => {
    const f = fnOf(add), b = begins(f), name = nameOf(f), same = fns.filter(o => o !== f && begins(o)[0] <= b[1] && begins(o)[1] >= b[0]), beside = same.map(nameOf);
    // Lines where another function with the same name, or none too, has code beside this one.
    const [from, to] = lines(f), mixed = [...new Set([from, to])].filter(l => !ts.isSourceFile(f) && [source, ...fns].some(o => o !== f && nameOf(o) === name && lines(o)[0] <= l && lines(o)[1] >= l && !(o.pos >= f.pos && o.end <= f.end) && !inside(o).some(([a, b]) => a < l && l < b)));
    const out: Place = { line: lineOf(add), name, top: ts.isSourceFile(f), lines: [from, to], inner: inside(f), begins: b, beside: beside.filter(Boolean), unclear: beside.some(o => o === name), mixed };
    // It ran, and came to the end of the line that adds, unless something before that can end it or go around it: a branch, a loop, a `try`, an early way out, an await that can fail, or a call that can throw.
    let sure = true, start = add.getStart();
    for (let n = add; n !== f; n = n.parent) { const p = n.parent; if (ts.isIfStatement(p) && p.expression !== n || ts.isConditionalExpression(p) && p.condition !== n || ts.isCaseOrDefaultClause(p) || ts.isCatchClause(p) || ts.isTryStatement(p) && p.tryBlock === n && !!p.catchClause || ts.isIterationStatement(p, false) || ts.isParameter(p) || ts.isBinaryExpression(p) && p.right === n && SKIPS.has(p.operatorToken.kind)) sure = false; }
    if (ts.isBinaryExpression(add) && SKIPS.has(add.operatorToken.kind)) { sure = false; start = add.right.getStart(); }
    for (let n: ts.Node | undefined = ts.isCallExpression(add) ? add.expression : ts.isBinaryExpression(add) ? add.left : undefined; n && 'expression' in n; n = n.expression as ts.Node) if ('questionDotToken' in n && n.questionDotToken) sure = false;
    within(f, n => { if (n.getStart() >= add.end) return; if (ts.isAwaitExpression(n) || ts.isYieldExpression(n) || throws.has(called(n))) { sure = false; if (n.pos >= add.pos && n.end <= add.end) start = Math.max(start, n.end); } else if (ts.isReturnStatement(n) || ts.isThrowStatement(n) || ts.isContinueStatement(n) || ts.isBreakStatement(n)) sure = false; });
    if (sure) return out;
    const inPart = (n: ts.Node) => n.getStart() >= start && n.end <= add.end;
    const calls = new Set<string>(), others = new Set<string>(); within(f, n => { const c = called(n); if (c) (inPart(n) ? calls : others).add(c); });
    const text = source.text, starts = source.getLineStarts(), a = at(start), z = at(add.end), clear = (s: string) => /^[\s{}();,]*$/.test(s.replace(/\/\/.*/, ''));
    const next = starts[z] ?? text.length;
    out.only = { calls: [...calls].filter(c => !others.has(c)), lines: [clear(text.slice(starts[a - 1], start)) ? a : a + 1, clear(text.slice(add.end, next)) ? z : z - 1] };
    return out;
  };
  return { places: adds.map(place).sort((x, y) => x.line - y.line), ...(why ? { why } : {}), ...(ts.isSourceFile(fnOf(own)) ? {} : { around: place(own) }) };
}

/** TypeScript can run out of stack in a very long function. Then nothing is known, and the variable keeps its line. */
function follow(...of: Parameters<typeof usesOf>): Uses { try { return usesOf(...of); } catch (e) { if (e instanceof RangeError) return { adds: [], why: 'Its file is too long to follow all uses' }; throw e; } }

/** The right side of these runs only sometimes. */
const SKIPS = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken]);

const found = new WeakMap<ts.SourceFile, Fn[]>();
/** All functions of a file. */
function functions(source: ts.SourceFile): Fn[] {
  let out = found.get(source); if (out) return out; found.set(source, out = []);
  const all = out, visit = (n: ts.Node) => { if (isFn(n) && !ts.isSourceFile(n)) all.push(n); ts.forEachChild(n, visit); }; visit(source); return all;
}
