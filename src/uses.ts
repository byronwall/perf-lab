/** What the code of one file does with a variable. An event is only named when this knows EVERY use of the variable, and of the data taken out of it:
 *  each is a known read, or a known way to add. The first use that it does not know ends the question, and `why` says which it is.
 *  So a way to add that nobody thought of gives no answer, and not a wrong one. */
import ts from 'typescript';

/** One file as `declared.ts` read it: what a name means, and all uses of a variable. */
export type Read = { source: ts.SourceFile; checker: ts.TypeChecker; isLibrary: (f: ts.SourceFile) => boolean; meaning: (n: ts.Identifier) => ts.Symbol | undefined; uses: (s: ts.Symbol) => ts.Identifier[] };
export type Uses = { /** What adds: a call or an assignment. */ adds: ts.Node[]; /** Why no event is named, in a few words. */ why?: string };
export type Fn = ts.SignatureDeclaration | ts.ClassStaticBlockDeclaration | ts.SourceFile;
export const isFn = (n: ts.Node): n is Fn => ts.isFunctionLike(n) || ts.isSourceFile(n) || ts.isClassStaticBlockDeclaration(n);
export const fnOf = (n: ts.Node) => ts.findAncestor(n.parent, isFn) as Fn;

const MOST = 5000;
const K = ts.SyntaxKind, F = ts.TypeFlags;
const words = (t: string) => new Set(t.split(' '));
/** Methods of lists, tables and promises. Others are not known. These add, for the types beside them. */
const ADDS: Record<string, RegExp | undefined> = { __proto__: null as never, set: /^(Weak)?Map$/, add: /^(Weak)?Set$/, push: /^Array$/, unshift: /^Array$/, splice: /^Array$/ };
/** They call the function that they get. */
const CALLS = words('forEach some every find findLast findIndex findLastIndex filter sort toSorted map flatMap reduce reduceRight then catch finally');
/** The result holds nothing of the data. */
const READS = words('has includes indexOf lastIndexOf join toString toLocaleString delete clear forEach some every findIndex findLastIndex');
/** The result holds data. */
const TAKES = words('get at find findLast values entries keys next slice concat filter flat shift pop splice reverse sort toSorted toReversed toSpliced with finally');
/** The result holds what the function given to it returns. */
const MAPS = words('map flatMap reduce reduceRight then catch');
/** Functions of the language that keep and change nothing. `Array.from` and the like give the data on. */
const PURE = /^(JSON\.stringify|console\.\w+|Math\.\w+|Object\.keys|Array\.isArray|Number\.\w+|String|Number|Boolean|parseInt|parseFloat|isNaN|encodeURIComponent|structuredClone)$/;
const GIVES = /^(Array\.from|Array\.of|Object\.(values|entries|fromEntries|freeze)|Promise\.(all|allSettled|race|any|resolve))$/;
const TABLES = /^(Map|Set|WeakMap|WeakSet|Array|Object)$/;
const COMPARE = new Set([K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken, K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.InKeyword, K.InstanceOfKeyword, K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken]);
const SETS = new Set([K.EqualsToken, K.PlusEqualsToken, K.QuestionQuestionEqualsToken, K.BarBarEqualsToken, K.AmpersandAmpersandEqualsToken]);

const wraps = (n: ts.Node): n is ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.SatisfiesExpression | ts.TypeAssertion | ts.AwaitExpression => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n) || ts.isAwaitExpression(n);
const bare = (n: ts.Expression): ts.Expression => wraps(n) ? bare(n.expression) : n;
const isAccess = (n: ts.Node): n is ts.PropertyAccessExpression | ts.ElementAccessExpression => ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n);
const isAssign = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment;
const isEither = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && (n.operatorToken.kind === K.QuestionQuestionToken || n.operatorToken.kind === K.BarBarToken);
/** Such as `Object.keys`, or the name of a method. */
const calledName = (n: ts.Expression) => ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) ? `${n.expression.text}.${n.name.text}` : '';
const method = (n: ts.Node) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : '';
const rootOf = (n: ts.Expression): ts.Expression => { const b = bare(n); return isAccess(b) ? rootOf(b.expression) : ts.isCallExpression(b) && ts.isPropertyAccessExpression(b.expression) ? rootOf(b.expression.expression) : b; };
/** Whether a value comes from the variable itself. */
type Own = 'yes' | 'no' | 'mixed';

