/** All functions in the CPU samples, before the overview shortens the call tree. */
import type { Frame, Id, Recording, Us } from '../recording.ts';
import { frameText, offCpu } from './graph.ts';
import { cpuStack, wasm, packOf } from './hot.ts';

/** A named function can be sampled on different lines, including after an await.
 * Anonymous functions need their line. Python records the start of an expression in def. */
export function functionKey(f: Frame) {
  const line = f.def ?? (!f.name || f.name === '(anonymous)' || /<\w+>$/.test(f.name) ? f.line : 0);
  return JSON.stringify([f.file, f.name, line]);
}

export type Weight = { all: Us; own: Us; dark: Us; other: Us; cost: Us };
type Total = { frame: Id; all: Us; self: Us; wasmUs: Us; own: Us; dark: Us; cost: Us; up: Map<Id, Us>; down: Map<Id, Us> };

/** Count a function once per stack, at its outermost occurrence. Self time always belongs to the leaf.
 * The page also weights each stack by how long it held up this request and others. */
export function inclusive(rec: Recording, weights: Map<Id, Weight>) {
  let sampled = 0;
  const keys = rec.frames.map(functionKey), by = new Map<string, Total>();
  for (const [s, w] of weights) {
    const stack = cpuStack(rec, s);
    if (!stack) continue;
    sampled += w.all;
    if (!stack.length) continue;
    const leaf = stack.at(-1)!, inWasm = wasm(rec.frames[leaf]), seen = new Set<string>();
    for (const [i, f] of stack.entries()) {
      const k = keys[f];
      let row = by.get(k);
      if (!row) {
        row = { frame: f, all: 0, self: 0, wasmUs: 0, own: 0, dark: 0, cost: 0, up: new Map(), down: new Map() };
        by.set(k, row);
      }
      if (rec.frames[f].line < rec.frames[row.frame].line) row.frame = f;
      if (seen.has(k)) continue;
      seen.add(k);
      row.all += w.all; row.own += w.own; row.dark += w.dark; row.cost += w.cost;
      if (keys[leaf] === k) row.self += w.all;
      if (inWasm) row.wasmUs += w.all;
      const caller = stack[i - 1], callee = stack[i + 1];
      if (i) row.up.set(caller, (row.up.get(caller) ?? 0) + w.all);
      if (i + 1 < stack.length) row.down.set(callee, (row.down.get(callee) ?? 0) + w.all);
    }
  }
  // Group edges after the representative line of every function is known.
  const grouped = (edges: Map<Id, Us>) => {
    const result = new Map<Id, Us>();
    for (const [id, us] of edges) {
      const f = by.get(keys[id])!.frame;
      result.set(f, (result.get(f) ?? 0) + us);
    }
    return result;
  };
  for (const row of by.values()) {
    row.up = grouped(row.up);
    row.down = grouped(row.down);
  }
  return { by, sampled };
}

export function cpuTable(rec: Recording) {
  const weights = new Map<Id, Weight>();
  let native = 0;
  for (const s of rec.samples) {
    if (s.us <= 0) continue;
    if (rec.threads[s.thread].runtime === 'native') { if (!offCpu(rec, s.stack)) native += s.us; continue; }
    const w = weights.get(s.stack) ?? { all: 0, own: 0, dark: 0, other: 0, cost: 0 };
    w.all += s.us; weights.set(s.stack, w);
  }
  const { by: totals, sampled } = inclusive(rec, weights);
  const labels = new Map<Id, string>(), counts = new Map<string, number>();
  for (const { frame } of totals.values()) {
    const label = frameText(rec, frame) || '(unnamed)';
    labels.set(frame, label);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  for (const [id, label] of labels) if (counts.get(label)! > 1) labels.set(id, `${label} [#${id}]`);
  const rows = [...totals.values()].map(({ frame, all, self, wasmUs, up }) => {
    const f = rec.frames[frame], top = [...up].sort((a, b) => b[1] - a[1])[0];
    return { frame, where: labels.get(frame)!, name: f.name, file: f.file, line: f.line, kind: f.kind, pack: packOf(f),
      us: all, share: all / sampled, self, wasmUs, from: top ? labels.get(top[0])! : '', fromFrame: top?.[0] ?? null, fromUs: top?.[1] ?? 0 };
  }).sort((a, b) => b.us - a.us || a.frame - b.frame);
  return { sampled, native, rows };
}
