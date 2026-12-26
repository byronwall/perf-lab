/** What the timeline shows, for every kind of recording. An event is a request of a server, a click of a page, a job.
 *  A command is one root, so its events are its steps: the functions that ran, its child processes, its files, its network calls. */
import { a, brief, callName, data, elapsed, fnName, fileOf, isOwn, later, main, once, placeOf, S, type Cause, type Finding } from './data.ts';
import { CAUSE_TEXT } from '../../src/engine/index.ts';
import { GROUP_OF, GROUPS, type Group } from './look.ts';
import { at, num } from './state.ts';
import { eventOf } from './events.ts';
import { CAUSE_OF, placeIn } from './fix.ts';
import { fnKey } from './weights.ts';
import type { Id } from '../../src/recording.ts';

export type Ev = { /** In `evs()`. */ i: number; root: Id; /** A part of a command. */ step: boolean; name: string; t0: number; t1: number; us: number; g: Group; cause?: Cause; /** Its place in the code, or -1. */ f: Id; /** How many calls it joins. */ n: number };
export const stepMode = once(() => data.rec.roots.every(r => r.kind === 'command'));

/** A module's top-level code has no name. */
const title = (f: Id) => { const x = data.rec.frames[f]; return x.line === 1 && !x.name.replace('(anonymous)', '') ? `load ${fileOf(x)}` : brief(fnName(f)); };
export const evs = once((): Ev[] => {
  const { rec, graph: g } = a, out: Ev[] = rec.roots.map((r, i) => ({ i, root: i, step: false, name: r.name, t0: r.t0, t1: r.t0 + Math.max(1, elapsed(i)), us: Math.max(1, elapsed(i)), g: GROUPS[main[i]], f: -1, n: 1 }));
  if (!stepMode()) return out;
  const end = rec.meta.end || 1, least = Math.max(300, end / 2000), all: Omit<Ev, 'i'>[] = [];
  // Waits: calls of one place that touch are one event, such as the reads of 3,000 files.
  type Open = { t0: number; t1: number; n: number; name: string; f: Id; root: Id; cause: Cause };
  const open = new Map<string, Open>(), gap = end / 400;
  const close = (o: Open) => { if (o.t1 - o.t0 >= least) all.push({ root: o.root, step: true, name: o.name || (o.f >= 0 ? o.cause === 'fs' ? `files in ${title(o.f)}` : title(o.f) : CAUSE_TEXT[o.cause]), t0: o.t0, t1: o.t1, us: o.t1 - o.t0, g: GROUP_OF[o.cause], cause: o.cause, f: o.f, n: o.n }); };
  rec.nodes.forEach((n, k) => {
    if (!n.io && n.kind !== 'timer' || g.nrAt[k] >= g.nrAt[k + 1]) return;
    const f = placeOf(n.stack); if (f < 0 && !n.io?.detail) return;
    const cause: Cause = n.io ? n.io.kind === 'other' ? 'io' : n.io.kind : 'timer', key = `${n.root}|${cause}|${f}`, t1 = rec.runs[g.nr[g.nrAt[k]]].t0, had = open.get(key), what = n.io?.kind === 'child' || n.io?.kind === 'net' || n.io?.kind === 'db' ? callName(n.io) : '';
    if (had && n.init <= had.t1 + gap && !(what && had.name)) { had.t1 = Math.max(had.t1, t1); had.n += +(n.io?.kind !== 'child' || !!what); if (what) had.name = what; } else { if (had) close(had); open.set(key, { t0: n.init, t1, n: 1, name: what, f, root: n.root, cause }); }
  });
  for (const o of open.values()) close(o);
  // Own code: from samples, each stretch in which a function was on the stack. A function that only calls one other is left out.
  const runs = new Map<string, { t0: number; t1: number; us: number; f: Id; up: string }>(), done: { t0: number; t1: number; us: number; f: Id; up: string }[] = [], rest = Math.max(3000, end / 300);
  for (const s of rec.samples) {
    let up = `${s.thread}`; const root = rec.threads[s.thread]; if (!root) continue;
    for (const f of (rec.stacks[s.stack] ?? []).filter(f => isOwn(rec.frames[f])).filter((f, k, l) => l.indexOf(f) === k).slice(0, 8)) {
      const x = rec.frames[f], key = `${s.thread}|${x.name}|${x.file}|${x.name === '(anonymous)' ? x.line : ''}`; if (up.includes(key)) continue;
      const r = runs.get(key), t0 = s.t - s.us; if (r && t0 <= r.t1 + rest) { r.t1 = s.t; r.us += s.us; } else { if (r) done.push(r); runs.set(key, { t0, t1: s.t, us: s.us, f, up }); }
      up += `>${key}`;
    }
  }
  done.push(...runs.values());
  const long = done.filter(r => r.t1 - r.t0 >= Math.max(2000, end / 500) && r.us > (r.t1 - r.t0) * 0.25).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0) || x.up.length - y.up.length);
  const kept: typeof long = []; for (const r of long) { if (kept.length >= 160) break; const same = kept.findIndex(k => Math.abs(k.t0 - r.t0) + Math.abs(k.t1 - r.t1) < (r.t1 - r.t0) * 0.08); if (same >= 0) { if (r.up.length > kept[same].up.length) kept[same] = r; } else kept.push(r); }
  for (const r of kept) all.push({ root: 0, step: true, name: title(r.f), t0: Math.max(0, r.t0), t1: r.t1, us: r.t1 - Math.max(0, r.t0), g: 'work', cause: 'run', f: r.f, n: 1 });
  // Collection, when it is long enough to see.
  for (const p of rec.pauses) if (p.kind === 'gc' && !p.ours && p.t1 - p.t0 >= least * 2) all.push({ root: 0, step: true, name: 'garbage collection', t0: p.t0, t1: p.t1, us: p.t1 - p.t0, g: 'work', cause: 'gc', f: -1, n: 1 });
  for (const s of rec.spans) if (s.attrs.io === undefined && s.t1 - s.t0 >= least) all.push({ root: Math.max(0, s.root), step: true, name: s.name, t0: s.t0, t1: s.t1, us: s.t1 - s.t0, g: 'work', f: -1, n: 1 });
  for (const x of all.sort((x, y) => x.t0 - y.t0 || y.us - x.us)) out.push({ i: out.length, ...x });
  return out;
});

