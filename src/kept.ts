/** Says which variable keeps each byte of a heap snapshot. A variable has all that its value reaches through fields, lists and tables,
 *  but not through functions: what a function sees are variables of their own. When several variables reach the same data, it counts for
 *  the one that reaches the most. What no variable reaches goes to a rest with a name. */
import { fileURLToPath } from 'node:url';
import { byType } from './by-type.ts';
import type { Heap } from './heap.ts';
import type { ByType, Kept, Variable } from './recording.ts';
import type { Source } from './types.ts';

/** A function from which a variable can be seen, and how many variables of the same name hide it there. `inside`: the function that has it. */
export type View = { /** The name of the function, if it has one. */ name: string; line: number; column: number; hidden: number; inside: boolean; /** The code that ran: its first letters, and the bytes of all of it. */ code: { start: string; bytes: number } };
/** The variables of one declaration. */
export type Group = {
  name: string; file: string;
  /** What each of them holds. */ values: number[];
  /** The pointers from the variables to their values. */ cut: number[];
  /** Their scopes. None: a variable of the top level that the file exports, or one of the global object. */ scopes: number[];
};
export type Found = Omit<Kept, 'pid' | 'end' | 'variables' | 'types'> & { /** The same bytes by type. */ byType: (source: Source) => ByType; variables: (Omit<Variable, 'name' | 'file' | 'line' | 'adds' | 'also'> & { of: Group; also: { of: Group; bytes: number }[] })[]; viewOf: (g: Group) => View | undefined };

/** What a walk through data does with an object. */
const STOP = 0, DATA = 1, /** Only the fields that the program gave it, such as the static ones of a class. */ FUNCTION = 2;
/** So many variables are listed. Each has a bit of a number, and two bits are for the whole program, with and without the recorder. */
const MOST = 30, PROGRAM = 1 << 30, WHOLE = 1 << 31;
/** The snapshot cuts a text here. */
const LONG = 1024;
/** Code with no file is the program's: a tool such as Vite loads a module as a text. */
const isNode = (file: string) => file.startsWith('node:');
const pathOf = (file: string) => { try { return file.startsWith('file:') ? fileURLToPath(file) : file; } catch { return file; } };
/** Whether a name is in the code of a file. A key that is not is data of the program, and that never leaves the snapshot. */
export type InCode = (file: string, name: string) => boolean;

/** Short ways to ask the snapshot. */
function ask(h: Heap) {
  const kind = Object.fromEntries(h.kinds.map((k, i) => [k, i])) as Record<string, number>;
  const typeOf = (i: number) => h.types[h.type[i]], nameOf = (i: number) => h.text(h.name[i]), labelOf = (e: number) => h.text(h.label[e]);
  /** The pointer of an object with this kind and name, or -1. */
  const pointer = (i: number, k: number, label: string) => { if (i >= 0) for (let e = h.first[i]; e < h.first[i + 1]; e++) if (h.kind[e] === k && labelOf(e) === label) return e; return -1; };
  const target = (e: number) => e < 0 ? -1 : h.to[e];
  return { kind, typeOf, nameOf, labelOf, pointer, inner: (i: number, label: string) => target(pointer(i, kind.internal, label)), field: (i: number, label: string) => target(pointer(i, kind.property, label)) };
}
type Ask = ReturnType<typeof ask>;

/* ---------- what keeps what ---------- */
/** An entry of a WeakMap is there as long as its key and its table are both there. */
type Entry = { key: number; table: number; value: number };
type Flow = { role: Uint8Array; /** The pointers that keep an object. */ strong: Uint8Array; /** The pointers that lead a walk through data. */ leads: Uint8Array; entries: Map<number, Entry[]> };

