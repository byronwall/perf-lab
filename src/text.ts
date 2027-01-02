/** The analysis as text, for a terminal and for an agent. */
import { keeps, memory, outside, placeOf, size, verdict, type Keeps } from './memory.ts';
import { countedText } from './counted.ts';
import { onceText, sameText, steps, stepsText } from './children.ts';
import { coresUse, crewText, fewText, headText, othersText, parallel, readyText, speedText, unseenText } from './cores.ts';
import { disk, diskNotes, fellText, named, saving, shortPath, wroteText } from './disk.ts';
import type { cpuTable } from './engine/cpu.ts';
import type { Recording, Us } from './recording.ts';
import { CAUSES, CAUSE_TEXT, frameText, handed, kinds, ms, shows, start, tags, type Again, type Analysis, type Calls, type Cause, type Cohort, type Finding, type Hot, type Place } from './engine/index.ts';

const pad = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n);
const num = (s: string, n: number) => s.padStart(n);

export function cpuText({ sampled, native, rows }: ReturnType<typeof cpuTable>) {
  const ms = (us: Us) => (us / 1000).toFixed(3).padStart(12);
  const lines = [`Sampled CPU: ${(sampled / 1000).toFixed(3)} ms. Inclusive times overlap. Each stack counts once per function.`];
  if (native) lines.push('Native thread samples can include waits and are excluded.');
  if (!rows.length) lines.push('No sampled functions.');
  else lines.push('   Share  Inclusive ms      Self ms      Wasm ms  Function  ←  Top caller');
  for (const r of rows) lines.push([(100 * r.share).toFixed(2).padStart(7) + '%', ms(r.us), ms(r.self), ms(r.wasmUs),
    r.where + (r.from ? '  ←  ' + r.from : '')].join('  '));
  return lines.join('\n');
}

/** The causes of a set of totals, largest first, such as `timer 81%, own code 12%`. */
function mix(totals: Record<string, number>, most = 3) {
  const sum = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  return CAUSES.filter(c => totals[c]).sort((a, b) => totals[b] - totals[a]).slice(0, most).map(c => `${CAUSE_TEXT[c]} ${Math.round(totals[c] / sum * 100)}%`).join(', ');
}

/** Where the CPU time is, in the user's code, in libraries and in Node: the call tree, cut to the rows with a tenth of the time or more. */
function cpu(a: Analysis): string[] {
  const h = a.hot(); if (!shows(h)) return [];
  const pct = (x: number) => `${Math.round(100 * x)}%`, at = start(h), self = h.self.filter(x => x.share >= 0.05).slice(0, 3), by = tags(h);
  return [`Where the CPU time is: ${ms(h.sampled)} in the samples. By the code that ran: ${kinds(h).map(k => `${k.text} ${pct(k.share)}`).join(', ')}.`,
    ...h.rows.map((r, i) => `  ${num(pct(r.share), 5)}${num(ms(r.us), 11)}  ${'  '.repeat(r.depth)}${r.where}${by[i] ? `  [${by[i]}]` : ''}${r === at ? '  <- start here' : ''}`),
    ...(self.length ? [`  Own time, without what they call: ${self.map(x => `${x.where} ${pct(x.share)}`).join(', ')}.`] : []),
    ...(h.loading >= 0.1 * h.sampled ? [`  Node used ${pct(h.loading / h.sampled)} of the time to find, read and compile modules.`] : []),
    ...(aside(h) ? [`  ${aside(h)}`] : []),
    '  A row is a function and all that it calls. A row under it is a part of it.', ''];
}
/** What the list of CPU time leaves out. */
export const aside = (h: Hot) => [(h.recorder ?? 0) >= 1000 ? `perfly itself used ${ms(h.recorder!)} more. That is not in these numbers.` : '', h.native >= 1000 ? 'Native threads are not in it.' : ''].filter(Boolean).join(' ');