/* ---------- the filters: time (t), name (k), what it waited for (c) ---------- */
export const group = () => { const c = at('c'); return (GROUPS as string[]).includes(c ?? '') ? c as Group : undefined; };
/** The filters without the time. The timeline draws what lies outside the time while it moves. */
export const passes = (e: Ev) => (!at('k') || e.name === at('k')) && (!group() || e.g === group());
const inTime = (e: Ev) => { const r = S.scope().range; return !r || e.t0 < r[1] && e.t1 > r[0]; };
/** In the time and of the name. The key above the timeline counts these, so that a color can be switched on again. */
export const named = later(() => evs().filter(e => inTime(e) && (!at('k') || e.name === at('k'))));
export const inView = later(() => named().filter(e => !group() || e.g === group()));
export const filtered = () => !!(at('t') || at('k') || group());

/** The event that is open: `x` for a step of a command, else `r`. */
export const chosen = later((): Ev | undefined => { if (at('v') === 'compare') return undefined; const x = num('x'), r = num('r'); return x !== undefined && evs()[x]?.step ? evs()[x] : r !== undefined ? evs()[r] : undefined; });
/** The events that a fix is about. */
export function ofFix(f: Finding): Ev[] {
  if (!stepMode()) { const has = new Set(f.roots); return evs().filter(e => has.has(e.root)); }
  const c = CAUSE_OF[f.kind], p = placeIn(f), mine = evs().filter(e => e.step && e.cause === c), here = p >= 0 ? mine.filter(e => e.f === p) : []; if (here.length || mine.length) return here.length ? here : mine;
  // Its waits are too short to be steps: then the function that makes them, or the whole command.
  const by = p >= 0 ? evs().filter(e => e.step && e.f >= 0 && fnKey(e.f) === fnKey(p)) : []; return by.length ? by : f.exemplar >= 0 ? [evs()[f.exemplar]] : [];
}
/** What the timeline shows in color while something is selected that is not one event. */
export const litEvs = later((): Set<number> | undefined => {
  const b = eventOf(at('s')); if (b) return new Set([...b.victims.map(v => v.root), ...(b.root >= 0 ? [b.root] : [])]);
  const f = S.finding(); return f ? new Set(ofFix(f).map(e => e.i)) : undefined;
});
