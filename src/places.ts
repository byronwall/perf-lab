/** The lines of a file that add to a variable, and what a CPU sample must show so that one of them ran. Only what the file itself shows counts: data can
 *  also come in under another name, and that is not looked for. */
import ts from 'typescript';
import type { Lines, Place } from './recording.ts';

type Fn = ts.SignatureDeclaration | ts.ClassStaticBlockDeclaration | ts.SourceFile;
/** One file as `declared.ts` read it: what a name means, and all uses of a variable. */
export type Read = { source: ts.SourceFile; checker: ts.TypeChecker; meaning: (n: ts.Identifier) => ts.Symbol | undefined; uses: (s: ts.Symbol) => ts.Identifier[] };
/** Whether a line adds data each time that it runs. `maybe`: it can also add nothing, or only a number. */
type Adds = 'yes' | 'maybe' | 'no';

const K = ts.SyntaxKind;
const ADDS = new Set(['set', 'add', 'push', 'unshift', 'splice', 'append', 'enqueue']);
/** Calls that take out something that the variable goes on holding. */
const TAKES = new Set(['get', 'at', 'find', 'findLast', 'values', 'entries']);
const TABLES = /^(Map|Set|WeakMap|WeakSet|Array)$/;
const NUMBERS = /^(Date\.\w+|performance\.now|process\.(hrtime|uptime)|Math\.\w+|Number(\.\w+)?|parseInt|parseFloat|Boolean)$/;
const SUMS = new Set([K.MinusToken, K.AsteriskToken, K.AsteriskAsteriskToken, K.SlashToken, K.PercentToken, K.AmpersandToken, K.BarToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken, K.InKeyword, K.InstanceOfKeyword]);
/** The right side of these runs only sometimes. */
const SKIPS = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken, K.QuestionQuestionEqualsToken, K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken]);

const isFn = (n: ts.Node): n is Fn => ts.isFunctionLike(n) || ts.isSourceFile(n) || ts.isClassStaticBlockDeclaration(n);
const fnOf = (n: ts.Node) => ts.findAncestor(n.parent, isFn) as Fn;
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

/** `own`: where the variable is declared. `lines`: all lines that put something in it. `code`: those that add each time that they run. */
export function placesOf(read: Read, symbol: ts.Symbol, own: ts.Declaration): { lines: number[]; code: Place[] } {
  const { source } = read, adds = [...addsTo(read, symbol, own)].filter(([, a]) => a !== 'no'), place = placer(read);
  return { lines: [...new Set(adds.map(([n]) => source.getLineAndCharacterOfPosition(n.getStart()).line + 1))].sort((a, b) => a - b), code: adds.filter(([, a]) => a === 'yes').map(([n]) => place(n)).sort((a, b) => a.line - b.line) };
}