export function usesOf({ source, checker, isLibrary, meaning, uses }: Read, symbol: ts.Symbol, own: ts.Declaration): Uses {
  let why = ''; const lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart()).line + 1, no = (t: string, n?: ts.Node) => { why ||= n ? `Line ${lineOf(n)} ${t}` : t; };
  const LEAVES = 'gives it, or a part of it, to other code';

  // ---- what a value is
  const typeOf = (n: ts.Node) => checker.getTypeAtLocation(n);
  const every = (t: ts.Type, is: (t: ts.Type) => boolean): boolean => t.isUnion() ? t.types.every(x => every(x, is)) : is(t);
  /** The type of the language that it is, such as Map. Empty for a class of the program, and for what is not known. */
  const kindOf = (t: ts.Type): string => { if (t.isUnion()) { const l = new Set(t.types.filter(x => !(x.flags & (F.Null | F.Undefined))).map(kindOf)); return l.size === 1 ? [...l][0] : ''; } const s = checker.isTupleType(t) ? 'Array' : t.symbol && t.symbol.declarations?.every(d => isLibrary(d.getSourceFile())) ? t.symbol.name : ''; return s; };
  const NUMBERS = F.NumberLike | F.BooleanLike | F.BigIntLike | F.Null | F.Undefined | F.Void;
  /** No object that can be changed: a text, a number, or the promise of one. */
  const isPlain = (t: ts.Type): boolean => every(t, x => !!(x.flags & (NUMBERS | F.StringLike | F.ESSymbolLike)) || kindOf(x) === 'Promise' && checker.getTypeArguments(x as ts.TypeReference).every(isPlain));
  const plain = (n: ts.Node) => isPlain(typeOf(n));
  const isNumber = (n: ts.Expression) => every(typeOf(n), t => !!(t.flags & NUMBERS) || kindOf(t) === 'Date');
  /** A text that stands in the code, such as 'done'. */
  const isConstant = (n: ts.Expression) => every(typeOf(n), t => !!(t.flags & F.StringLiteral));
  /** `n + 1`, where the type of `n` is not known. */
  const isSum = (n: ts.Expression) => { const e = bare(n); return ts.isBinaryExpression(e) && COMPARE.has(e.operatorToken.kind) && [e.left, e.right].some(x => !plain(x) || isNumber(x)); };
  const isGlobal = (n: ts.Expression): boolean => ts.isIdentifier(n) ? !meaning(n)?.declarations?.some(d => d.getSourceFile() === source) : ts.isPropertyAccessExpression(n) && isGlobal(n.expression);
  /** Holds nothing yet, or only numbers. */
  const isEmpty = (n: ts.Expression): boolean => { const e = bare(n); return ts.isArrayLiteralExpression(e) ? e.elements.every(isEmpty) : ts.isObjectLiteralExpression(e) ? e.properties.every(p => ts.isPropertyAssignment(p) && isEmpty(p.initializer)) : ts.isNewExpression(e) ? !e.arguments?.length && TABLES.test(calledName(e.expression)) && isGlobal(e.expression) : ts.isCallExpression(e) ? calledName(e.expression) === 'Object.create' && e.arguments[0]?.kind === K.NullKeyword && e.arguments.length === 1 : ts.isStringLiteralLike(e) ? !e.text : ts.isIdentifier(e) ? e.text === 'undefined' : ts.isPrefixUnaryExpression(e) ? isEmpty(e.operand) : e.kind === K.NullKeyword || e.kind === K.TrueKeyword || e.kind === K.FalseKeyword || ts.isNumericLiteral(e); };

  const isBlank = (n: ts.Expression) => { const e = bare(n); return ts.isArrayLiteralExpression(e) ? !e.elements.length : ts.isObjectLiteralExpression(e) ? !e.properties.length : ts.isNewExpression(e) && isEmpty(e); };

  // ---- names and functions of the file
  const declOf = (s: ts.Symbol | undefined) => { const d = s?.valueDeclaration ?? s?.declarations?.[0]; return d?.getSourceFile() === source ? d : undefined; };
  const isExported = (d: ts.Declaration) => !!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export);
  const nameOf = (f: Fn) => ts.isFunctionDeclaration(f) ? f.name : ts.isVariableDeclaration(f.parent) && f.parent.initializer === f && ts.isIdentifier(f.parent.name) && ts.getCombinedNodeFlags(f.parent) & ts.NodeFlags.Const ? f.parent.name : undefined;
  /** The function that a name stands for. */
  const functionOf = (n: ts.Expression) => { const e = bare(n), d = ts.isIdentifier(e) ? declOf(meaning(e)) : undefined, f = d && (ts.isFunctionDeclaration(d) && d.body ? d : ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) && nameOf(d.initializer) ? d.initializer : undefined); return f && !f.asteriskToken ? f : undefined; };
  /** All calls of a function, when the file shows that there are no others. */
  const callsOf = (f: Fn): ts.CallExpression[] | undefined => {
    const name = nameOf(f), s = name && meaning(name); if (!name || !s || isExported(name.parent as ts.Declaration)) return;
    const l = uses(s).filter(n => n !== name).map(n => n.parent); return l.length && l.every((p): p is ts.CallExpression => ts.isCallExpression(p) && functionOf(p.expression) === f) ? l : undefined;
  };
  /** The call that gets a function written inside its brackets, when it is a method of a list or a promise. */
  const eachOf = (f: Fn) => { const c = f.parent; return !ts.isSourceFile(f) && ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && c.arguments.some(a => a === f) && (READS.has(method(c)) || TAKES.has(method(c)) || MAPS.has(method(c))) && kindOf(typeOf(c.expression.expression)) ? c : undefined; };
  const returned = (f: Fn) => { const out: ts.Expression[] = []; if (ts.isArrowFunction(f) && !ts.isBlock(f.body)) return [f.body]; ts.forEachChild(f, function go(n) { if (isFn(n)) return; if (ts.isReturnStatement(n) && n.expression) out.push(n.expression); ts.forEachChild(n, go); }); return out; };
  /** All that a variable is given: where it is declared, and later. `undefined` in the list: something that this cannot see. */
  const given = (s: ts.Symbol): (ts.Expression | undefined)[] => {
    const d = declOf(s); if (!d) return [undefined]; const out: (ts.Expression | undefined)[] = [];
    const p = ts.isBindingElement(d) ? ts.walkUpBindingElementsAndPatterns(d) : d;
    if (ts.isParameter(p)) { const f = p.parent as Fn, each = eachOf(f), calls = callsOf(f), i = (f as ts.SignatureDeclaration).parameters.indexOf(p); if (each) out.push((each.expression as ts.PropertyAccessExpression).expression); else if (calls) for (const c of calls) out.push(p.dotDotDotToken || c.arguments.slice(0, i + 1).some(ts.isSpreadElement) ? undefined : c.arguments[i]); else out.push(undefined); }
    else if (ts.isVariableDeclaration(p)) { if (p.initializer) out.push(p.initializer); else if (ts.isForOfStatement(p.parent.parent)) out.push(p.parent.parent.expression); }
    else out.push(undefined);
    for (const n of uses(s)) if (isAssign(n.parent) && n.parent.left === n) out.push(n.parent.right);
    return out;
  };
  /** An object that was made for this. */
  const isNew = (n: ts.Expression): boolean => { const e = bare(n), l = ts.isIdentifier(e) && homeOf(meaning(e)) === fnOf(e) ? given(meaning(e)!) : []; return ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e) || ts.isNewExpression(e) || l.length > 0 && l.every(x => x && !ts.isIdentifier(bare(x)) && isNew(x)); };
  /** The block sets the variable just before this use, so what it had before is gone. */
  const setBefore = (n: ts.Identifier) => { const st = ts.findAncestor(n, x => ts.isStatement(x) && ts.isBlock(x.parent)), l = st && (st.parent as ts.Block).statements; return l?.slice(0, l.indexOf(st as ts.Statement)).findLast(x => ts.isExpressionStatement(x) && isAssign(x.expression) && x.expression.operatorToken.kind === K.EqualsToken && ts.isIdentifier(x.expression.left) && meaning(x.expression.left) === meaning(n)) as ts.ExpressionStatement | undefined; };
  const asked = new Set<ts.Node>();
  const join = (l: Own[]): Own => !l.length ? 'no' : l.every(x => x === l[0]) ? l[0] : 'mixed';
  const from = (n: ts.Expression): Own => {
    const e = bare(n); if (asked.has(e)) return 'no'; asked.add(e);
    try {
      if (ts.isIdentifier(e)) { const s = meaning(e); if (s === symbol) return 'yes'; const set = setBefore(e); if (set) return from((set.expression as ts.BinaryExpression).right); return s ? join(given(s).filter(x => !x || !isEmpty(x)).map(x => x ? from(x) : 'no')) : 'no'; }
      if (isAccess(e)) return from(e.expression);
      if (ts.isSpreadElement(e)) return from(e.expression);
      if (ts.isCallExpression(e)) { if (method(e) === 'concat' && e.arguments.length) return join([(e.expression as ts.PropertyAccessExpression).expression, ...e.arguments].map(from)) === 'yes' ? 'yes' : 'no'; if (method(e) === 'with' || method(e) === 'toSpliced') return 'no'; if (ts.isPropertyAccessExpression(e.expression) && (TAKES.has(method(e)) || method(e) === 'set' || method(e) === 'add')) return from(e.expression.expression); if (GIVES.test(calledName(e.expression)) && e.arguments.length === 1) return from(e.arguments[0]); const f = functionOf(e.expression); return f ? join(returned(f).filter(x => !isEmpty(x)).map(from)) : 'no'; }
      if (ts.isNewExpression(e)) return TABLES.test(calledName(e.expression)) && e.arguments?.length === 1 ? from(e.arguments[0]) : 'no';
      if (isEither(e)) return isEmpty(e.right) ? from(e.left) : join([from(e.left), from(e.right)]);
      if (ts.isConditionalExpression(e)) return join([e.whenTrue, e.whenFalse].filter(x => !isEmpty(x)).map(from));
      if (isAssign(e)) return from(ts.isIdentifier(e.left) && meaning(e.left) !== symbol ? e.right : e.left);
      if (ts.isArrayLiteralExpression(e)) return e.elements.length && e.elements.every(x => from(x) === 'yes') ? 'yes' : 'no';
      return 'no';
    } finally { asked.delete(e); }
  };

  // ---- every use
  /** `put`: data that goes into the variable. The function that holds it can still build it. */
  type Way = { put?: Fn };
  const adds = new Map<ts.Node, ts.Expression[]>(), followed = new Map<ts.Symbol, Set<Fn | undefined>>(), done = new Map<ts.Node, Set<Fn | undefined>>(), putIn = new Set<ts.Symbol>(), moves: [ts.Node, ts.Expression][] = [];
  const todo: [ts.Node, Way][] = [];
  const first = <T>(m: Map<T, Set<Fn | undefined>>, k: T, w: Way) => { const s = m.get(k) ?? new Set(); m.set(k, s); return !s.has(w.put) && !!s.add(w.put); };
  const follow = (s: ts.Symbol | undefined, w: Way) => {
    if (!s || !first(followed, s, w)) return; const d = declOf(s);
    if (!d || !(ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d))) return no(LEAVES, d);
    if (isExported(d)) return no(s === symbol ? 'Its file exports it, so other files can add to it' : LEAVES, s === symbol ? undefined : d);
    for (const n of uses(s)) if ((n.parent as ts.NamedDeclaration).name !== n || !(ts.isVariableDeclaration(n.parent) || ts.isParameter(n.parent) || ts.isBindingElement(n.parent))) todo.push([n, w]);
  };
  const bind = (n: ts.BindingName, w: Way) => { if (ts.isIdentifier(n)) follow(meaning(n), w); else for (const e of n.elements) if (!ts.isOmittedExpression(e)) bind(e.name, w); };
  const add = (n: ts.Node, to: ts.Expression, values: ts.Expression[], w: Way) => {
    if (w.put) { if (fnOf(n) === w.put) { for (const v of values) put(v); return; } no('adds to data that is also in it', n); }
    else if (from(to) !== 'yes') no('adds to it in code that also gets other data', n);
    if (!adds.has(n)) { adds.set(n, values); for (const v of values) put(v); }
  };
  /** Data that goes into the variable. Who else has it, can add to it. What a call returns counts as new. */
  const put = (n: ts.Expression): void => {
    const e = bare(n);
    if (ts.isSpreadElement(e)) return put(e.expression);
    if (ts.isObjectLiteralExpression(e)) return e.properties.forEach(p => { if (ts.isPropertyAssignment(p)) put(p.initializer); else if (ts.isShorthandPropertyAssignment(p)) keep(p.name, checker.getShorthandAssignmentValueSymbol(p)); else if (ts.isSpreadAssignment(p)) put(p.expression); });
    if (ts.isArrayLiteralExpression(e)) return e.elements.forEach(put);
    if (isEither(e)) { put(e.left); return put(e.right); }
    if (ts.isConditionalExpression(e)) { put(e.whenTrue); return put(e.whenFalse); }
    if (isAssign(e)) { put(e.left); return put(e.right); }
    if (plain(e) || from(e) === 'yes') return;
    if (ts.isIdentifier(e)) return keep(e, meaning(e));
    if (e.kind === K.ThisKeyword) return no('adds an object of a class, and what its methods do is not followed', e);
    shares(e);
  };
  /** Whether it is a part of what another variable has. */
  const shares = (n: ts.Expression, seen = new Set<ts.Symbol>()): void => {
    const e = bare(n), r = rootOf(e), s = ts.isIdentifier(r) ? meaning(r) : undefined; if (!isAccess(e) && e !== r || plain(e) || from(e) === 'yes') return;
    if (r.kind === K.ThisKeyword || s && ts.isSourceFile(homeOf(s) ?? r)) return no('adds data that another variable has too', e);
    if (s && homeOf(s) && !seen.has(s) && !ts.isParameter(declOf(s)!)) { seen.add(s); for (const x of given(s)) if (x) shares(x, seen); }
  };
  const homeOf = (s: ts.Symbol | undefined) => { const d = declOf(s); return d && (ts.isVariableDeclaration(d) || ts.isParameter(d) || ts.isBindingElement(d)) ? fnOf(d) : undefined; };
  const keep = (n: ts.Node, s: ts.Symbol | undefined) => {
    const home = homeOf(s); if (!s || !home || s === symbol || plain(n)) return; putIn.add(s); follow(s, { put: home });
    // Where it had it from: the same value, or a part of something.
    const d = declOf(s)!, same = ts.isParameter(d) || ts.isVariableDeclaration(d) && !!d.initializer;
    for (const x of given(s)) if (x) { if (!same) shares(x); else if (ts.isParameter(d) || isAccess(bare(x)) || ts.isIdentifier(bare(x))) put(x); }
  };

  const use = (e: ts.Node, w: Way): void => {
    if (!first(done, e, w)) return; const p = e.parent;
    if (isAssign(p) && p.left === e) return written(p, w);
    if (ts.isPostfixUnaryExpression(p) || ts.isDeleteExpression(p) || ts.isTypeQueryNode(p)) return;
    if (ts.isExportSpecifier(p) || ts.isExportAssignment(p)) return no('Its file exports it, so other files can add to it');
    if (isAccess(e)) { const s = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(e) ? e.name : e.argumentExpression); if (s && s.flags & ts.SymbolFlags.Accessor && declOf(s)) return no('uses a getter or a setter, and what that does is not followed', e); if (ts.isPropertyAccessExpression(e) && (e.name.text === 'length' || e.name.text === 'size')) return; }
    if (plain(e)) return;
    if (wraps(p)) return use(p, w);
    if (ts.isExpressionStatement(p) || ts.isVoidExpression(p) || ts.isTypeOfExpression(p) || ts.isPrefixUnaryExpression(p) || ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p) || ts.isForStatement(p) || ts.isForInStatement(p) || ts.isSwitchStatement(p) || ts.isCaseClause(p) || ts.isComputedPropertyName(p)) return;
    if (ts.isTemplateSpan(p)) return ts.isTaggedTemplateExpression(p.parent.parent) ? no(LEAVES, e) : undefined;
    if (ts.isConditionalExpression(p)) return p.condition === e ? undefined : use(p, w);
    if (isAssign(p)) return p.operatorToken.kind === K.PlusEqualsToken ? undefined : assigned(p, w);
    if (ts.isBinaryExpression(p)) { const op = p.operatorToken.kind; return COMPARE.has(op) || op === K.CommaToken && p.left === e ? undefined : op === K.CommaToken || op === K.AmpersandAmpersandToken || isEither(p) ? use(p, w) : no(LEAVES, e); }
    if (ts.isForOfStatement(p)) return ts.isVariableDeclarationList(p.initializer) ? bind(p.initializer.declarations[0].name, w) : no(LEAVES, e);
    if (ts.isSpreadElement(p)) return ts.isArrayLiteralExpression(p.parent) ? use(p.parent, w) : passed(p.parent as ts.CallExpression, p, w);
    if (ts.isArrayLiteralExpression(p)) return use(p, w);
    if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isSpreadAssignment(p)) return use(p.parent, w);
    if (ts.isVariableDeclaration(p)) return bind(p.name, w);
    if (isAccess(p)) return p.expression !== e ? undefined : ts.isCallExpression(p.parent) && p.parent.expression === p ? called(p.parent, p, w) : use(p, w);
    if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression !== e) return passed(p, e as ts.Expression, w);
    if (ts.isReturnStatement(p) || ts.isArrowFunction(p)) return leaves(e, w);
    no(LEAVES, e);
  };
  /** `x = …`, `x.y = …`, `x[k] = …`. */
  const written = (p: ts.BinaryExpression, w: Way) => {
    const to = p.left, op = p.operatorToken.kind, whole = ts.isIdentifier(to);
    if (!whole && !isAccess(to)) return no(LEAVES, p);
    if (whole && meaning(to) !== symbol) { if (w.put) put(p.right); return; }
    // `(x[k] ??= []).push(…)`: what is set is used at once.
    use(p, w);
    if (!SETS.has(op) || isEmpty(p.right) || isNumber(p.right) || op !== K.PlusEqualsToken && isConstant(p.right) || whole && from(p.right) === 'yes') return;
    // Without its type, it can be a number.
    if ((op === K.PlusEqualsToken || !whole) && typeOf(p.right).flags & (F.Any | F.Unknown)) no('sets a value, and its kind is not known', p);
    add(p, whole ? to : to.expression, [p.right], w);
  };
  /** `y = x`. */
  const assigned = (p: ts.BinaryExpression, w: Way) => {
    const to = bare(p.left as ts.Expression); if (ts.isIdentifier(to)) { if (meaning(to) !== symbol) follow(meaning(to), w); } else if (isAccess(to)) moves.push([p, to.expression]); else no(LEAVES, p);
    use(p, w);
  };
  /** `x.y()`. */
  const called = (c: ts.CallExpression, a: ts.PropertyAccessExpression | ts.ElementAccessExpression, w: Way): void => {
    const name = method(c), kind = kindOf(typeOf(a.expression)), l = [...c.arguments], adds = ADDS[name], unknown = () => no(name ? `calls ${name}(), and what that does to it is not known` : LEAVES, c);
    if (adds && (!kind || adds.test(kind)) && !(name === 'splice' && l.length < 3)) {
      const values = name === 'set' ? l.slice(1) : name === 'splice' ? l.slice(2) : l;
      if (!kind) unknown(); else if (name === 'set' && l[1] && (isNumber(l[1]) || isSum(l[1]) || isConstant(l[1]))) no('sets a number or a fixed text, and that can be in an entry that is there', c); else if (name === 'add' && !values.every(isNew)) no('can add what is in it already', c);
      add(c, a.expression, values, w); if (kind) use(c, w); return;
    }
    if (!kind || adds && !adds.test(kind) || !adds && !READS.has(name) && !TAKES.has(name) && !MAPS.has(name)) return unknown();
    if (CALLS.has(name)) for (const g of name.startsWith('reduce') ? l.slice(0, 1) : l) {
      const b = bare(g), f = ts.isArrowFunction(b) || ts.isFunctionExpression(b) ? b : functionOf(g);
      if (f) for (const q of f.parameters) bind(q.name, w); else if (!(ts.isIdentifier(b) && PURE.test(b.text) && isGlobal(b))) no(LEAVES, c);
    }
    if (TAKES.has(name)) use(c, w);
  };
  /** `f(x)`. */
  const passed = (c: ts.CallExpression | ts.NewExpression, e: ts.Expression, w: Way): void => {
    const name = calledName(c.expression), f = functionOf(c.expression), i = c.arguments!.indexOf(e);
    if (ts.isNewExpression(c)) return TABLES.test(name) && isGlobal(c.expression) ? use(c, w) : no(LEAVES, c);
    if (isGlobal(c.expression) && PURE.test(name)) return;
    if (isGlobal(c.expression) && GIVES.test(name) && c.arguments.length === 1) return use(c, w);
    if (f) { const q = f.parameters[Math.min(i, f.parameters.length - 1)]; if (!q || c.arguments.slice(0, i + 1).some(ts.isSpreadElement) || i >= f.parameters.length && !q.dotDotDotToken) return no(LEAVES, c); return bind(q.name, w); }
    if (ts.isPropertyAccessExpression(c.expression) && kindOf(typeOf(c.expression.expression))) {
      const m = method(c), to = c.expression.expression;
      if (ADDS[m]) { moves.push([c, to]); return; }
      if (READS.has(m) || m === 'get') return;
      if (m === 'concat') return use(c, w);
    }
    no(LEAVES, c);
  };
  /** `return x`. */
  const leaves = (e: ts.Node, w: Way) => {
    const f = fnOf(e), each = eachOf(f); if (each) { if (MAPS.has(method(each))) use(each, w); return; }
    const calls = 'asteriskToken' in f && f.asteriskToken ? undefined : callsOf(f); if (!calls) return no(LEAVES, e);
    for (const c of calls) use(c, w);
  };

  // ---- adds that need more: data that goes back in, and data of others
  /** A variable of the file from which data is taken out again, such as a queue. */
  const isQueue = (s: ts.Symbol) => uses(s).some(n => { let t: ts.Node = n; while (isAccess(t.parent) && t.parent.expression === t) t = t.parent; const p = t.parent; return isAssign(p) && p.left === t && (t === n || isEmpty(p.right)) || ts.isCallExpression(p) && p.expression === t && /^(shift|pop|splice|clear|delete)$/.test(method(p)); });
  /** What a function is given stands in the call too, so its parameters are not followed to its other calls. */
  const queueIn = (n: ts.Node, at: Fn, seen: Set<ts.Symbol | ts.Node>): string => {
    let out = ''; const go = (x: ts.Node): void => {
      if (out || seen.has(x)) return; seen.add(x);
      if (ts.isCallExpression(x)) { const f = functionOf(x.expression); if (f) { for (const q of f.parameters) if (ts.isIdentifier(q.name)) seen.add(meaning(q.name)!); for (const r of returned(f)) out ||= queueIn(r, f, seen); } const r = ts.isPropertyAccessExpression(x.expression) && /^(shift|pop|splice)$/.test(method(x)) ? rootOf(x.expression.expression) : undefined; if (r?.kind === K.ThisKeyword) out ||= x.expression.getText().slice(0, 40); }
      if (ts.isIdentifier(x) && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) && !(ts.isPropertyAssignment(x.parent) && x.parent.name === x)) {
        const s = meaning(x), home = homeOf(s); if (s && s !== symbol && home && !seen.has(s)) { seen.add(s); if (home !== at && !ts.findAncestor(home, h => h === at) && !plain(x) && isQueue(s)) out ||= s.name; else for (const g of given(s)) if (g) out ||= queueIn(g, fnOf(g), seen); }
      }
      ts.forEachChild(x, go);
    }; go(n); return out;
  };

  if (!ts.isVariableDeclaration(own) || !ts.isIdentifier(own.name)) no(ts.isParameter(own) || ts.isBindingElement(own) ? 'It comes from other code' : 'It is no variable that is declared in its file');
  else if (own.initializer && !isEmpty(own.initializer)) no(ts.isNewExpression(bare(own.initializer)) && !(bare(own.initializer) as ts.NewExpression).arguments?.length ? 'What the methods of its class do is not followed' : 'It can have had data from its start');
  follow(symbol, {});
  // After the first use that is not known, the rest is only for the list of lines.
  for (let i = 0, more = 200; i < todo.length && more > 0; i++) { use(...todo[i]); if (why) more--; else if (i > MOST) no('It has too many uses to follow them all'); }
  for (const [n, to] of moves) { const r = rootOf(to), s = ts.isIdentifier(r) ? meaning(r) : undefined; if (from(to) !== 'yes' && !(s && putIn.has(s))) no('puts data of it in another place too', n); }
  for (const [n, values] of adds) {
    if (ts.findAncestor(n, x => isFn(x) || ts.isPropertyDeclaration(x))?.kind === K.PropertyDeclaration) no('adds to it where a class sets its fields', n);
    // An empty list has no bytes to speak of. What comes into it is an add of its own.
    if (values.every(isBlank)) { adds.delete(n); continue; }
    const l = values.filter(v => !isEmpty(v)).map(from);
    // The same data goes back in, such as when a cache moves an entry to its end.
    if (l.length && l.every(x => x === 'yes')) { adds.delete(n); continue; }
    if (l.includes('mixed')) no('can put back what was already in it', n);
    const q = queueIn(n, fnOf(n), new Set()); if (q) no(`adds what waited in ${q}, and more than one event can have put it there`, n);
  }
  return { adds: [...adds.keys()], ...(why ? { why } : {}) };
}