/** What a busy machine does to the numbers. The sampler of Python needs a core to look, and then it gets one more often at a call that lets other threads go on. */
export const busyText = (rec: Recording) => rec.threads.some(t => t.runtime === 'python') ? 'Times are too long, and the CPU shares of Python functions are rough: a call that lets other threads go on, such as a read of a file, can have too much.' : 'Shares hold, but times are too long.';
/** Calls for files and commands: what takes 5% or more of the recording, at most three. */
export const large = <T extends { share: number }>(l: T[]) => l.filter(x => x.share >= 0.05).slice(0, 3);
const from = (x: Place) => x.callers === 1 ? `, from ${x.from}` : x.fromShare > 0.5 ? `, mostly from ${x.from}` : x.callers ? `, from ${x.callers} places` : '';
const inside = ({ name, n, own }: NonNullable<Calls['inside']>) => `, in ${n === 1 ? 'a child process' : `${n} child processes`} (${name.length > 60 ? `${name.slice(0, 59)}…` : name})${own ? ' and in the command itself' : ''}`;
/** One of them in words, such as `4,239 × readFile, each a different one, one after the other: read (a.ts:12), from main (a.ts:3)`. */
export function callText(x: Calls): string {
  const n = (x: number) => x.toLocaleString('en'), many = x.calls >= 2 && !x.waits;
  const order = !many ? '' : !x.overlap ? ', one after the other' : x.overlap <= 0.05 * x.calls ? `, one after the other but for ${n(x.overlap)}` : '';
  const which = !many || x.different === undefined ? '' : x.different === 1 ? ', the same one' : x.different === x.calls ? ', each a different one' : `, ${n(x.different)} different`;
  return `${n(x.calls)} × ${x.waits ? 'a wait for ' : ''}${x.what}${which}${order}: ${x.where || `${x.by ? `${x.by}, ` : ''}line not recorded`}${from(x)}${x.inside ? inside(x.inside) : ''}`;
}
/** What `large` leaves out, so that nobody reads "not listed" as "none": how many calls for what, and where those ran when the recording has child processes that asked. '' when nothing is left out. */
export function restText(l: Calls[]): string {
  const shown = new Set(large(l)), rest = l.filter(x => !shown.has(x)), by = new Map<string, number>(), children = l.some(x => x.inside), n = (x: number) => x.toLocaleString('en'); if (!rest.length) return '';
  for (const x of rest) { const k = `${x.waits ? 'a wait for ' : ''}${x.what}${!children ? '' : !x.inside ? ' in the command itself' : x.inside.own ? ' in the command and its child processes' : ' in child processes'}`; by.set(k, (by.get(k) ?? 0) + x.calls); }
  const all = [...by].sort((a, b) => b[1] - a[1]), less = all.slice(3).reduce((s, x) => s + x[1], 0);
  return `Not listed, ${rest.some(x => x.share >= 0.05) ? 'since each place has less than the three above' : 'since each place has under 5% of the time'}: ${all.slice(0, 3).map(([k, c]) => `${n(c)} × ${k}`).join(', ')}${less ? ` and ${n(less)} others` : ''}.`;
}
/** Where the time of the whole recording is. The samples of native code are not in the list of CPU time, so its functions have lines of their own. */
function where(a: Analysis): string[] {
  const w = a.whole(), native = a.rec.threads.some(t => t.runtime === 'native'), row = (k: string, x: Place, text: string) => `  ${pad(k, 10)}${num(`${Math.round(x.share * 100)}%`, 5)}${num(ms(x.us), 11)}  ${text}`;
  const code = native ? large(w.code).map((x, i) => row(i ? '' : 'Code', x, x.where + from(x))) : [], calls = ([['Files', w.files], ['Commands', w.commands]] as const).flatMap(([k, l]) => { const rest = restText(l), big = large(l).map((x, i) => row(i ? '' : k, x, callText(x))); return rest ? [...big, `  ${pad(big.length ? '' : k, 10)}${rest}`] : big; }), out = [...code, ...calls];
  return [...cpu(a), ...(code.length || [w.files, w.commands].some(l => large(l).length) ? ['Where the time of the whole recording is (these overlap)', ...out, `  ${[code.length ? 'Code: share of the sampled time in which code ran or a call blocked it.' : '', calls.length ? 'Files and commands: share of the recording in which one was open.' : ''].filter(Boolean).join(' ')}`] : [])];
}