/** The calls and assignments that put something in a variable. */
function addsTo({ checker, meaning, uses }: Read, symbol: ts.Symbol, own: ts.Declaration): Map<ts.Node, Adds> {
  /** Variables that only hold what was taken out of this one. */
  const taken = new Set([symbol]), found: { at: ts.CallExpression | ts.BinaryExpression; to: ts.Expression }[] = [];
  const symbolOf = (n: ts.Expression) => ts.isIdentifier(n) ? meaning(n) : undefined, isOurs = (n: ts.Expression) => { const s = symbolOf(rootOf(n)); return !!s && taken.has(s); };
  const later = (s: ts.Symbol) => uses(s).flatMap(n => isAssign(n.parent) && n.parent.left === n ? [n.parent] : []);
  /** Whether a variable of a function is put into this one, such as a list that is new for its key. */
  const isPut = (s: ts.Symbol) => uses(s).some(n => { const e = isAssign(n.parent) && n.parent.left === n ? n.parent : n, p = e.parent; return ts.isCallExpression(p) && p.expression !== e && ADDS.has(called(p)) && isOurs(p.expression) || isAssign(p) && p.right === e && isOurs(p.left); });
  const name = (n: ts.BindingName, mixed: boolean): void => {
    if (!ts.isIdentifier(n)) { for (const e of n.elements) if (!ts.isOmittedExpression(e)) name(e.name, mixed); return; }
    const s = meaning(n); if (!s || taken.has(s) || (mixed || later(s).some(a => newIn(a.right, 'yes') !== 'no')) && !isPut(s)) return;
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
  const all = (l: Adds[]): Adds => l.every(x => x === l[0]) ? l[0] ?? 'no' : 'maybe', any = (l: Adds[]): Adds => l.includes('yes') ? 'yes' : l.includes('maybe') ? 'maybe' : 'no';
  /** Whether a value is new data: not empty, no number, boolean, date or fixed text, and not what the variable already has. `unknown`: the answer when the file does not show it. */
  function newIn(n: ts.Expression, unknown: Adds, entry = false): Adds {
    const e = bare(n), again = (x: ts.Expression) => newIn(x, unknown, entry);
    if (isAssign(e)) return again(e.right);
    if (ts.isIdentifier(e)) { const set = setBefore(e); if (set) return again(set); }
    if (isOurs(e)) return ts.isCallExpression(e) && /^(concat|with|toSpliced)$/.test(called(e)) || ts.isIdentifier(e) && later(meaning(e)!).length && meaning(e) !== symbol ? 'maybe' : 'no';
    if (isEither(e)) return all([again(e.left), again(e.right)]);
    if (ts.isConditionalExpression(e)) return all([again(e.whenTrue), again(e.whenFalse)]);
    if (ts.isArrayLiteralExpression(e)) { const more = e.elements.some(ts.isSpreadElement); return any(e.elements.map(x => ts.isSpreadElement(x) ? isOurs(x.expression) ? 'no' : 'maybe' : more && !isOurs(x) ? 'yes' : newIn(x, 'yes'))); }
    if (ts.isObjectLiteralExpression(e)) { const more = e.properties.some(ts.isSpreadAssignment); return entry && e.properties.length && !more ? 'yes' : any(e.properties.map(p => ts.isSpreadAssignment(p) ? isOurs(p.expression) ? 'no' : 'maybe' : ts.isMethodDeclaration(p) || ts.isAccessor(p) ? 'yes' : newIn(ts.isPropertyAssignment(p) ? p.initializer : p.name, more ? 'maybe' : 'yes'))); }
    if (ts.isNewExpression(e)) return called(e) === 'Date' || TABLES.test(called(e)) && !e.arguments?.length ? 'no' : 'yes';
    if (ts.isCallExpression(e) && (NUMBERS.test(e.expression.getText()) || e.expression.getText() === 'Object.create')) return 'no';
    if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e) || ts.isTypeOfExpression(e) || ts.isVoidExpression(e) || ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || e.kind === K.NullKeyword || e.kind === K.TrueKeyword || e.kind === K.FalseKeyword || ts.isIdentifier(e) && e.text === 'undefined' || ts.isBinaryExpression(e) && SUMS.has(e.operatorToken.kind)) return 'no';
    // A name for a number or a date. An empty list with a name can have got entries since.
    if (ts.isIdentifier(e)) { const s = meaning(e), d = s?.valueDeclaration, i = d && ts.isVariableDeclaration(d) && !ts.findAncestor(e, x => x === d) && !later(s).length && d.initializer; if (i && !ts.isArrayLiteralExpression(bare(i)) && !ts.isObjectLiteralExpression(bare(i)) && !(ts.isNewExpression(bare(i)) && called(bare(i)) !== 'Date') && again(i) === 'no') return 'no'; }
    const SMALL = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.StringLiteral | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void, small = (t: ts.Type): boolean => t.isUnion() ? t.types.every(small) : !!(t.flags & SMALL), t = checker.getTypeAtLocation(e);
    return t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ? unknown : small(t) ? 'no' : 'yes';
  }
  /** Only a list or a table of the language is known to add. A class of the program can do anything in its `add`. */
  const isTable = (n: ts.Expression): boolean => { const e = bare(n); return ts.isArrayLiteralExpression(e) || ts.isNewExpression(e) && TABLES.test(called(e)) || (isEither(e) || isAssign(e)) && isTable(e.right); };
  const type = ts.isVariableDeclaration(own) ? own.type : undefined, known = ts.isVariableDeclaration(own) && (own.initializer ? isTable(own.initializer) : !type) || !!type && (ts.isArrayTypeNode(type) || ts.isTypeReferenceNode(type) && TABLES.test(type.typeName.getText()));

  for (const n of uses(symbol)) if ((n.parent as ts.NamedDeclaration).name !== n || ts.isPropertyAccessExpression(n.parent)) use(n, true);
  return new Map(found.map(({ at, to }): [ts.Node, Adds] => {
    if (ts.isCallExpression(at)) {
      const m = called(at), l = [...at.arguments]; if (m === 'splice' && l.length < 3) return [at, 'no'];
      const a = m === 'set' ? l[1] ? newIn(l[1], 'yes', true) : 'maybe' : any(l.slice(m === 'splice' ? 2 : 0).map(x => isOurs(ts.isSpreadElement(x) ? x.expression : x) ? 'no' : ts.isSpreadElement(x) ? 'maybe' : 'yes'));
      return [at, a === 'yes' && (m === 'append' || m === 'enqueue' || !known && symbolOf(bare((to as ts.PropertyAccessExpression).expression)) === symbol) ? 'maybe' : a];
    }
    const op = at.operatorToken.kind; if (op === K.PlusEqualsToken) { const t = [at.left, at.right].map(x => checker.getTypeAtLocation(x).flags); return [at, t.some(f => f & ts.TypeFlags.StringLike) ? 'yes' : t.some(f => f & ts.TypeFlags.NumberLike) ? 'no' : 'maybe']; }
    if (op !== K.EqualsToken && !SKIPS.has(op)) return [at, 'no'];
    const index = ts.isElementAccessExpression(to) && !ts.isStringLiteralLike(to.argumentExpression);
    return [at, newIn(at.right, index || ts.isIdentifier(to) ? 'yes' : 'maybe', index)];
  }));
}

