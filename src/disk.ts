/** The disk that the command took over time, who wrote it, and where it was. The recorders tell of each change of a file, and this goes through them in order. The page and
 *  the terminal both use it. Bytes are what the disk gets back when the file goes, so a clone that shares all its blocks is 0. */
import type { Disk, DiskOp, Id, Recording, Us } from './recording.ts';
import { frameText, site } from './engine/graph.ts';
import { size } from './memory.ts';

type Op = DiskOp & { pid?: number };
/** A file that the command made or changed. */
type File = { path: string; /** What it holds now, and what it held before the command. */ bytes: number; base: number; /** What the command took with it. */ mine: number; /** How much of that is a copy of another file. */ copied: number; /** The change that made it, or the first that is known. */ by: Op; most: boolean };
const under = (p: string, top: string) => p === top || p.startsWith(`${top}/`);

/** Goes through the changes in order, up to a time. `seen` gets each of them with what it did to the total, and the file that it is about. */
export function replay(ops: Op[], seen?: (o: Op, d: { change: number; wrote: number; made: boolean; freed: number }, f: File) => void, until = Infinity) {
  const alive = new Map<number, File>(), at = new Map<string, number>(), told = new Set<string>(), key = new Map<Op, string>();
  let total = 0;
  // Linux gives the number of a deleted file to a new one, also in the same folder with the same name. So a number stands for one file only until that is deleted.
  const known = new Map<number, string>(), used = new Map<number, { n: number; t: Us }>(), ends = (ino: number, t: Us) => { known.delete(ino); used.set(ino, { n: (used.get(ino)?.n ?? 0) + 1, t }); };
  // A file that is new, and that nobody saw before it was deleted: a program without a recorder wrote it. It is there from its last change on.
  const all: Op[] = [...ops].sort((a, b) => a.t - b.t).flatMap((o): Op[] => {
    if (o.op === 'gone') for (const [ino, p] of [...known]) if (under(p, o.path)) ends(ino, o.t);
    if (o.ino === undefined) return [o]; const last = used.get(o.ino);
    if (o.op === 'put' || o.op === 'found') { const k = `${last?.n ?? 0}:${o.ino}:${o.path}`; known.set(o.ino, o.path); key.set(o, k); if (o.op === 'put') told.add(k); }
    if (o.op !== 'drop') return [o]; const unseen = !o.old && !known.has(o.ino); ends(o.ino, o.t);
    return unseen ? [{ ...o, op: 'found', t: Math.max(last?.t ?? 0, Math.min(o.made ?? o.t, o.t)), stack: -1, node: -1, by: '' }, o] : [o];
  }).sort((a, b) => a.t - b.t);
  const end = (ino: number, o: Op, bytes: number) => { const f = alive.get(ino)!; alive.delete(ino); if (at.get(f.path) === ino) at.delete(f.path); const change = -Math.min(bytes, total); total += change; seen?.(o, { change, wrote: 0, made: false, freed: bytes }, f); };
  for (const o of all) {
    if (o.t > until) break;
    if (o.op === 'move') {
      const from = o.from!, rename = (ino: number, f: File) => { at.delete(f.path); f.path = o.path + f.path.slice(from.length); at.set(f.path, ino); }, one = at.get(from);
      if (one !== undefined) rename(one, alive.get(one)!); else for (const [ino, f] of alive) if (under(f.path, from)) rename(ino, f);
    } else if (o.op === 'gone') { for (const [ino, f] of [...alive]) if (under(f.path, o.path)) end(ino, o, f.mine); }
    else if (o.op === 'drop') {
      const f = alive.get(o.ino!), bytes = o.bytes ?? 0;
      if (f) end(o.ino!, o, f.base || o.most ? f.mine : bytes); // the rest of what it held was there before
    } else {
      if (o.op === 'found' && (told.has(key.get(o) ?? '') || alive.get(o.ino!)?.by.op === 'put')) continue; // a program with a recorder wrote it, below one without
      let f = alive.get(o.ino!); const made = !f && !o.was && !o.old, bytes = o.bytes ?? 0;
      if (!f) { f = { path: o.path, bytes: o.was ?? 0, base: o.was ?? 0, mine: 0, copied: 0, by: o, most: false }; alive.set(o.ino!, f); }
      if (f.path !== o.path) at.delete(f.path); f.path = o.path; at.set(o.path, o.ino!);
      const mine = Math.max(0, bytes - f.base), change = mine - f.mine, wrote = o.full || made ? bytes : Math.max(0, bytes - f.bytes);
      f.copied = o.from ? mine : o.full ? 0 : Math.min(f.copied, mine); f.mine = mine; f.bytes = bytes; f.most ||= !!o.most; total += change; seen?.(o, { change, wrote, made, freed: 0 }, f);
    }
  }
  return { alive, total };
}

