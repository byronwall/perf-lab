/** The disk on the page: the lane in the timeline, and the list of who wrote and where. The sums come from `src/disk.ts`, in the page as `data.disk`. */
import { For, Show } from 'solid-js';
import { count, data, many, ms, once } from './data.ts';
import { size } from '../../src/memory.ts';
import { diskAt, diskNotes, fellText, named, saving, shortPath, wroteText, type Writer } from '../../src/disk.ts';
import { at, go } from './state.ts';
import { Head, hideTip, Some } from './ui.tsx';
import { Tag, Title } from './memory.tsx';

/** Nothing when the recorder did not look, or when the command wrote no file. */
export const used = once(() => data.disk?.files || data.disk?.written ? data.disk : undefined);
export const showDisk = () => { hideTip(); go({ m: 'disk', s: undefined, f: undefined }, at('m') === 'disk' ? 'replace' : 'push'); };

/** The most that it held in each of n parts of a time, and how much of that was copies. */
export function diskBins(t0: number, t1: number, n: number) {
  const { line: { t, v }, copies } = used()!, all = new Float64Array(n), of = new Float64Array(n), w = (t1 - t0) / n || 1; let j = 0, now = 0, same = 0;
  for (; j < t.length && t[j] <= t0; j++) { now = v[j]; same = copies[j]; }
  for (let i = 0; i < n; i++) { all[i] = now; of[i] = same; for (; j < t.length && t[j] <= t0 + (i + 1) * w; j++) { now = v[j]; same = copies[j]; if (now > all[i]) { all[i] = now; of[i] = same; } } }
  return { all, copies: of };
}
export function DiskAt(p: { t: number }) {
  const d = used()!, i = d.line.t.findLastIndex(t => t <= p.t);
  return <><b>At {ms(p.t)}</b><div class="kv"><span>On the disk</span><span>{size(diskAt(d, p.t))}</span><Show when={d.copies[i] > 0}><span>Of that, copies of files</span><span>{size(d.copies[i])}</span></Show></div></>;
}

const WHY = { measured: 'What the disk gets back when the file goes. A clone counts for what only it holds, so less than its size.', bound: 'At most this. For some files the system did not tell if they share their blocks with others, so they count in full.' };
/** What a line wrote, in words. */
const did = (w: Writer) => [many(w.files, 'file'), w.atPeak ? `${size(w.atPeak)} at the peak` : '', w.deleted ? w.deleted >= 0.99 * w.wrote ? 'all deleted again' : `${size(w.deleted)} deleted again` : '', w.copied && w.copied >= 0.5 * w.wrote ? 'copies of files' : '', w.shared >= 1e5 ? `shares ${size(w.shared)}` : ''].filter(Boolean).join(' · ');
export function DiskList(p: { keep: string }) {
  const d = used()!, { top, rows } = named(d.folders), list = d.writers.filter(w => w.wrote > 0 || w.shared > 0), most = Math.max(1, ...list.map(w => w.wrote)), tag = d.known, lots = data.rec.roots.length > 1;
  return <div class="memlist">
    <div class="verdict"><h1>Up to {size(d.peak.v)}, and {size(d.left)} is left</h1><p class="sub">It made {many(d.files, 'file')} and wrote {size(d.written)}. {size(d.deleted)} of that went again. The most was at {ms(d.peak.t)}.{d.copiedAtPeak > 0 ? ' The darker part of the lane is copies of other files.' : ''}</p>
      <Show when={saving(d)}>{s => <p>{s()}. <Tag k="bound" why="A clone is not always possible, for example to another volume, and a file that changes takes its blocks then." /></p>}</Show></div>
    <Title t="Who wrote it" tag={tag} why={WHY[d.known]} />
    <Some of={list} most={8} keep={`${p.keep}|by`}>{w => <button class="row fixrow" disabled={w.frame < 0} title={w.frame < 0 ? undefined : 'Show the code'} onClick={() => go({ s: `n:${w.frame}` })}>
      <span class="cmd cut">{wroteText(data.rec, w)}</span><span class="sub num">{did(w)}<Show when={lots}> · {w.name}</Show></span><span class="num r">{size(w.wrote)}</span><i class="meterbar"><i style={{ width: `${w.wrote / most * 100}%`, background: 'var(--c-memory)' }} /></i></button>}</Some>
    <Show when={rows.length}><Head t="Where it was at the peak" sub={top ? `in ${shortPath(top, 40)}` : undefined} /><dl class="kv2 folders"><For each={rows}>{f => <><dt class="num">{size(f.bytes)}</dt><dd class="cut" title={f.path}>{shortPath(f.name, 44)} <span class="sub num">{many(f.files, 'file')}</span></dd></>}</For></dl></Show>
    <Head t="To compare" /><p class="sub">{fellText(d)} To look at the files took {ms(d.took)} of the program's time.{d.old ? ` It also deleted ${count(d.old)} files that were there before, with ${size(d.freedOld)}.` : ''} {diskNotes(d)}</p></div>;
}