/** What says that a line of the file ran. */
function placer({ source, meaning }: Read): (add: ts.Node) => Place {
  const at = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1, { fns, throws } = functions(source);
  const begins = (f: Fn): Lines => ts.isSourceFile(f) ? [1, 1] : [at(f.getStart()), Math.max(at(f.getStart()), at(f.getChildren(source).find(c => c.kind === K.OpenParenToken)?.getStart() ?? f.getStart()))];
  /** Everything of one function, without the functions inside it. */
  const within = (f: ts.Node, each: (n: ts.Node) => void) => ts.forEachChild(f, function go(n) { each(n); if (!isFn(n)) ts.forEachChild(n, go); });
  /** What code of another file does is not known, and what a function does that is given. It can throw. */
  const isForeign = (n: ts.Expression) => { const r = rootOf(n), d = ts.isIdentifier(r) ? meaning(r)?.declarations?.[0] : undefined; return !!d && (ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d) || r === n && (ts.isParameter(d) || ts.isBindingElement(d))); };
  const canThrow = (n: ts.Node) => throws.has(called(n)) || (ts.isCallExpression(n) || ts.isNewExpression(n)) && isForeign(n.expression);
  return add => {
    const f = fnOf(add), b = begins(f), name = nameOf(f), beside = fns.filter(o => o !== f && begins(o)[0] <= b[1] && begins(o)[1] >= b[0]).map(nameOf);
    const out: Place = { line: at(add.getStart()), name, top: ts.isSourceFile(f), begins: b, beside, unclear: beside.includes(name) };
    // Each run of the function comes to the line and ends it, unless something before that can end it or go around it: a branch, a loop, a `try`, an early way out, an await that can fail, or a call that can throw.
    let sure = true, start = add.getStart();
    for (let n = add; n !== f; n = n.parent) { const p = n.parent; if (ts.isIfStatement(p) && p.expression !== n || ts.isConditionalExpression(p) && p.condition !== n || ts.isCaseOrDefaultClause(p) || ts.isCatchClause(p) || ts.isTryStatement(p) && p.tryBlock === n && !!p.catchClause || ts.isIterationStatement(p, false) || ts.isParameter(p) || ts.isBinaryExpression(p) && p.right === n && SKIPS.has(p.operatorToken.kind)) sure = false; }
    if (ts.isBinaryExpression(add) && SKIPS.has(add.operatorToken.kind)) { sure = false; start = add.right.getStart(); }
    for (let n: ts.Node | undefined = ts.isCallExpression(add) ? add.expression : ts.isBinaryExpression(add) ? add.left : undefined; n && 'expression' in n; n = n.expression as ts.Node) if ('questionDotToken' in n && n.questionDotToken) sure = false;
    within(f, n => { if (n.getStart() >= add.end) return; const inAdd = n.pos >= add.pos && n.end <= add.end; if (ts.isAwaitExpression(n) || ts.isYieldExpression(n) || throws.has(called(n)) || !inAdd && canThrow(n)) { sure = false; if (inAdd) start = Math.max(start, n.end); } else if (ts.isReturnStatement(n) || ts.isThrowStatement(n) || ts.isContinueStatement(n) || ts.isBreakStatement(n)) sure = false; });
    if (sure) return out;
    const calls = new Set<string>(), others = new Set<string>(); within(f, n => { const c = called(n); if (c) (n.getStart() >= start && n.end <= add.end ? calls : others).add(c); });
    const text = source.text, starts = source.getLineStarts(), a = at(start), z = at(add.end), clear = (s: string) => /^[\s{}();,]*$/.test(s.replace(/\/\/.*/, ''));
    return { ...out, only: { calls: [...calls].filter(c => !others.has(c)), lines: [clear(text.slice(starts[a - 1], start)) ? a : a + 1, clear(text.slice(add.end, starts[z] ?? text.length)) ? z : z - 1] } };
  };
}

