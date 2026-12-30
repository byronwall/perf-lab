/** The same bytes as the variables have, by type of object. An object has its own bytes, and the texts, numbers, lists and tables that it holds,
 *  up to the next object with fields. What two objects hold counts for the first. What no object holds is one row. */
import type { Heap } from './heap.ts';
import type { ByType, Inside, TypeRow } from './recording.ts';
import type { Source } from './types.ts';

/** So many types are listed. */
const MOST = 30, /** The field names of one row. */ FIELDS = 6;

export type Ask = {
  typeOf: (i: number) => string; nameOf: (i: number) => string; labelOf: (e: number) => string;
  inner: (i: number, label: string) => number; field: (i: number, label: string) => number; property: number;
  /** Whether an object is data, and no code or table of the engine. */ isData: (i: number) => boolean; /** The pointers that lead through data. */ leads: Uint8Array;
  kindOf: (i: number) => Inside['kind'];
  /** For each object: the variable that it counts for, or less than 0 when it counts for none. */ owner: Int32Array; /** What only the recorder keeps. */ recorder: number;
  /** What the variables hold. */ values: number[];
  inCode: (file: string, name: string) => boolean; pathOf: (url: string) => string;
};

export function byType(h: Heap, q: Ask, source: Source): ByType {
  const { first, to, self, size } = h, { typeOf, nameOf, labelOf, inner, field, owner, leads } = q;
  const rows: TypeRow[] = [], keys = new Map<string, number>(), seen = new Map<string, number>(), classes = new Map<string, number>();
  const row = (key: string, r: () => Omit<TypeRow, 'n' | 'bytes' | 'inside'>) => { let i = keys.get(key); if (i === undefined) keys.set(key, i = rows.push({ ...r(), n: 0, bytes: 0, inside: [] }) - 1); return i; };
  const none = { name: '', file: '', line: 0 };

  /** The row of an object with fields, or -1 for what is a part of another: a text, a list, a Map and the like. */
  const rowOf = (i: number) => {
    if (typeOf(i) !== 'object' || !q.isData(i)) return -1;
    const name = nameOf(i), ctor = field(field(i, '__proto__'), 'constructor'), shared = ctor < 0 ? -1 : inner(ctor, 'shared'), script = shared < 0 ? -1 : inner(shared, 'script');
    // An instance of a class of the program or a library. What the language makes, and each kind of buffer, is a part.
    if (name !== 'Object') {
      if (script < 0 || inner(i, 'buffer') >= 0) return -1;
      const key = `${shared} ${h.name[i]}`; let r = classes.get(key);
      if (r === undefined) {
        const url = nameOf(script), file = q.pathOf(url), said = url.startsWith('node:') || q.inCode(file, name);
        classes.set(key, r = row(`class ${key}`, () => ({ what: 'class', name: said ? name : '', file: url.startsWith('node:') ? url : file, line: (h.places.get(ctor)?.line ?? -1) + 1 })));
      }
      return r;
    }
    const labels: number[] = [];
    for (let e = first[i]; e < first[i + 1]; e++) if (h.kind[e] === q.property) labels.push(h.label[e]);
    const id = labels.join(); let r = seen.get(id);
    if (r === undefined) {
      const fields = labels.map(l => h.text(l)).filter(f => f !== '__proto__' && !/^(<symbol|get |set )/.test(f)), m = source.match(fields);
      r = m ? row(`type ${m.file}:${m.line}:${m.name}`, () => ({ what: 'type', ...m, like: false }))
        : fields.length && fields.every(source.known) ? row(`fields ${[...fields].sort()}`, () => ({ what: 'fields', ...none, fields: fields.slice(0, FIELDS), more: Math.max(0, fields.length - FIELDS) }))
          : row('other', () => ({ what: 'other', ...none }));
      // One type can be found from several sets of fields. When one of them fits more types, the row says so.
      if (m?.like) rows[r].like = true;
      seen.set(id, r);
    }
    return r;
  };

  // Each object with fields takes what it holds, level by level, so that the nearest one has it.
  const claim = new Int32Array(size).fill(-1), todo = new Uint32Array(size), is = new Uint8Array(size), held = new Set(q.values); let n = 0;
  for (let i = 0; i < size; i++) if (owner[i] >= 0) { const r = rowOf(i); if (r >= 0) { claim[i] = r; is[i] = 1; rows[r].n++; todo[n++] = i; } }
  for (let at = 0; at < n; at++) {
    const i = todo[at];
    for (let e = first[i]; e < first[i + 1]; e++) { const t = to[e]; if (leads[e] && claim[t] < 0 && owner[t] >= 0 && !held.has(t)) { claim[t] = claim[i]; todo[n++] = t; } }
  }

  const insides = () => new Map<Inside['kind'], Inside>();
  const add = (m: Map<Inside['kind'], Inside>, i: number) => { const kind = q.kindOf(i), x = m.get(kind); if (x) { x.n++; x.bytes += self[i]; } else m.set(kind, { kind, n: 1, bytes: self[i] }); };
  const listed = (m: Map<Inside['kind'], Inside>) => [...m.values()].sort((x, y) => y.bytes - x.bytes);
  const inside = rows.map(insides), loose = insides(); let looseBytes = 0;
  for (let i = 0; i < size; i++) if (owner[i] >= 0) { const r = claim[i]; if (r < 0) { looseBytes += self[i]; add(loose, i); } else { rows[r].bytes += self[i]; add(inside[r], i); } }
  rows.forEach((r, i) => { r.inside = listed(inside[i]); });
  rows.sort((x, y) => y.bytes - x.bytes);
  const few = rows.slice(MOST);

  return { typed: source.typed, rows: rows.slice(0, MOST), smaller: { n: few.length, bytes: few.reduce((s, r) => s + r.bytes, 0) }, loose: { bytes: looseBytes, inside: listed(loose) }, raw: raw(h, q) };
}

/** How many texts, numbers, lists and buffers the whole heap has, without what only the recorder keeps. */
function raw(h: Heap, q: Ask): ByType['raw'] {
  const { typeOf, nameOf, inner, owner } = q, of = (kind: ByType['raw'][number]['kind']) => ({ kind, n: 0, bytes: 0 });
  const text = of('text'), numbers = of('numbers'), lists = of('lists'), buffers = of('buffers'), stores = new Set<number>();
  const add = (x: { n: number; bytes: number }, i: number) => { x.n++; x.bytes += h.self[i]; };
  for (let i = 0; i < h.size; i++) {
    if (owner[i] === q.recorder || !h.self[i]) continue;
    const type = typeOf(i);
    if (type === 'string' || type === 'concatenated string' || type === 'sliced string') add(text, i);
    else if (type === 'number' || type === 'bigint') add(numbers, i);
    else if (type === 'native') { if (/ArrayBufferData/.test(nameOf(i))) add(buffers, i); }
    else if (type === 'object' && /^(Array|Map|Set|WeakMap|WeakSet)$/.test(nameOf(i)) && q.isData(i)) {
      add(lists, i);
      // The entries lie beside it.
      for (const s of [inner(i, 'elements'), inner(i, 'table')]) if (s >= 0 && !stores.has(s)) { stores.add(s); lists.bytes += h.self[s]; }
    }
  }
  return [text, numbers, lists, buffers];
}