const HEAP = 'What is on the heap of';
/** What the snapshot, or the variables of Python, say at the end, or how to get it. */
function onHeap(rec: Recording): string[] {
  const kept = keeps(rec, memory(rec));
  // Python has no snapshot of a heap: what its module variables reach is not all that it keeps.
  const walked = (k: Keeps) => k.pids.every(pid => rec.kept.find(x => x.pid === pid)?.walk);
  const words = (k: Keeps) => walked(k) ? `Module variables${k.n > 1 ? ` of ${k.n} processes` : ''} ${k.ended ? 'held' : 'hold'} ${rec.kept.some(x => x.walk?.cut) ? 'at least ' : ''}${size(k.total)}${k.n > 1 ? ' (what forked processes share counts for each)' : ''}` : verdict(k);
  if (kept) return [`${kept.ended ? words(kept) : `At the end: ${words(kept)[0].toLowerCase()}${words(kept).slice(1)}`}. ${kept.variables.slice(0, 3).map(v => [v.name, placeOf(v), size(v.bytes)].filter(Boolean).join(' ')).join(', ')}`.trim() + (kept.earlier ? `. Earlier: ${words(kept.earlier)}` : ''), ...countedText(rec, kept)];
  return rec.threads.some(t => t.runtime === 'node') && !rec.meta.gaps.some(g => g.startsWith(HEAP)) ? ['Which variables keep memory at the end is not recorded. Record again with --heap to see it.'] : [];
}
/** The cores: how many were busy, and why not more. */
function onCores(a: Analysis): string[] {
  const u = coresUse(a); if (!u) return []; const line = (t: string, tag = '') => t ? [`  ${t}${tag ? ` [${tag}]` : ''}.`] : [];
  return [`Cores: ${headText(u)} [measured].`, ...line(fewText(a, u), 'inferred'), ...line(readyText(u), 'measured'), ...u.crews.slice(0, 3).flatMap(c => { const s = steps(a, c); return [...line(crewText(c)), ...(s ? [[stepsText(s), 'sampled'], [onceText(s), 'bound'], [sameText(a, s), 'inferred']].flatMap(([t, tag]) => line(t, tag)).map(l => `  ${l}`) : [])]; }), ...(parallel(u) ? line(speedText(u), 'measured') : []), ...line(unseenText(u)), ...line(othersText(u))];
}
/** The disk: how much at the most, what is left, who wrote it and where. */
function onDisk(a: Analysis): string[] {
  const d = disk(a.rec); if (!d) return []; if (!d.files && !d.written) return ['Disk: it wrote no file that perfly saw.'];
  const rows = d.writers.filter(w => w.atPeak >= 0.03 * d.peak.v && w.atPeak > 0 || w.wrote >= 0.03 * d.written && w.wrote > 0 || w.shared >= 1e6).slice(0, 8);
  const { top, rows: where } = named(d.folders);
  return [`Disk: up to ${size(d.peak.v)} at ${ms(d.peak.t)}, ${size(d.left)} left at the end [${d.known}]. It made ${d.files.toLocaleString('en')} file${d.files === 1 ? '' : 's'} and wrote ${size(d.written)}, and ${size(d.deleted)} of that went again.`,
    ...(saving(d) ? [`  ${saving(d)} [bound].`] : []),
    ...(rows.length ? [`  ${num('at peak', 9)}${num('wrote', 10)}${num('deleted', 10)}${num('files', 8)}  by`] : []),
    ...rows.map(w => `  ${num(size(w.atPeak), 9)}${num(size(w.wrote), 10)}${num(size(w.deleted), 10)}${num(w.files.toLocaleString('en'), 8)}  ${wroteText(a.rec, w)}${a.rec.roots.length > 1 ? `  (${pad(w.name, 30).trim()})` : ''}${w.copied >= 0.5 * w.wrote && w.copied ? '  [copies]' : ''}${w.shared >= 1e5 ? `  [shares ${size(w.shared)} with other files]` : ''}`),
    ...(where.length ? [`  At the peak it was in${top ? ` ${shortPath(top)}` : ''}: ${where.map(f => `${shortPath(f.name)} ${size(f.bytes)}`).join(', ')}.`] : []),
    `  ${fellText(d)}${diskNotes(d) ? ` ${diskNotes(d)}` : ''}`];
}
/** The lines that a snapshot adds to the text, for when the text came first. */
export const heapText = (rec: Recording) => [...onHeap(rec), ...rec.meta.gaps.filter(g => g.startsWith(HEAP))].join('\n');