/** As V8 names it, without what stands before the last dot. */
const nameOf = (f: Fn): string => {
  if (ts.isSourceFile(f) || ts.isClassStaticBlockDeclaration(f)) return ''; if (ts.isConstructorDeclaration(f)) return f.parent.name?.text ?? '';
  const p = f.parent, n: ts.Node | undefined = f.name ?? (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) ? p.name : isAssign(p) ? ts.isPropertyAccessExpression(p.left) ? p.left.name : p.left : undefined);
  return n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n)) ? n.text : '';
};

const known = new WeakMap<ts.SourceFile, { fns: Fn[]; throws: Set<string> }>();
/** All functions of a file, and the names of those that can throw, also through what they call. */
function functions(source: ts.SourceFile) {
  let out = known.get(source); if (out) return out; const fns: Fn[] = [], throws = new Set(['parse']); known.set(source, out = { fns, throws });
  const calls = new Map<string, Set<string>>(), visit = (n: ts.Node, f: string) => { if (isFn(n) && !ts.isSourceFile(n)) { fns.push(n); f = nameOf(n) || f; } const c = ts.isThrowStatement(n) ? 'parse' : called(n); if (c && f) (calls.get(f) ?? calls.set(f, new Set()).get(f)!).add(c); ts.forEachChild(n, x => visit(x, f)); }; visit(source, '');
  for (let n = 0; n !== throws.size;) { n = throws.size; for (const [f, l] of calls) for (const c of l) if (throws.has(c)) throws.add(f); }
  return out;
}