/** Who wrote: one line of code in the events of one name. */
export type Writer = { /** The event, and one of them. */ name: string; root: Id; /** The function of the user's code with the call, or -1. */ frame: Id;
  /** The program that wrote, when it has no recorder. '' when it is not known either. */ by?: string;
  /** Files made, and bytes written. */ files: number; wrote: number; /** Of that, bytes that were deleted again. */ deleted: number; /** Bytes that came from a copy of a file. */ copied: number; /** Bytes of files that share the blocks of others, so that they took nothing. */ shared: number; /** What it held at the peak. */ atPeak: number; t0: Us; t1: Us };
export type Folder = { path: string; bytes: number; files: number };

/** The folders that hold the most. It goes down while one folder has nearly all, and then lists what is in it. */
function folders(files: File[], most = 6): Folder[] {
  type Dir = { path: string; bytes: number; files: number; into: Map<string, Dir> }; const dir = (path: string): Dir => ({ path, bytes: 0, files: 0, into: new Map() }), top = dir('');
  for (const f of files) { let d = top; const parts = f.path.split('/').slice(1, -1); for (const p of ['', ...parts]) { if (p) { const to = d.into.get(p) ?? dir(`${d.path}/${p}`); d.into.set(p, to); d = to; } d.bytes += f.mine; d.files++; } }
  const out: Dir[] = [], open = [top];
  while (open.length && out.length + open.length <= most) {
    const d = open.sort((a, b) => b.bytes - a.bytes).shift()!, big = [...d.into.values()].filter(x => x.bytes >= 0.05 * top.bytes), inside = big.reduce((s, x) => s + x.bytes, 0);
    // A folder stands for what is in it when its folders are many and small, or when it holds the files itself.
    if (inside >= 0.9 * d.bytes && big.length && big.length + open.length + out.length <= most && (big.length === 1 || d.path.split('/').length < 3 || !out.length && !open.length)) open.push(...big); else out.push(d);
  }
  return [...out, ...open].filter(d => d.bytes > 0).sort((a, b) => b.bytes - a.bytes).map(({ path, bytes, files }) => ({ path, bytes, files }));
}

function read(rec: Recording, d: Disk) {
  const t: Us[] = [0], v: number[] = [0], copies: number[] = [0], writers = new Map<string, Writer>(), of = new Map<File, Writer>(); let now = 0, copied = 0, written = 0, files = 0, deleted = 0, old = 0, freedOld = 0, unseen = 0, peak = { t: 0, v: 0 };
  const ops = d.gone.length ? [...d.ops, ...lost(d, rec.meta.end)] : d.ops, had = new Map<File, number>();
  const writer = (o: Op): Writer => {
    const f = site(rec, o.stack), root = o.root >= 0 ? o.root : rec.roots.findIndex(r => r.kind === 'command'), fr = rec.frames[f], name = rec.roots[root]?.name ?? '', k = `${name}|${o.by ?? '-'}|${fr ? `${fr.file}:${fr.line}` : ''}`;
    let w = writers.get(k); if (!w) writers.set(k, w = { name, root, frame: f, ...(o.by === undefined ? {} : { by: o.by }), files: 0, wrote: 0, deleted: 0, copied: 0, shared: 0, atPeak: 0, t0: o.t, t1: o.t }); w.t1 = o.t; return w;
  };
  replay(ops, (o, x, f) => {
    now += x.change; copied += f.copied - (had.get(f) ?? 0); had.set(f, f.copied);
    if (o.op === 'put' || o.op === 'found') {
      const w = writer(o); of.set(f, w); w.wrote += x.wrote; written += x.wrote; if (x.made) { w.files++; files++; } if (o.from) w.copied += x.wrote; if (o.of) w.shared += o.of - (o.bytes ?? 0); if (o.by === '') unseen += x.wrote;
    } else { const w = of.get(f); if (w) w.deleted += Math.min(x.freed, f.mine); deleted += -x.change; copied -= f.copied; had.delete(f); }
    if (t.at(-1) === o.t) { v[v.length - 1] = now; copies[copies.length - 1] = copied; } else { t.push(o.t); v.push(now); copies.push(copied); }
    if (now > peak.v) peak = { t: o.t, v: now };
  });
  for (const o of d.ops) if (o.op === 'drop' && o.old) { old++; freedOld += o.bytes ?? 0; }
  const then = [...replay(ops, undefined, peak.t).alive.values()].filter(f => f.mine > 0); for (const f of then) { const k = writer(f.by); k.atPeak += f.mine; }
  const last = [...replay(ops).alive.values()].filter(f => f.mine > 0), most = then.some(f => f.most);
  const from = d.free[0]?.[1] ?? 0, low = Math.min(from, ...d.free.map(x => x[1]));
  return { line: { t, v }, copies, peak, left: now, written, files, deleted, /** Files that were there before, and that it deleted. */ old, freedOld,
    /** Bytes that a program wrote of which nobody saw the work, and which were found when the file was deleted. */ unseen,
    /** What of the peak is a copy of a file that was there, so that a copy-on-write copy would not have taken it. */ copiedAtPeak: then.reduce((s, f) => s + f.copied, 0),
    writers: [...writers.values()].sort((a, b) => b.atPeak - a.atPeak || b.wrote - a.wrote), folders: folders(then), leftIn: folders(last, 3),
    /** How far the free space of the volume fell. Other programs count in that. */ fell: from - low, took: d.took,
    /** measured: the file system told what each file holds alone. bound: for some it told only their size, and they can share it. */ known: most ? 'bound' as const : 'measured' as const };
}
/** What was not there any more at the end, without anybody seeing it go. It went at some time after its last change. */
function lost(d: Disk, end: Us): Disk['ops'] {
  const left = replay(d.ops).alive; return d.gone.flatMap(ino => { const f = left.get(ino); return f ? [{ op: 'drop' as const, t: end, path: f.path, ino, bytes: f.mine, stack: -1, node: -1, root: -1, pid: -1 }] : []; });
}
export type DiskUse = ReturnType<typeof read>;
const cache = new WeakMap<Recording, DiskUse>();
/** Nothing when the recorder did not look at files. */
export function disk(rec: Recording): DiskUse | undefined { if (!rec.disk) return; let d = cache.get(rec); if (!d) cache.set(rec, d = read(rec, rec.disk)); return d; }
/** The same with a shorter line, for the page and for JSON: of many changes, the highest and the last in each part of the time stay. */
export function briefly(rec: Recording, parts = 1500): DiskUse | undefined {
  const d = disk(rec); if (!d || d.line.t.length <= 2 * parts) return d; const { t, v } = d.line, end = rec.meta.end || 1, part = (i: number) => Math.floor(t[i] / end * parts), keep: number[] = [];
  for (let i = 0; i < t.length;) { let most = i, j = i; for (; j < t.length && part(j) === part(i); j++) if (v[j] > v[most]) most = j; keep.push(most); if (most !== j - 1) keep.push(j - 1); i = j; }
  return { ...d, line: { t: keep.map(i => t[i]), v: keep.map(i => v[i]) }, copies: keep.map(i => d.copies[i]) };
}
/** What it held at a time. */
export function diskAt(d: DiskUse, t: Us): number { const l = d.line; let lo = 0, hi = l.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l.t[m] <= t) lo = m + 1; else hi = m; } return lo ? l.v[lo - 1] : 0; }