/** `late`: the snapshot is still being read, and `heapText` comes after this. */
export function overview(a: Analysis, most = 8, late = false): string {
  const { rec } = a, gs = a.groups(), out = [`${rec.meta.title}: ${rec.roots.length.toLocaleString('en')} recorded in ${ms(rec.meta.end)}`, ''];
  out.push(`${pad('', 34)}${num('count', 7)}${num('p50', 11)}${num('p95', 11)}${num('max', 11)}  waited for`);
  for (const g of gs.slice(0, 12)) out.push(`${pad(g.name, 34)}${num(String(g.roots.length), 7)}${num(ms(g.p50), 11)}${num(ms(g.p95), 11)}${num(ms(g.max), 11)}  ${mix(g.totals as Record<string, number>)}${g.failed ? `  ${g.failed} FAILED` : ''}`);
  if (gs.length > 12) out.push(`${gs.length - 12} more kinds`);
  const m = memory(rec), end = rec.meta.end, gc = m.collections(0, end);
  if (m.hasHeap || m.hasRam) out.push('', `Memory: ${[m.hasHeap ? `heap up to ${size(m.peakHeap(0, end).v)}, ${size(m.madeAll(0, end))} allocated` : '', m.hasRam ? `RAM up to ${size(m.peakRam(0, end).v)} with the recorder` : '', gc.length ? `${gc.length} collection${gc.length > 1 ? 's' : ''} took ${ms(gc.reduce((s, p) => s + p.t1 - p.t0, 0))}` : ''].filter(Boolean).join(', ')}`);
  const x = outside(rec);
  if (x) out.push(`Outside of the JavaScript heap, RAM grew by ${size(x.grew)}. ${x.buffers >= 0.5 * x.grew ? 'Most of that is in buffers or WebAssembly memory' : 'That is memory of native code or of the runtime'}, which a heap snapshot does not show.${x.frame >= 0 ? ` Most of it came while ${frameText(rec, x.frame)} ran.` : ''}`);
  out.push(...late ? ['Which variables keep memory at the end: see the last lines. The heap snapshot is still being read.'] : onHeap(rec));
  const busy = onCores(a); if (busy.length) out.push('', ...busy);
  const used = onDisk(a); if (used.length) out.push('', ...used);
  const w = where(a); if (w.length) out.push('', ...w);
  const fs = a.findings();
  out.push('', ...fs.slice(0, most).flatMap(f => [finding(a, f), '']));
  if (fs.length > most) out.push(`${fs.length - most} more findings: --all`, '');
  out.push(...asked(a, most));
  const pace = (rec.meta.pace ?? []).map(p => p[1]).sort((x, y) => x - y), slow = pace.reduce((s, x) => s + x, 0) / pace.length / pace[Math.floor(pace.length / 10)];
  if (slow > 1.25) out.push(`The machine was busy: a fixed piece of work took ${slow.toFixed(2)} times as long as it does when the machine is quiet. ${busyText(rec)}`, '');
  if (rec.meta.gaps.length) out.push('Not seen by the recorder:', ...rec.meta.gaps.map(g => `  ${g}`));
  return out.join('\n');
}

/** What was asked for many times, and what of it a recording cannot show. */
function asked(a: Analysis, most: number): string[] {
  const { asks, findings: fs, hidden } = a.again(), n = Math.min(fs.length, Math.max(3, most / 2)), none = a.rec.threads.some(t => t.runtime === 'node') ? hidden ? `Not listed: ${hidden.toLocaleString('en')} more. The recorder can not tell if the answer was the same each time: something could have changed that it does not see, or it does not know all that the call was given.` : '' : 'Only the recorder for Node sees files, commands and queries.';
  if (!fs.length) return [`Asked again: ${asks ? `nothing, in ${asks.toLocaleString('en')} recorded reads, commands and queries` : 'not known, since no read, command or query was recorded'}. ${none}`.trim(), ''];
  return [`Asked again, by the number of calls. ${none}`.trim(), '', ...fs.slice(0, n).flatMap(f => [finding(a, f), '']), ...(fs.length > n ? [`${fs.length - n} more: --all`, ''] : [])];
}

