/** The lines of a file that put something in a variable. Only what the file itself shows counts: data can also come in under another name, and that is
 *  not looked for. */
import ts from 'typescript';

/** One file as `declared.ts` read it: what a name means, and all uses of a variable. */
export type Read = { source: ts.SourceFile; checker: ts.TypeChecker; meaning: (n: ts.Identifier) => ts.Symbol | undefined; uses: (s: ts.Symbol) => ts.Identifier[] };

const K = ts.SyntaxKind;
const ADDS = new Set(['set', 'add', 'push', 'unshift', 'splice', 'append', 'enqueue']);
/** Calls that take out something that the variable goes on holding. */
const TAKES = new Set(['get', 'at', 'find', 'findLast', 'values', 'entries']);
const TABLES = /^(Map|Set|WeakMap|WeakSet|Array)$/;
const NUMBERS = /^(Date\.\w+|performance\.now|process\.(hrtime|uptime)|Math\.\w+|Number(\.\w+)?|parseInt|parseFloat|Boolean)$/;
const SUMS = new Set([K.MinusToken, K.AsteriskToken, K.AsteriskAsteriskToken, K.SlashToken, K.PercentToken, K.AmpersandToken, K.BarToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken, K.InKeyword, K.InstanceOfKeyword]);
/** These can assign. */
const SKIPS = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken, K.QuestionQuestionEqualsToken, K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken]);

type Wrap = ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.SatisfiesExpression | ts.AwaitExpression;
const wraps = (n: ts.Node): n is Wrap => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isAwaitExpression(n);
const bare = (n: ts.Expression): ts.Expression => wraps(n) ? bare(n.expression) : n;
const isAccess = (n: ts.Node): n is ts.PropertyAccessExpression | ts.ElementAccessExpression => ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n);
const isAssign = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment;
const isEither = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && (n.operatorToken.kind === K.QuestionQuestionToken || n.operatorToken.kind === K.BarBarToken);
/** What a chain such as `x.y.get(k)!.z` begins with. */
const rootOf = (n: ts.Expression): ts.Expression => { const b = bare(n); return isAccess(b) ? rootOf(b.expression) : ts.isCallExpression(b) && isAccess(b.expression) ? rootOf(b.expression) : b; };
/** The name of a function that is called. */
const called = (n: ts.Node) => ts.isCallExpression(n) || ts.isNewExpression(n) ? ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : '' : '';

