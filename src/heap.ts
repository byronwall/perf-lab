/** Reads a V8 heap snapshot into flat arrays. A snapshot lists every object of a program, and what each one points to. It also holds
 *  the text of the program, so a text is decoded only when it is asked for: the names of variables, fields and files. */
import { fstatSync, readSync } from 'node:fs';

export type Heap = {
  /** How many objects there are. Object 0 is the root. */ size: number;
  /** For each object: its type, a number in `types`. */ type: Uint8Array; types: string[];
  /** For each object: its name, the number of a text. Equal numbers are equal texts, up to the first 1,024 letters. */ name: Uint32Array;
  /** For each object: its bytes, without what it points to. */ self: Float64Array;
  id: Uint32Array;
  /** The pointers of object i are first[i] to first[i + 1]. */ first: Uint32Array;
  /** For each pointer: its kind, a number in `kinds`. */ kind: Uint8Array; kinds: string[];
  /** For each pointer: its name, the number of a text, or, for an element, its place. */ label: Uint32Array;
  /** For each pointer: the object that it points to. */ to: Uint32Array;
  /** For functions: where each begins in its file. Both count from 0. */ places: Map<number, { line: number; column: number }>;
  /** How many texts there are, and one of them. */ texts: number; text: (n: number) => string;
};

/** Reads all of an open file, from its start. */
function bytesOf(fd: number): Buffer {
  const out = Buffer.allocUnsafeSlow(fstatSync(fd).size); let at = 0;
  while (at < out.length) { const n = readSync(fd, out, at, Math.min(out.length - at, 1 << 30), at); if (!n) throw new Error('the file is cut off'); at += n; }
  return out;
}

/** Moves through the lists of the file, one after another. JSON.parse cannot read a text of this size. */
function reader(file: Buffer) {
  let at = 0; const COMMA = 44, QUOTE = 34, ESCAPE = 92, END = 93, digit = (c: number) => c >= 48 && c <= 57;
  return {
    /** Moves to the start of the list or the object with this name. */
    enter(key: string) { const i = file.indexOf(`"${key}":`, at); if (i < 0) throw new Error(`the snapshot has no ${key}`); return at = i + key.length + 4; },
    /** The next whole number of a list, or -1 at its end. */
    next() {
      let c = file[at]; while (!digit(c)) { if (c === END || at >= file.length) return -1; c = file[++at]; }
      let v = 0; for (; digit(c); c = file[++at]) v = v * 10 + c - 48;
      return v;
    },
    /** Where each text of a list begins and ends, with its quotes. */
    texts() {
      const begins: number[] = [], ends: number[] = [];
      for (; at < file.length && file[at] !== END; at++) {
        if (file[at] !== QUOTE) continue;
        begins.push(at++); while (at < file.length && file[at] !== QUOTE) at += file[at] === ESCAPE ? 2 : 1;
        ends.push(at + 1); if (file[at + 1] !== COMMA && file[at + 1] !== END && file[at + 1] !== 10) throw new Error('a text of the snapshot has no end');
      }
      return { begins, ends };
    },
  };
}

export function readHeap(fd: number): Heap {
  const file = bytesOf(fd), { enter, next, texts } = reader(file);
  const from = enter('snapshot') - 1, to_ = file.lastIndexOf('}', enter('nodes'));
  const { meta, node_count: size, edge_count: pointers } = JSON.parse(file.toString('utf8', from, to_ + 1)), fields: string[] = meta.node_fields, width = fields.length;
  if (`${meta.edge_fields}` !== 'type,name_or_index,to_node' || `${meta.location_fields}` !== 'object_index,script_id,line,column') throw new Error('this version of V8 writes its snapshot in another way');

  const type = new Uint8Array(size), name = new Uint32Array(size), self = new Float64Array(size), id = new Uint32Array(size), first = new Uint32Array(size + 1);
  const [T, N, I, S, P] = ['type', 'name', 'id', 'self_size', 'edge_count'].map(f => fields.indexOf(f)), row = new Float64Array(width);
  for (let i = 0; i < size; i++) { for (let k = 0; k < width; k++) row[k] = next(); type[i] = row[T]; name[i] = row[N]; id[i] = row[I]; self[i] = row[S]; first[i + 1] = first[i] + row[P]; }

  enter('edges'); const kind = new Uint8Array(pointers), label = new Uint32Array(pointers), to = new Uint32Array(pointers);
  for (let e = 0; e < pointers; e++) { kind[e] = next(); label[e] = next(); to[e] = next() / width; }

  enter('locations'); const places: Heap['places'] = new Map();
  for (let i = next(); i >= 0; i = next()) { next(); places.set(i / width, { line: next(), column: next() }); }

  enter('strings'); const { begins, ends } = texts(), known = new Map<number, string>();
  const text = (n: number) => { let t = known.get(n); if (t === undefined) known.set(n, t = JSON.parse(file.toString('utf8', begins[n], ends[n])) as string); return t; };
  return { size, type, types: meta.node_types[0], name, self, id, first, kind, kinds: meta.edge_types[0], label, to, places, texts: begins.length, text };
}
