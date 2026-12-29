// Counts how often a function gets arguments that it had before. `perfly repeats` loads this in place of the recorder. It changes nothing in
// the program: each function gets a breakpoint with a condition. V8 runs the condition at each call, and since it is always false, never stops.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join } from 'node:path';
import { types } from 'node:util';
import { threadId } from 'node:worker_threads';

const { out, functions } = JSON.parse(readFileSync(process.env.PERFLY_REPEATS, 'utf8')), now = () => performance.now();
/** The most values in one call, and ms for one function and for all. `most` of a function: with more calls than that, each is too short to keep its answer. */
const VALUES = 300_000, MS = 2000, ALL = 15_000;
let spent = 0;

// ---- arguments as text ----
const ids = new WeakMap(), symbols = new Map(); let next = 0;
const id = (v, m = ids) => { let n = m.get(v); if (n === undefined) m.set(v, n = ++next); return n; };
class Unreadable extends Error {}
/** Two values have one text only if they look the same to the program. It runs no code of the program, so no getter and no toJSON. An object of a
 *  class, a function and a thing of the runtime are also told apart by which one it is: a part of them can be hidden. */
function write(h, args) {
  let left = VALUES, text = ''; const seen = new Map();
  const add = s => { text += s; if (text.length > 65536) { h.update(text); text = ''; } };
  const walk = v => {
    if (--left < 0) throw new Unreadable('its arguments are too large');
    switch (typeof v) {
      case 'string': return add(`s${v.length}:${v}`);
      case 'number': return add(Object.is(v, -0) ? 'n-0;' : `n${v};`);
      case 'undefined': return add('u;');
      case 'boolean': return add(v ? 't;' : 'f;');
      case 'bigint': return add(`b${v};`);
      case 'symbol': return add(`y${id(v, symbols)};`);
      case 'function': return add(`F${id(v)};`);
    }
    if (v === null) return add('0;');
    if (seen.has(v)) return add(`#${seen.get(v)};`);
    seen.set(v, seen.size);
    if (types.isProxy(v)) return add(`P${id(v)};`);
    if (ArrayBuffer.isView(v) || types.isAnyArrayBuffer(v)) {
      const b = ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : Buffer.from(v); left -= b.length >> 3; if (left < 0) throw new Unreadable('its arguments are too large');
      const kind = Object.getPrototypeOf(v), pooled = kind === Buffer.prototype && v.buffer.byteLength === Buffer.poolSize; // where a small Buffer is in the pool of Node is chance
      add(`B${id(kind)}@${pooled ? '' : v.byteOffset}:${b.length}:`); h.update(text); text = ''; return void h.update(b);
    }
    const proto = Object.getPrototypeOf(v), plain = proto === Object.prototype || proto === null;
    if (Array.isArray(v) && proto === Array.prototype) add(`[${v.length}`);
    else if (types.isMap(v) && proto === Map.prototype) { add(`M${v.size}`); Map.prototype.forEach.call(v, (x, k) => { walk(k); walk(x); }); }
    else if (types.isSet(v) && proto === Set.prototype) { add(`S${v.size}`); Set.prototype.forEach.call(v, walk); }
    else if (types.isDate(v) && proto === Date.prototype) add(`D${Date.prototype.getTime.call(v)}`);
    else if (types.isRegExp(v) && proto === RegExp.prototype) add(`R${v.source}/${v.flags}`);
    else add(plain ? '{' : `O${id(v)}{`);
    for (const k of Reflect.ownKeys(v)) {
      const d = Reflect.getOwnPropertyDescriptor(v, k);
      if (Array.isArray(v)) { if (k === 'length') continue; }
      walk(k); if ('value' in d) walk(d.value); else { walk(d.get); walk(d.set); }
    }
    add('}');
  };
  for (const v of args) walk(v);
  h.update(text);
}

// ---- the calls ----
const kept = functions.map(() => ({ calls: 0, again: 0, unread: 0, ms: 0, stopped: false, short: false, why: '', points: [], seen: new Set() }));
globalThis[Symbol.for('perfly.repeats')] = (i, self, args) => {
  const f = kept[i]; if (f.stopped) return false;
  const t = now(); f.calls++;
  try { const h = createHash('sha1'); write(h, [self === globalThis ? undefined : self, ...args]); const k = h.digest('latin1'); if (f.seen.has(k)) f.again++; else f.seen.add(k); }
  catch (e) { f.unread++; if (e instanceof Unreadable) f.why = e.message; }
  const ms = now() - t; f.ms += ms; spent += ms;
  if (f.calls > functions[i].most) f.short = true;
  if (f.short || f.ms > MS || spent > ALL) { f.stopped = true; for (const breakpointId of f.points) session.post('Debugger.removeBreakpoint', { breakpointId }); }
  return false;
};