function rolesOf(h: Heap, { kind, typeOf, nameOf, labelOf, field }: Ask, inCode: InCode): Uint8Array {
  const known = new Map<string, number>(), role = new Uint8Array(h.size);
  const roleOf = (type: string, name: string) => type === 'closure' ? FUNCTION : type === 'code' || type === 'object shape' || type === 'synthetic' ? STOP
    : type === 'hidden' ? +(name === 'system / PropertyArray') : type === 'native' ? +/BufferData|ExternalString/.test(name) : type === 'object' ? +!/^(system \/ Context|Module|BuiltinModule|global)$/.test(name) : DATA;
  const named = new Set(['hidden', 'native', 'object'].map(t => h.types.indexOf(t)));
  for (let i = 0; i < h.size; i++) { const byName = named.has(h.type[i]), key = byName ? `${h.type[i]} ${h.name[i]}` : `${h.type[i]}`; let r = known.get(key); if (r === undefined) known.set(key, r = roleOf(typeOf(i), byName ? nameOf(i) : '')); role[i] = r; }
  // A variable with another module in it does not have the data of that module. A module whose fields have names that are not in its code is
  // data itself, such as a JSON file.
  const isData = (module: number, exports: number) => {
    const file = field(module, 'filename'); if (file < 0) return false;
    for (let e = h.first[exports]; e < h.first[exports + 1]; e++) if (h.kind[e] === kind.property && role[h.to[e]] === DATA && h.self[h.to[e]] > 0 && labelOf(e) !== '__proto__' && !inCode(nameOf(file), labelOf(e))) return true;
    return false;
  };
  for (let i = 0; i < h.size; i++) if (typeOf(i) === 'object' && /^(Module|BuiltinModule)$/.test(nameOf(i))) { const x = field(i, 'exports'); if (x >= 0 && nameOf(x) === 'Object' && !isData(i, x)) role[x] = STOP; }
  return role;
}