/* ---------- in words ---------- */
const num = (n: number) => n.toLocaleString('en'), many = (n: number, w: string) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;
/** A folder in few letters: the start and the end of a long path. */
export const shortPath = (p: string, n = 64) => p.length <= n ? p : `…${p.slice(p.indexOf('/', p.length - n + 1))}`;
/** The folders with what they share of their paths said once. */
export function named(list: Folder[]): { top: string; rows: (Folder & { name: string })[] } {
  let top = list.length > 1 ? list[0].path : ''; while (top && !list.every(f => f.path.startsWith(`${top}/`))) top = top.slice(0, top.lastIndexOf('/'));
  return { top, rows: list.map(f => ({ ...f, name: top ? f.path.slice(top.length + 1) : f.path })) };
}
/** What a copy-on-write copy would have saved. */
export const saving = (d: DiskUse) => d.copiedAtPeak >= 1e6 && d.copiedAtPeak >= 0.1 * d.peak.v ? `Of the peak, ${size(d.copiedAtPeak)} is copies of other files. A copy-on-write copy takes none of that until a file changes` : '';
export const wroteText = (rec: Recording, w: Writer) => {
  const line = frameText(rec, w.frame) || (w.by === '' ? 'seen only when they were deleted' : 'line not recorded');
  return `${w.by === undefined ? '' : w.by ? `${w.by}, started by ` : 'a program without a recorder: '}${line}`;
};
/** The free space of the volume, as a check. Where it does not fall as far as the sum, other programs freed some. */
export const fellText = (d: DiskUse) => d.peak.v >= 1e6 && d.fell < 0.5 * d.peak.v ? `The free space of the disk ${d.fell ? `fell by only ${size(d.fell)}` : 'did not fall'}, because something else freed more at the same time. So it is no check here.` : `The free space of the disk fell by up to ${size(d.fell)}, which has the work of other programs too.`;
/** What the numbers rest on. */
export const diskNotes = (d: DiskUse) => [d.known === 'bound' ? 'For some files of a program without a recorder the system did not tell if they share their blocks, so they count in full.' : '', d.unseen >= 1e5 ? `${size(d.unseen)} came from a program without a recorder, and was seen when it was deleted.` : ''].filter(Boolean).join(' ');