// ---- where the functions begin ----
/** Reads the head of a function, from its `(` or its only parameter. Gives the place of the code after it, and how to name the arguments there. */
function head(text, at) {
  let i = at, params;
  const space = () => { for (let m; (m = /^(?:\s+|\/\/[^\n]*|\/\*[^]*?\*\/)/.exec(text.slice(i, i + 5000))); ) i += m[0].length; };
  const word = /^(?:async\s+)?(?:function\s*\*?\s*[\w$]*\s*)?/.exec(text.slice(i, i + 500))[0]; i += word.length;
  if (text[i] === '(') {
    let deep = 0, from = i + 1, quote = ''; params = [];
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '/' && (text[i + 1] === '*' || text[i + 1] === '/')) i = text.indexOf(text[i + 1] === '*' ? '*/' : '\n', i) + (text[i + 1] === '*' ? 1 : 0);
      else if ('([{'.includes(c)) deep++;
      else if (')]}'.includes(c)) { if (!--deep) break; } else if (c === ',' && deep === 1) { params.push(text.slice(from, i)); from = i + 1; }
    }
    if (text.slice(from, i).trim()) params.push(text.slice(from, i)); i++;
  } else { const m = /^[\w$]+/.exec(text.slice(i, i + 200)); if (!m) return; params = [m[0]]; i += m[0].length; }
  space(); const arrow = text.startsWith('=>', i); if (arrow) { i += 2; space(); }
  if (text[i] === '{') { i++; space(); } else if (!arrow) return;
  if (!arrow) return { at: i, args: 'this, arguments' };
  // An arrow function has no `arguments`. A pattern such as `{ a, b }` is also an object with those parts.
  const names = params.map(p => p.trim()).map(p => /^(?:\.\.\.)?[\w$]+$/.test(p) ? p : /^([\w$]+)\s*=[^=>]/.exec(p)?.[1] ?? (/^[[{][^=]*$/.test(p) ? p : undefined));
  if (params.some(p => /\]\s*:/.test(p))) return { why: 'a name in its parameters is computed, and to read it again would run code of the program' };
  return names.includes(undefined) ? { why: 'its parameters have default values in a pattern' } : { at: i, args: `undefined, [${names}]` };
}

const session = new Session(); session.connect();
const post = (m, p) => { let r, bad; session.post(m, p, (e, x) => { bad = e; r = x; }); if (bad) throw new Error(bad.message); return r; };
session.on('Debugger.scriptParsed', ({ params: s }) => {
  const file = s.url.replace(/^file:\/\//, ''); let text, lines;
  functions.forEach((f, i) => {
    if (f.file !== file) return;
    try {
      if (text === undefined) { text = post('Debugger.getScriptSource', { scriptId: s.scriptId }).scriptSource; lines = [0]; for (let j = text.indexOf('\n'); j >= 0; j = text.indexOf('\n', j + 1)) lines.push(j + 1); }
      const h = head(text, lines[f.line - 1] + f.col - 1); if (!h?.args) { kept[i].why = h?.why ?? 'its code could not be read'; return; }
      let l = 0, r = lines.length; while (l < r) { const m = (l + r) >> 1; if (lines[m] <= h.at) l = m + 1; else r = m; }
      const { locations } = post('Debugger.getPossibleBreakpoints', { start: { scriptId: s.scriptId, lineNumber: l - 1, columnNumber: h.at - lines[l - 1] }, restrictToFunction: true });
      if (!locations.length) { kept[i].why = 'it has no place to count its calls'; return; }
      const { lineNumber, columnNumber } = locations[0];
      // The first place where V8 can stop must be reached once in a call. In a loop, only the first value of `for (let i = 0; …)` is.
      const at = lines[lineNumber] + columnNumber, before = text.slice(h.at, at), first = /^for\s*\((?:(?:let|var|const)\s+[\w$]+\s*=\s*)$/.test(before) || /^for\s*\(\s*$/.test(before.slice(before.search(/\bfor\b/))) && /^[\w$]+\s*=[^=]/.test(text.slice(at, at + 200));
      if (!first && /\b(?:while|do|for)\b/.test(before)) { kept[i].why = 'its code begins with a loop'; return; }
      kept[i].points.push(post('Debugger.setBreakpoint', { location: { scriptId: s.scriptId, lineNumber, columnNumber }, condition: `globalThis[Symbol.for('perfly.repeats')](${i}, ${h.args})` }).breakpointId);
    } catch (e) { kept[i].why = e.message; }
  });
});
post('Debugger.enable');
process.on('exit', () => { try {writeFileSync(join(out, `${process.pid}-${threadId}.json`), JSON.stringify(kept.map(({ calls, again, unread, ms, stopped, short, why, points }) => ({ calls, again, unread, ms, stopped, short, why, set: points.length > 0 })))); } catch {} });