function flowOf(h: Heap, q: Ask, inCode: InCode): Flow {
  const { first, to } = h, { weak, property, internal } = q.kind, role = rolesOf(h, q, inCode), strong = new Uint8Array(to.length), leads = new Uint8Array(to.length);
  // Both the key and the table of a WeakMap have a pointer to the value. In the table, it comes after the weak ones to the key and to the value.
  const PLAIN = 0, SHAPE = 1, ENTRY = 2, MAP = 3, table = h.types.indexOf('array'), entries: Flow['entries'] = new Map(), ways = new Int8Array(h.texts).fill(-1);
  const wayOf = (label: number) => { if (ways[label] < 0) { const t = h.text(label); ways[label] = /^(__proto__|prototype)$/.test(t) ? SHAPE : t === 'map' ? MAP : /^\d+ \/ part of key \(/.test(t) ? ENTRY : PLAIN; } return ways[label]; };
  const entry = (table: number, e: number) => {
    if (h.kind[e - 1] !== weak || h.kind[e - 2] !== weak || to[e - 1] !== to[e]) { strong[e] = 1; return; } // a deleted entry
    const x = { key: to[e - 2], table, value: to[e] }; for (const i of [x.key, table]) (entries.get(i) ?? entries.set(i, []).get(i)!).push(x);
  };
  for (let i = 0; i < h.size; i++) for (let e = first[i]; e < first[i + 1]; e++) {
    const k = h.kind[e]; if (k === weak) continue;
    const way = k === property || k === internal ? wayOf(h.label[e]) : PLAIN;
    if (way === ENTRY) { if (h.type[i] === table) { leads[e] = 1; entry(i, e); } continue; }
    // The engine has a pointer `map` in each object. A field of the program can have that name too.
    strong[e] = 1; leads[e] = +((way === PLAIN || way === MAP && k === property) && role[to[e]] !== STOP && (role[i] === DATA || role[i] === FUNCTION && k === property));
  }
  return { role, strong, leads, entries };
}

/** Goes through all data that some values reach, once each. */
function walker(h: Heap, { role, leads }: Flow) {
  const { first, to } = h, seen = new Uint32Array(h.size), todo = new Uint32Array(h.size); let turn = 0;
  /** `each` also gets the place of the value in the list from which it came first. */
  return (values: number[], each: (i: number, from: number) => void) => {
    turn++;
    values.forEach((v, from) => {
      if (seen[v] === turn || role[v] === STOP) return;
      let n = 0; todo[n++] = v; seen[v] = turn;
      while (n) { const i = todo[--n]; each(i, from); for (let e = first[i]; e < first[i + 1]; e++) if (leads[e] && seen[to[e]] !== turn) { seen[to[e]] = turn; todo[n++] = to[e]; } }
    });
  };
}

/* ---------- the variables ---------- */
type Scopes = { /** From the outermost to the innermost. */ contexts: number[]; fileOf: Map<number, string>; /** A scope and those around it. */ chain: (c: number) => number[]; /** Equal for all scopes that one piece of code made. */ madeBy: (c: number) => number; functions: { i: number; context: number; shared: number }[]; /** The names of all variables of a scope, and the pointers to the values that are known. */ namesOf: (c: number) => Set<string>; slotsOf: (c: number) => { name: string; e: number }[]; /** The recorder's own code and scopes. */ ours: Uint8Array };

function scopesOf(h: Heap, q: Ask, recorder: string): Scopes {
  const { typeOf, nameOf, inner } = q, contexts: number[] = [], functions: Scopes['functions'] = [], ours = new Uint8Array(h.size), fileOfScope = new Map<number, string>(), fileOf = new Map<number, string>();
  for (let i = 0; i < h.size; i++) {
    const type = typeOf(i);
    if (type === 'object' && nameOf(i) === 'system / Context') contexts.push(i);
    else if (type === 'closure') functions.push({ i, context: inner(i, 'context'), shared: inner(i, 'shared') });
    else if (type === 'code') { const s = inner(i, 'script'); if (s < 0) continue; const file = nameOf(s), scope = inner(i, 'name_or_scope_info'); if (scope >= 0) fileOfScope.set(scope, file); if (file.startsWith(recorder)) ours[i] = ours[s] = 1; }
  }
  const around = new Map(contexts.map(c => [c, inner(c, 'previous')])), made = new Map(contexts.map(c => [c, inner(c, 'scope_info')])), chains = new Map<number, number[]>();
  const chain = (c: number): number[] => { let l = chains.get(c); if (!l) { const p = around.get(c)!; chains.set(c, l = around.has(p) ? [c, ...chain(p)] : [c]); } return l; };
  // The code of a scope tells its file, or a function that sees it does. Scopes inside each other are in one file.
  for (const f of functions) if (made.has(f.context)) { const s = inner(f.shared, 'script'); if (s >= 0) { fileOf.set(f.context, nameOf(s)); if (nameOf(s).startsWith(recorder)) ours[f.i] = 1; } }
  for (const c of contexts) { const f = fileOfScope.get(made.get(c)!); if (f !== undefined) fileOf.set(c, f); }
  for (const up of [true, false]) for (const c of contexts) { const file = chain(c).map(x => fileOf.get(x)).find(f => f !== undefined); if (file !== undefined) for (const x of up ? chain(c) : [c]) if (!fileOf.has(x)) fileOf.set(x, file); }
  for (const c of contexts) if (fileOf.get(c)?.startsWith(recorder)) ours[c] = 1;
  // The snapshot names the variables of a function, but only counts those of a block, and leaves out small whole numbers. So a block's are known only when none is left out.
  const listed = (c: number) => { const info = made.get(c)!, out: string[] = [], room = (h.self[c] - 32) / 8; if (info >= 0) for (let e = h.first[info]; e < h.first[info + 1] && out.length < room; e++) if (h.kind[e] === q.kind.hidden) { if (h.label[e] !== out.length || KIND[typeOf(h.to[e])] !== 'text') break; out.push(nameOf(h.to[e])); } return out; };
  const pointers = (c: number, kind: number) => { const out: number[] = []; for (let e = h.first[c]; e < h.first[c + 1]; e++) if (h.kind[e] === kind) out.push(e); return out; };
  const slotsOf = (c: number) => {
    const named = pointers(c, q.kind.context).map(e => ({ name: q.labelOf(e), e })); if (named.length) return named;
    const names = listed(c), values = pointers(c, q.kind.hidden); return values.length && h.label[values.at(-1)!] === names.length - 1 && names.length === (h.self[c] - 32) / 8 ? values.map(e => ({ name: names[h.label[e]], e })) : [];
  };
  const namesOf = (c: number) => new Set([...listed(c), ...pointers(c, q.kind.context).map(q.labelOf)]);
  return { namesOf, slotsOf, contexts: contexts.sort((x, y) => chain(x).length - chain(y).length), fileOf, chain, madeBy: c => made.get(c)!, functions, ours };
}

/** All variables, those of the top level first. When two reach the same, the first one has it. */
function variablesOf(h: Heap, q: Ask, { role, leads, strong }: Flow, s: Scopes, inCode: InCode): Group[] {
  const { first, to } = h, { kind, typeOf, nameOf, labelOf, inner, field } = q, groups = new Map<string, Group>();
  const pointers = (i: number) => Array.from({ length: i < 0 ? 0 : first[i + 1] - first[i] }, (_, k) => first[i] + k);
  /** A function is code, and not data, unless the program gave it fields, such as a class with a static cache. */
  const holds = (i: number) => role[i] === DATA && h.self[i] > 0 || role[i] === FUNCTION && pointers(i).some(e => leads[e] && role[to[e]] === DATA && h.self[to[e]] > 0);
  const put = (key: string, name: string, file: string, cut: number[], scope?: number) => {
    let g = groups.get(key); if (!g) groups.set(key, g = { name, file: pathOf(file), values: [], cut: [], scopes: [] });
    g.values.push(to[cut[0]]); for (const e of cut) g.cut.push(e); if (scope !== undefined) g.scopes.push(scope);
  };
  /** The pointers from an object to a value: the field itself, and the table or the cell beside the object where the field can lie. */
  const cutOf = (i: number, field: number) => {
    const beside = pointers(i).map(e => to[e]).filter(x => /PropertyArray|^\(object properties\)$/.test(nameOf(x))), cells = beside.flatMap(x => pointers(x).map(e => to[e]).filter(c => nameOf(c) === 'system / PropertyCell'));
    return [field, ...[...beside, ...cells].flatMap(pointers).filter(e => strong[e] && to[e] === to[field])];
  };
  /** What an ES module exports lies in cells. Its table has the name before each cell. A cell of another module, which it only exports again, is in
   *  the table too, but not in the list of its own cells. */
  const exported = (module: number) => {
    const list = pointers(module), table = list.find(e => h.kind[e] === kind.hidden && h.label[e] === 0), fn = list.map(e => typeOf(to[e]) === 'closure' ? to[e] : inner(to[e], 'function')).find(i => i >= 0) ?? -1, script = inner(inner(fn, 'shared'), 'script');
    if (table === undefined || script < 0 || isNode(nameOf(script))) return;
    const cells = list.find(e => h.kind[e] === kind.hidden && h.label[e] === 5), own = new Set(cells === undefined ? [] : pointers(to[cells]).map(e => to[e]));
    const at = new Map(pointers(to[table]).filter(e => h.kind[e] === kind.internal).map(e => [labelOf(e), to[e]]));
    for (const [k, cell] of at) { if (!own.delete(cell)) continue; const name = at.get(`${+k - 1}`), e = nameOf(cell) === 'system / Cell' ? q.pointer(cell, kind.internal, 'value') : -1; if (name !== undefined && e >= 0 && holds(to[e])) put(`cell ${cell}`, nameOf(name), nameOf(script), [e]); }
  };
  /** What a CommonJS module exports: each field, or the one thing that takes the place of the object. */
  const required = (module: number) => {
    const file = field(module, 'filename'), e = q.pointer(module, kind.property, 'exports'); if (file < 0 || e < 0) return;
    if (role[to[e]] !== STOP) { if (holds(to[e])) put(`exports ${module}`, 'module.exports', nameOf(file), cutOf(module, e)); return; }
    for (const f of pointers(to[e])) if (h.kind[f] === kind.property && labelOf(f) !== '__proto__' && holds(to[f])) put(`exports ${module} ${h.label[f]}`, inCode(nameOf(file), labelOf(f)) ? labelOf(f) : 'module.exports', nameOf(file), cutOf(to[e], f));
  };
  /** What the program put on the global object. The rest of it is functions, and a few objects of Node. */
  const NODE = /^(__proto__|globalThis|global|process|console|navigator|crypto|performance|localStorage|sessionStorage|WebAssembly|Atomics|Intl|JSON|Math|Reflect|<symbol .*)$/;
  const global = (i: number) => { for (const e of pointers(i)) if (h.kind[e] === kind.property && !NODE.test(labelOf(e)) && holds(to[e])) put(`global ${h.label[e]}`, /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(labelOf(e)) ? `globalThis.${labelOf(e)}` : 'globalThis[…]', '', cutOf(i, e)); };

  for (let i = 0; i < h.size; i++) {
    const type = typeOf(i); if (type !== 'hidden' && type !== 'object') continue;
    const name = nameOf(i); if (name === 'system / SourceTextModule') exported(i); else if (type === 'object' && name === 'Module') required(i); else if (type === 'object' && name === 'global') global(i);
  }
  for (const c of s.contexts) if (!s.ours[c]) for (const { name, e } of s.slotsOf(c)) if (holds(to[e]) && !/^(this|require|module|exports|arguments|[.#].*)$/.test(name)) put(`${s.madeBy(c)} ${name}`, name, s.fileOf.get(c) ?? 'node:', [e], c);
  // A class is in two variables: the one around it, and one of its own that its methods see. They are one.
  const classes = new Map<string, Group>();
  for (const [key, g] of groups) {
    if (role[g.values[0]] !== FUNCTION) continue;
    const k = `${g.values} ${g.name} ${g.file}`, had = classes.get(k); if (!had) { classes.set(k, g); continue; }
    had.cut.push(...g.cut); groups.delete(key);
  }
  return [...groups.values()];
}

/** From where to look for the declaration of a variable: a function that sees it, else the function that has it. */
function viewer(h: Heap, q: Ask, s: Scopes) {
  const seenBy = new Map<number, number[]>(), within = new Map<number, number[]>(), add = (m: Map<number, number[]>, k: number, v: number) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  // The top level of a module is a function too. It begins at 0, and sees nothing that is around it.
  const starts = (i: number) => { const p = h.places.get(i); return p && p.line + p.column > 0; };
  for (const f of s.functions) if (starts(f.i)) add(seenBy, f.context, f.i);
  for (const c of s.contexts) { const p = s.chain(c)[1]; if (p !== undefined) add(within, p, c); }
  const view = (i: number, hidden: number, inside: boolean): View => {
    const f = q.typeOf(i) === 'closure' ? i : q.inner(i, 'function'); let source = q.inner(q.inner(q.inner(f, 'shared'), 'script'), 'source');
    while (source >= 0 && q.typeOf(source) === 'concatenated string') source = q.inner(source, 'first'); // the code, then what Node adds to it
    return { name: f < 0 ? '' : q.nameOf(f), ...h.places.get(i)!, hidden, inside, code: source < 0 ? { start: '', bytes: 0 } : { start: q.nameOf(source), bytes: h.self[source] } };
  };
  return (g: Group): View | undefined => {
    for (const c of g.scopes.slice(0, 20)) for (let level = [{ c, hidden: 0 }], deep = 0; level.length && deep < 5; deep++) {
      for (const x of level) { const f = seenBy.get(x.c)?.[0]; if (f !== undefined) return view(f, x.hidden, false); }
      level = level.flatMap(x => (within.get(x.c) ?? []).map(c => ({ c, hidden: x.hidden + +s.namesOf(c).has(g.name) })));
    }
    const made = new Set(g.scopes.map(s.madeBy)), has = s.functions.find(f => made.has(q.inner(f.shared, 'name_or_scope_info')) && h.places.has(f.i));
    if (has) return view(has.i, 0, true);
    // Only a function that waits keeps the scope.
    const scopes = new Set(g.scopes); for (const i of h.places.keys()) if (scopes.has(q.inner(i, 'context'))) return view(i, 0, true);
  };
}

/* ---------- what goes ---------- */
/** For each object, one bit for each question "is it still kept?": when all is as it was, when there is no recorder, and when, besides that,
 *  one variable lets go. All are answered in one walk from the root: an object is looked at again only when it gets a new bit. */
function stillKept(h: Heap, { strong, entries }: Flow, ours: Uint8Array, let_: Group[]): Int32Array {
  const { first, to } = h, bits = new Int32Array(h.size), waits = new Uint8Array(h.size), todo: number[] = [], cut = new Map<number, number>();
  let_.forEach((g, k) => { for (const e of g.cut) cut.set(e, (cut.get(e) ?? 0) | 1 << k); });
  const give = (i: number, b: number) => { if (ours[i]) b &= WHOLE; if ((b & ~bits[i]) === 0) return; bits[i] |= b; if (!waits[i]) { waits[i] = 1; todo.push(i); } };
  give(0, -1);
  while (todo.length) {
    const i = todo.pop()!, b = bits[i]; waits[i] = 0;
    for (let e = first[i]; e < first[i + 1]; e++) if (strong[e]) give(to[e], cut.size ? b & ~(cut.get(e) ?? 0) : b);
    for (const x of entries.get(i) ?? []) give(x.value, bits[x.key] & bits[x.table]);
  }
  return bits;
}

/* ---------- one variable ---------- */
const KIND: Record<string, Variable['inside'][number]['kind']> = { string: 'text', 'concatenated string': 'text', 'sliced string': 'text', number: 'numbers', bigint: 'numbers', native: 'buffers', array: 'lists', hidden: 'lists' };

/** How many entries a Map, a Set or a list has. A snapshot has no pointer for a small whole number, so those are counted by their gaps. */
export function entriesOf(h: Heap, i: number): Pick<Variable['largest'], 'entries' | 'sure'> {
  const { nameOf, labelOf, inner, kind } = ask(h), name = nameOf(i), room = (table: number) => (h.self[table] - 16) / 8;
  /** `used`: the places with something to see in them. */
  const count = (used: Set<number>, gone: number, most: number) => { let end = 0; for (const n of used) end = Math.max(end, n + 1); return end ? { entries: end - gone, sure: used.size === end ? 'exact' as const : 'least' as const } : most > 0 ? { entries: most, sure: 'most' as const } : { entries: 0, sure: 'exact' as const }; };
  if (name === 'Map' || name === 'Set') {
    const table = inner(i, 'table'); if (table < 0) return {};
    // The table: three numbers, one place for each bucket, then the entries, two for each bucket: a key, a value in a Map, and a link.
    const step = name === 'Map' ? 3 : 2, buckets = Math.floor((room(table) - 3) / (1 + 2 * step)), used = new Set<number>(), gone = new Set<number>();
    for (let e = h.first[table]; e < h.first[table + 1]; e++) { const at = h.kind[e] === kind.internal ? Number(labelOf(e)) - 3 - buckets : NaN; if (!(at >= 0)) continue; const n = Math.floor(at / step); used.add(n); if (nameOf(h.to[e]) === 'system / Hole') gone.add(n); }
    return count(used, gone.size, buckets * 2);
  }
  if (name === 'Array') { const used = new Set<number>(), list = inner(i, 'elements'); for (let e = h.first[i]; e < h.first[i + 1]; e++) if (h.kind[e] === kind.element) used.add(h.label[e]); return count(used, 0, list < 0 ? 0 : room(list)); }
  return {};
}

/** Adds up what counts for one variable. */
function sums(h: Heap, { typeOf }: Ask) {
  const inside = new Map<string, { n: number; bytes: number }>(), texts = new Map<string, { n: number; name: number }>();
  return {
    add(i: number) {
      const k = KIND[typeOf(i)] ?? 'objects', x = inside.get(k); if (x) { x.n++; x.bytes += h.self[i]; } else inside.set(k, { n: 1, bytes: h.self[i] });
      if (typeOf(i) !== 'string' || !h.self[i]) return;
      const key = `${h.name[i]} ${h.self[i]}`, t = texts.get(key); if (t) t.n++; else texts.set(key, { n: 1, name: h.name[i] });
    },
    end() {
      let copies = 0, alike = 0; for (const [key, t] of texts) if (t.n > 1) { const b = (t.n - 1) * +key.split(' ')[1]; if (h.text(t.name).length < LONG) copies += b; else alike += b; }
      return { inside: [...inside].map(([kind, x]) => ({ kind: kind as Variable['inside'][number]['kind'], ...x })).sort((x, y) => y.bytes - x.bytes), copies, alike };
    },
  };
}

/* ---------- all of it ---------- */
/** The files of the code that ran, without those of Node and of the recorder. */
export function scriptsOf(h: Heap, recorder: string): string[] {
  const q = ask(h), out = new Set<string>();
  for (let i = 0; i < h.size; i++) if (q.typeOf(i) === 'code') { const s = q.inner(i, 'script'); if (s >= 0) { const file = q.nameOf(s); if (file && !isNode(file) && !file.startsWith(recorder)) out.add(pathOf(file)); } }
  return [...out];
}

/** `recorder`: how the names of the recorder's own files begin. */
export function kept(h: Heap, recorder: string, inCode: InCode): Found {
  const q = ask(h), flow = flowOf(h, q, inCode), scopes = scopesOf(h, q, recorder), walk = walker(h, flow), all = variablesOf(h, q, flow, scopes, inCode), { self, size } = h;
  const user = all.filter(g => !isNode(g.file) || g.name.startsWith('globalThis.')), node = all.filter(g => !user.includes(g));
  const reach = new Map(user.map(g => { let b = 0; walk(g.values, i => { b += self[i]; }); return [g, b]; })), order = [...user].sort((x, y) => reach.get(y)! - reach.get(x)!);

  // Each byte goes to the first that asks for it: what only the recorder keeps, then the variables, the one that reaches the most first.
  const FREE = -1, RECORDER = -2, NODE = -3, CODE = -4, owner = new Int32Array(size).fill(FREE), plain = stillKept(h, flow, scopes.ours, []);
  for (let i = 0; i < size; i++) if (plain[i] === WHOLE) owner[i] = RECORDER;
  const bytes = order.map(g => g.values.map(() => 0)), total = (k: number) => bytes[k].reduce((s, b) => s + b, 0);
  order.forEach((g, k) => walk(g.values, (i, from) => { if (owner[i] === FREE) { owner[i] = k; bytes[k][from] += self[i]; } }));
  restOf(h, q, flow, walk, node, owner, { FREE, NODE, CODE });

  let sum = 0, outside = 0; const rest = { unnamed: 0, code: 0, node: 0, recorder: 0 }, external = externals(h, q);
  for (let i = 0; i < size; i++) { sum += self[i]; if (owner[i] !== RECORDER && external(i)) outside += self[i]; if (owner[i] === FREE) rest.unnamed += self[i]; else if (owner[i] === NODE) rest.node += self[i]; else if (owner[i] === CODE) rest.code += self[i]; else if (owner[i] === RECORDER) rest.recorder += self[i]; }
  const least = (sum - rest.recorder) / 1000, listed = order.map((g, k) => ({ g, k, bytes: total(k) })).filter(x => x.bytes > 0).sort((x, y) => y.bytes - x.bytes), top = listed.filter(x => x.bytes >= least).slice(0, MOST), few = listed.slice(top.length);

  const bits = stillKept(h, flow, scopes.ours, top.map(x => x.g)), frees = top.map(() => 0);
  for (let i = 0; i < size; i++) if (bits[i] & PROGRAM && ~bits[i] & (1 << top.length) - 1) for (let k = 0; k < top.length; k++) if (!(bits[i] >> k & 1)) frees[k] += self[i];
  const place = new Map(top.map((x, n) => [x.k, n])), add = top.map(() => sums(h, q)), also = top.map(() => new Map<number, number>());
  for (let i = 0; i < size; i++) { const n = owner[i] >= 0 ? place.get(owner[i]) : undefined; if (n !== undefined) add[n].add(i); }
  order.forEach((g, k) => walk(g.values, i => { const n = owner[i] >= 0 && owner[i] !== k ? place.get(owner[i]) : undefined; if (n !== undefined) also[n].set(k, (also[n].get(k) ?? 0) + self[i]); }));

  const grouped = (source: Source) => byType(h, { ...q, property: q.kind.property, isData: i => flow.role[i] === DATA, leads: flow.leads, kindOf: i => KIND[q.typeOf(i)] ?? 'objects', owner, recorder: RECORDER, values: user.flatMap(g => g.values), inCode, pathOf }, source);

  return {
    total: sum, outside, rest, byType: grouped, smaller: { n: few.length, bytes: few.reduce((s, x) => s + x.bytes, 0) }, viewOf: viewer(h, q, scopes),
    variables: top.map((x, n) => {
      const big = bytes[x.k].reduce((m, b, i, all) => b > all[m] ? i : m, 0), value = x.g.values[big];
      return { of: x.g, times: x.g.values.length, bytes: x.bytes, frees: frees[n], largest: { what: whatIs(q, value), bytes: bytes[x.k][big], ...entriesOf(h, value) }, ...add[n].end(),
        also: [...also[n]].filter(([, b]) => b >= x.bytes * 0.02).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, b]) => ({ of: order[k], bytes: b })) };
    }),
  };
}

/** What kind of thing a variable holds. The name of a text is the text itself, and that never leaves the snapshot. */
const whatIs = ({ typeOf, nameOf }: Ask, i: number) => { const t = typeOf(i); return t === 'object' ? nameOf(i) || 'Object' : t === 'closure' ? 'function' : KIND[t] === 'text' ? 'text' : t === 'number' ? 'number' : t; };

/** Bytes that are not on the heap: the data of buffers, and texts that lie outside, such as the source of Node itself. */
function externals(h: Heap, { typeOf, nameOf }: Ask) {
  const texts = new Set<number>(); for (let i = 0; i < h.size; i++) if (typeOf(i) === 'synthetic' && nameOf(i) === '(External strings)') for (let e = h.first[i]; e < h.first[i + 1]; e++) if (KIND[typeOf(h.to[e])] === 'text') texts.add(h.to[e]);
  return (i: number) => typeOf(i) === 'native' || texts.has(i);
}

/** What no variable of the program has: what the variables of Node reach, then code with its texts and tables. The rest has no name. */
function restOf(h: Heap, { typeOf, nameOf, inner }: Ask, { role }: Flow, walk: ReturnType<typeof walker>, node: Group[], owner: Int32Array, { FREE, NODE, CODE }: Record<'FREE' | 'NODE' | 'CODE', number>) {
  const take = (to: number) => (i: number) => { if (owner[i] === FREE) owner[i] = to; }, compiled: number[] = [];
  for (let i = 0; i < h.size; i++) {
    const type = typeOf(i); if (type === 'native' && role[i] === STOP) take(NODE)(i); if (type !== 'code' && type !== 'object shape') continue;
    const source = inner(i, 'source'); if (source >= 0) take(isNode(nameOf(i)) ? NODE : CODE)(source);
    for (let e = h.first[i]; e < h.first[i + 1]; e++) if (role[h.to[e]] === DATA && !/^(__proto__|prototype)$/.test(h.kinds[h.kind[e]] === 'element' ? '' : h.text(h.label[e]))) compiled.push(h.to[e]);
  }
  for (const g of node) walk(g.values, take(NODE));
  walk(compiled, take(CODE));
  for (let i = 0; i < h.size; i++) if (role[i] !== DATA) take(CODE)(i);
}