/** All lines with a call or an assignment that puts something in a variable. */
export function linesOf({ source, checker, meaning, uses }: Read, symbol: ts.Symbol): number[] {
  /** Variables that only hold what was taken out of this one. */
  const taken = new Set([symbol]), found: { at: ts.CallExpression | ts.BinaryExpression; to: ts.Expression }[] = [];
  const symbolOf = (n: ts.Expression) => ts.isIdentifier(n) ? meaning(n) : undefined, isOurs = (n: ts.Expression) => { const s = symbolOf(rootOf(n)); return !!s && taken.has(s); };
  const later = (s: ts.Symbol) => uses(s).flatMap(n => isAssign(n.parent) && n.parent.left === n ? [n.parent] : []);
  /** Whether a variable of a function is put into this one, such as a list that is new for its key. */
  const isPut = (s: ts.Symbol) => uses(s).some(n => { const e = isAssign(n.parent) && n.parent.left === n ? n.parent : n, p = e.parent; return ts.isCallExpression(p) && p.expression !== e && ADDS.has(called(p)) && isOurs(p.expression) || isAssign(p) && p.right === e && isOurs(p.left); });
  const name = (n: ts.BindingName, mixed: boolean): void => {
    if (!ts.isIdentifier(n)) { for (const e of n.elements) if (!ts.isOmittedExpression(e)) name(e.name, mixed); return; }
    const s = meaning(n); if (!s || taken.has(s) || (mixed || later(s).some(a => newIn(a.right))) && !isPut(s)) return;
    taken.add(s); for (const u of uses(s)) if (u !== n) use(u, false);
  };
  /** `e` is the variable, or a part of it. */
  const use = (e: ts.Expression, whole: boolean): void => {
    const p = e.parent;
    if (wraps(p)) return use(p, whole);
    if (isAssign(p) && p.left === e) { if (whole || !ts.isIdentifier(e)) { found.push({ at: p, to: e }); use(p, false); } return; }
    if (isAccess(p) && p.expression === e) return use(p, false);
    if (ts.isCallExpression(p) && p.expression === e) { if (isAccess(e) && ADDS.has(called(p))) found.push({ at: p, to: e }); if (TAKES.has(called(p)) || /^(set|add)$/.test(called(p))) use(p, false); return; }
    const mixed = isEither(p) && p.left === e, d = mixed ? p.parent : p;
    if (ts.isVariableDeclaration(d)) name(d.name, mixed); else if (ts.isForOfStatement(d) && ts.isVariableDeclarationList(d.initializer)) name(d.initializer.declarations[0].name, mixed);
  };

  /** The block sets the variable before this use. */
  function setBefore(n: ts.Identifier) {
    const st = ts.findAncestor(n, x => ts.isStatement(x) && ts.isBlock(x.parent)), l = st && (st.parent as ts.Block).statements;
    const x = l?.slice(0, l.indexOf(st as ts.Statement)).findLast(x => ts.isExpressionStatement(x) && isAssign(x.expression) && ts.isIdentifier(x.expression.left) && meaning(x.expression.left) === meaning(n)); return x && ((x as ts.ExpressionStatement).expression as ts.BinaryExpression).right;
  }
  /** Whether a value is new data: not empty, no number, boolean, date or fixed text, and not what the variable already has. Where the file does not show it, it is new. */
  function newIn(n: ts.Expression, entry = false): boolean {
    const e = bare(n), again = (x: ts.Expression) => newIn(x, entry);
    if (isAssign(e)) return again(e.right);
    if (ts.isIdentifier(e)) { const set = setBefore(e); if (set) return again(set); }
    if (isOurs(e)) return ts.isCallExpression(e) && /^(concat|with|toSpliced)$/.test(called(e)) || ts.isIdentifier(e) && !!later(meaning(e)!).length && meaning(e) !== symbol;
    if (isEither(e)) return again(e.left) || again(e.right);
    if (ts.isConditionalExpression(e)) return again(e.whenTrue) || again(e.whenFalse);
    if (ts.isArrayLiteralExpression(e)) { const more = e.elements.some(ts.isSpreadElement); return e.elements.some(x => ts.isSpreadElement(x) ? !isOurs(x.expression) : more && !isOurs(x) || newIn(x)); }
    if (ts.isObjectLiteralExpression(e)) { const more = e.properties.some(ts.isSpreadAssignment); return entry && e.properties.length > 0 && !more || e.properties.some(p => ts.isSpreadAssignment(p) ? !isOurs(p.expression) : ts.isMethodDeclaration(p) || ts.isAccessor(p) || newIn(ts.isPropertyAssignment(p) ? p.initializer : p.name)); }
    if (ts.isNewExpression(e)) return called(e) !== 'Date' && !(TABLES.test(called(e)) && !e.arguments?.length);
    if (ts.isCallExpression(e) && (NUMBERS.test(e.expression.getText()) || e.expression.getText() === 'Object.create')) return false;
    if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e) || ts.isTypeOfExpression(e) || ts.isVoidExpression(e) || ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || e.kind === K.NullKeyword || e.kind === K.TrueKeyword || e.kind === K.FalseKeyword || ts.isIdentifier(e) && e.text === 'undefined' || ts.isBinaryExpression(e) && SUMS.has(e.operatorToken.kind)) return false;
    // A name for a number or a date. An empty list with a name can have got entries since.
    if (ts.isIdentifier(e)) { const s = meaning(e), d = s?.valueDeclaration, i = d && ts.isVariableDeclaration(d) && !ts.findAncestor(e, x => x === d) && !later(s).length && d.initializer; if (i && !ts.isArrayLiteralExpression(bare(i)) && !ts.isObjectLiteralExpression(bare(i)) && !(ts.isNewExpression(bare(i)) && called(bare(i)) !== 'Date') && !again(i)) return false; }
    const SMALL = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.StringLiteral | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void, small = (t: ts.Type): boolean => t.isUnion() ? t.types.every(small) : !!(t.flags & SMALL), t = checker.getTypeAtLocation(e);
    return !!(t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) || !small(t);
  }
  for (const n of uses(symbol)) if ((n.parent as ts.NamedDeclaration).name !== n || ts.isPropertyAccessExpression(n.parent)) use(n, true);
  const puts = ({ at, to }: typeof found[number]): boolean => {
    if (ts.isCallExpression(at)) {
      const m = called(at), l = [...at.arguments]; if (m === 'splice' && l.length < 3) return false;
      return m === 'set' ? !l[1] || newIn(l[1], true) : l.slice(m === 'splice' ? 2 : 0).some(x => !isOurs(ts.isSpreadElement(x) ? x.expression : x));
    }
    const op = at.operatorToken.kind; if (op === K.PlusEqualsToken) { const t = [at.left, at.right].map(x => checker.getTypeAtLocation(x).flags); return t.some(f => f & ts.TypeFlags.StringLike) || !t.some(f => f & ts.TypeFlags.NumberLike); }
    return (op === K.EqualsToken || SKIPS.has(op)) && newIn(at.right, ts.isElementAccessExpression(to) && !ts.isStringLiteralLike(to.argumentExpression));
  };
  return [...new Set(found.filter(puts).map(({ at }) => source.getLineAndCharacterOfPosition(at.getStart()).line + 1))].sort((a, b) => a - b);
}
