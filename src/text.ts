/** The analysis as text, for a terminal and for an agent. */
import { keeps, memory, placeOf, size, verdict } from './memory.ts';
import { CAUSE_TEXT, CAUSES, ms, type Analysis, type Calls, type Finding, type Place } from './engine/index.ts';

const pad = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n);
const num = (s: string, n: number) => s.padStart(n);

/** The causes of a set of totals, largest first, such as `timer 81%, own code 12%`. */
function mix(totals: Record<string, number>, most = 3) {
  const sum = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  return CAUSES.filter(c => totals[c]).sort((a, b) => totals[b] - totals[a]).slice(0, most).map(c => `${CAUSE_TEXT[c]} ${Math.round(totals[c] / sum * 100)}%`).join(', ');
}

/** Where the time of the whole recording is: what takes 5% or more, at most three lines of each. */
function where(a: Analysis): string[] {
  const w = a.whole(), big = <T extends { share: number }>(l: T[]) => l.filter(x => x.share >= 0.05).slice(0, 3), n = (x: number) => x.toLocaleString('en');
  const row = (k: string, x: Place, text: string) => `  ${pad(k, 10)}${num(`${Math.round(x.share * 100)}%`, 5)}${num(ms(x.us), 11)}  ${text}${x.callers < 2 ? x.from && `, from ${x.from}` : x.fromShare <= 0.5 ? `, from ${x.callers} places` : x.from && `, mostly from ${x.from}`}`;
  const order = (x: Calls) => x.calls < 2 || x.waits ? '' : !x.overlap ? ', one after the other' : x.overlap <= 0.05 * x.calls ? `, one after the other but for ${n(x.overlap)}` : '';
  const which = (x: Calls) => x.calls < 2 || x.waits || x.different === undefined ? '' : x.different === 1 ? ', the same one' : x.different === x.calls ? ', each a different one' : `, ${n(x.different)} different`;
  const calls = (k: string) => (x: Calls, i: number) => row(i ? '' : k, x, `${n(x.calls)} × ${x.waits ? 'a wait for ' : ''}${x.what}${which(x)}${order(x)}: ${x.where || `${x.by ? `${x.by}, ` : ''}line not recorded`}`);
  const out = [...big(w.code).map((x, i) => row(i ? '' : 'Code', x, x.where)), ...big(w.files).map(calls('Files')), ...big(w.commands).map(calls('Commands'))];
  return out.length ? ['Where the time of the whole recording is (these overlap)', ...out, '  Code: share of the sampled time in which code ran or a call blocked it. Files and commands: share of the recording in which one was open.'] : [];
}

export function overview(a: Analysis, most = 8): string {
  const { rec } = a, gs = a.groups(), out = [`${rec.meta.title}: ${rec.roots.length.toLocaleString('en')} recorded in ${ms(rec.meta.end)}`, ''];
  out.push(`${pad('', 34)}${num('count', 7)}${num('p50', 11)}${num('p95', 11)}${num('max', 11)}  waited for`);
  for (const g of gs.slice(0, 12)) out.push(`${pad(g.name, 34)}${num(String(g.roots.length), 7)}${num(ms(g.p50), 11)}${num(ms(g.p95), 11)}${num(ms(g.max), 11)}  ${mix(g.totals as Record<string, number>)}${g.failed ? `  ${g.failed} FAILED` : ''}`);
  if (gs.length > 12) out.push(`${gs.length - 12} more kinds`);
  const m = memory(rec), end = rec.meta.end, gc = m.collections(0, end);
  if (m.hasHeap || m.hasRam) out.push('', `Memory: ${[m.hasHeap ? `heap up to ${size(m.peakHeap(0, end).v)}, ${size(m.madeAll(0, end))} allocated` : '', m.hasRam ? `RAM up to ${size(m.peakRam(0, end).v)} with the recorder` : '', gc.length ? `${gc.length} collection${gc.length > 1 ? 's' : ''} took ${ms(gc.reduce((s, p) => s + p.t1 - p.t0, 0))}` : ''].filter(Boolean).join(', ')}`);
  const kept = keeps(rec, m); if (kept) out.push(`${kept.ended ? verdict(kept) : `At the end: ${verdict(kept)[0].toLowerCase()}${verdict(kept).slice(1)}`}. ${kept.variables.slice(0, 3).map(v => [v.name, placeOf(v), size(v.bytes)].filter(Boolean).join(' ')).join(', ')}`.trim() + (kept.earlier ? `. Earlier: ${verdict(kept.earlier)}` : ''));
  const w = where(a); if (w.length) out.push('', ...w);
  const fs = a.findings();
  out.push('', ...fs.slice(0, most).flatMap(f => [finding(a, f), '']));
  if (fs.length > most) out.push(`${fs.length - most} more findings: --all`);
  const pace = (rec.meta.pace ?? []).map(p => p[1]).sort((x, y) => x - y), slow = pace.reduce((s, x) => s + x, 0) / pace.length / pace[Math.floor(pace.length / 10)];
  if (slow > 1.25) out.push(`The machine was busy: a fixed piece of work took ${slow.toFixed(2)} times as long as it does when the machine is quiet. Shares hold, but times are too long.`, '');
  if (rec.meta.gaps.length) out.push('Not seen by the recorder:', ...rec.meta.gaps.map(g => `  ${g}`));
  return out.join('\n');
}

export function finding(a: Analysis, f: Finding): string {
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
  const off = L.off.filter(o => o.slack > 0).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0)).slice(0, 4);
  if (off.length) out.push(`Not on the path: ${off.map(o => `${CAUSE_TEXT[o.cause]} ${ms(o.t1 - o.t0)} (${ms(o.slack)} to spare)`).join(', ')}`);
  return out.join('\n');
}