/** Why the slow ones of a kind are slow. */
export function slow(a: Analysis, name: string): string {
  const names = a.groups().map(g => g.name); if (!names.includes(name)) throw new Error(`no event has the name "${name}". There are: ${names.slice(0, 20).join(', ')}${names.length > 20 ? `, and ${names.length - 20} more` : ''}`);
  const c = a.cohort(name), left = a.left(name), out: string[] = [], some = (l: string[]) => l.filter(Boolean).join(', ');
  const gone = some([left.failed ? `${left.failed} failed` : '', left.open ? `${left.open} did not end` : '', left.nested ? `${left.nested} ran inside another ${name}` : '']);
  out.push(`${name}: ${c.n.toLocaleString('en')} event${c.n === 1 ? '' : 's'}${gone ? `. Not counted: ${gone}` : ''}`, '');
  const rank = () => { out.push('The slowest:'); c.slowest.forEach((i, k) => out.push(`${num(String(k + 1), 4)}${num(ms(a.rec.roots[i].t1 - a.rec.roots[i].t0), 12)}  ${pad(`root ${i}`, 12)}${mix(a.ledger(i).totals as Record<string, number>)}`)); };
  if (c.verdict === 'few') { out.push(`No comparison. ${c.why}`, ''); if (c.n) rank(); return out.join('\n').trimEnd(); }
  out.push(...sets(c, `The slowest ${c.picked.length} (5%)`));
  if (c.next) out.push('', ...sets(c.next, `The next ${c.next.picked.length} (10%)`));
  out.push(''); if (c.lift.length) out.push('What they share:', ...c.lift.slice(0, 5).map(l => `    ${l.attr}=${l.value}: ${l.count} of these ${c.picked.length}, and ${Math.round(l.all * 100)}% of all`), '');
  rank(); return out.join('\n');
}
function sets(c: Cohort, who: string): string[] {
  const head = `${who} took ${ms(c.pickedMean)} on average. The middle ${c.base.length} took ${ms(c.baseMean)}.`, clear = c.rows.filter(r => r.clear);
  if (c.verdict === 'none') return [head, 'No difference in cause. They are the slow end of the ordinary spread: no cause has more than its share.'];
  const row = (r: Cohort['rows'][number]) => {
    const big = (d: number) => d * r.diff > 0 && Math.abs(d) >= 0.2 * Math.abs(r.diff), sign = (d: number) => `${d < 0 ? '−' : ''}${ms(Math.abs(d))}`;
    // Each function with its own time. What the ones with a name do not explain is said too.
    const by = r.culprits.filter(k => k.culprit && big(k.diff)), left = r.diff - by.reduce((s, k) => s + k.diff, 0), into = r.inside.find(k => big(k.diff));
    return `${num(`${r.diff < 0 ? '−' : '+'}${ms(Math.abs(r.diff))}`, 14)}  ${CAUSE_TEXT[r.cause as Cause] ?? r.cause}${by.length ? `: ${by.map(k => `${k.culprit} ${sign(k.diff)}`).join(', ')}${big(left) ? `, others ${sign(left)}` : ''}` : r.culprits.length > 1 ? `, in ${r.culprits.length} places with less than 20% each` : ''}${into ? `. Inside ${into.who}: ${CAUSE_TEXT[into.cause as Cause] ?? into.cause} ${sign(into.diff)}` : ''}`;
  }, rest = c.gap - clear.reduce((s, r) => s + r.diff, 0);
  return [head, `The difference is ${ms(c.gap)}:`, ...clear.map(row), ...(Math.abs(rest) >= 0.01 * Math.abs(c.gap) ? [`${num(`${rest < 0 ? '−' : '+'}${ms(Math.abs(rest))}`, 14)}  other causes, none clear`] : [])];
}

export function finding(a: Analysis, f: Finding | Again): string {
  const line = (k: string, s: string) => s ? `    ${k.padEnd(10)} ${s}` : '';
  return [`${f.id}  ${f.title}`, ...f.evidence.map((e, i) => line(i ? '' : 'Evidence', e.text)), line('Known', `${f.known}. ${f.how}`), line('Saving', f.saving.text), line('Limit', f.limits), line('Next', f.next),
    line('Open', f.exemplar < 0 ? '' : `root ${f.exemplar}${f.roots.length > 1 ? `, and ${f.roots.length - 1} more` : ''}`)].filter(Boolean).join('\n');
}

export function root(a: Analysis, i: number): string {
  const r = a.rec.roots[i]; if (!r) throw new Error(`there is no root ${i}. There are ${a.rec.roots.length}.`);
  const L = a.ledger(i), total = L.t1 - L.t0;
  const out = [`${r.name}  #${i}  ${ms(total)}, ${ms(L.cpu)} of CPU${L.open ? ', not finished' : ''}`, Object.entries(r.attrs).map(([k, v]) => `${k}=${v}`).join(' '), '', `${num('at', 10)}${num('for', 11)}  ${pad('cause', 26)}who or what`];
  for (const s of L.segs) out.push(`${num(ms(s.t0 - L.t0), 10)}${num(ms(s.t1 - s.t0), 11)}  ${pad(CAUSE_TEXT[s.cause] + (s.known === 'measured' ? '' : ` (${s.known === 'none' ? 'not known' : s.known})`), 26)}${a.culprit(s)}`);
  out.push('', mix(L.totals as Record<string, number>, 9));
  const m = memory(a.rec); if (m.hasHeap) out.push(`Allocated about ${size(m.byRoot()[i])}`);
  const by = handed(a.rec, L).slice(0, 4);
  if (by.length) out.push('Waits that the code above ended:', ...by.map(w => `${num(ms(w.t0 - L.t0), 10)}${num(ms(w.t1 - w.t0), 11)}  ${w.who}: ${w.what}`));
  const off = L.off.filter(o => o.slack > 0).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0)).slice(0, 4);
  if (off.length) out.push(`Not on the path: ${off.map(o => `${CAUSE_TEXT[o.cause]} ${ms(o.t1 - o.t0)} (${ms(o.slack)} to spare)`).join(', ')}`);
  return out.join('\n');
}
