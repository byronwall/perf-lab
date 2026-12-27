/** A finding of the engine, as a fix: what to do, where, and what it saves. */
import { createEffect, createMemo, createSignal } from 'solid-js';
import { a, beside, data, elapsed, fnName, ms, placeOf, replay, stuck, sum, type Answer, type Totals } from './data.ts';
import { spot, stackOf, type Cause, type Finding } from '../../src/engine/index.ts';
import { finding as asText } from '../../src/text.ts';
import { near } from './near.ts';
import { checkIt } from './again.ts';
import { go } from './state.ts';
import { whole } from './request.ts';
import type { Id } from '../../src/recording.ts';

export const CAUSE_OF: Record<Finding['kind'] | 'arrival', Cause> = { arrival: 'queued', 'loop-blocked': 'queued', 'own-code': 'run', 'serial-awaits': 'timer', 'many-waits': 'timer', 'lock-wait': 'lock', 'pool-wait': 'pool', 'other-root': 'shared', 'slow-branch': 'timer', 'threadpool-queue': 'threadpool', 'slow-wait': 'net', gc: 'gc', 'off-path-cpu': 'unknown', workers: 'process', unknown: 'unknown' };
const placeOk = (f: Id) => data.rec.frames[f].kind === 'own' && !!data.sources[data.rec.frames[f].file];
/** From a sample: the call itself has no stack. */
const nearIn = (f: Finding): Id => { for (const e of f.evidence) if (e.node !== undefined && e.node >= 0) { const p = near(a, e.node); if (p >= 0) return p; } return -1; };
/** The place in the user's code that a finding is about. */
export const placeIn = (f: Finding): Id => { for (const e of f.evidence) { if (e.frame !== undefined && e.frame >= 0 && placeOk(e.frame)) return e.frame; } for (const e of f.evidence) if (e.node !== undefined && e.node >= 0) { const p = placeOf(data.rec.nodes[e.node].stack); if (p >= 0) return p; }
  for (const e of f.evidence) if (e.node !== undefined && e.node >= 0) { const p = spot(a.graph, stackOf(a.graph, e.node))?.frame ?? -1; if (p >= 0 && placeOk(p)) return p; }
  const p = nearIn(f); return p >= 0 && placeOk(p) ? p : -1; };
/** The finding gives the saving of a part of the work: nobody can remove all of a function. */
export const tenth = (f: Finding) => / for each 10% off /.test(f.saving.text);
/** How much longer a fixed piece of work took on average than when the machine was quiet. */
export const slowness = () => { const p = (data.rec.meta.pace ?? []).map(x => x[1]).sort((x, y) => x - y); return p.length ? p.reduce((s, x) => s + x, 0) / p.length / p[Math.floor(p.length / 10)] : 0; };

export const toFix = (f: Finding) => go({ v: undefined, f: f.id, r: undefined, x: undefined, s: undefined, z: undefined });
/** What to do, as a command: "Move parseImport off the loop". The words come from the engine. */
export const doIt = (f: Finding) => f.next.split(/: |\. |, if |, or /)[0].replace(/\.$/, '');
/** The rest of the advice, or nothing. */
export const howTo = (f: Finding) => { const r = f.next.slice(doIt(f).length).replace(/^[:.,]\s*/, ''); return r ? r[0].toUpperCase() + r.slice(1) : ''; };
export const isExact = (f: Finding) => f.saving.replayed && f.saving.verdict === 'replay';
/** Two times as a range, such as "401 to 931 ms". */
export const between = (x: number, y: number) => { const [a, b] = [ms(x), ms(y)], unit = b.slice(b.lastIndexOf(' ')); return a === b ? b : `${a.endsWith(unit) ? a.slice(0, -unit.length) : a} to ${b}`; };
/** What it saves over all requests: "401 to 931 ms" from a range, "up to 973 ms", "76.5 ms", or nothing when it is not known. */
export const saved = (f: Finding) => { const { us, most } = f.saving; return us > 0 && most ? between(us, most.us) : us > 0 || most ? `${isExact(f) ? '' : 'up to '}${ms(most?.us ?? us)}` : ''; };
export const savesAll = (f: Finding) => { const t = saved(f); return t && t + (tenth(f) ? ' per 10% off' : ''); };
/** The time of the example with the fix, when `then` is the time at the low end of the saving. */
export const thenOf = (f: Finding, now: number, then: number) => { const least = Math.max(0, now - (f.saving.most?.worst ?? 0)); return f.saving.most && least < 0.99 * then ? between(least, then) : `${isExact(f) ? '' : '≥ '}${ms(then)}`; };
export const whereIs = (f: Finding) => { const p = placeIn(f); return p >= 0 ? { name: fnName(p), at: beside(p), frame: p } : undefined; };
export const agentText = (f: Finding) => { const w = whereIs(f), x = w && data.rec.frames[w.frame]; return [`A performance recording of \`${data.rec.meta.command}\` has this finding. Fix it, or say why it is not worth a fix.`, '', asText(a, f), '', ...(x ? [`Code: ${x.file}:${x.line}`, ''] : []), ...checkIt(data.rec, data.dir)].join('\n'); };
export type Before = { root: Id; now: number; totals: Totals; then?: number; after?: Totals; away?: number; /** Why there is no prediction, or that it is still running. */ wait: string };
/** The example request now and with the fix. `then` is absent until the replay is done, or when there is no prediction. */
export function usePrediction(f: () => Finding | undefined) {
  const pays = () => { const g = f(); if (!g) return -1; const i = g.exemplar, up = i >= 0 && g.kind === 'arrival' ? data.rec.roots[i].parent ?? -1 : -1; return up >= 0 ? up : i; };
  const [r, setR] = createSignal<Answer>();
  createEffect(() => { const g = f(), i = pays(); setR(undefined); if (g?.change && i >= 0) replay(g.change, { after: i, limits: [i], rank: 2 }).then(x => { if (f() === g) setR(x); }); });
  return createMemo((): Before | undefined => { const g = f(), i = pays(), x = r(); if (!g || i < 0) return undefined;
    const base = { root: i, now: elapsed(i), totals: whole(i).totals };
    if (x?.after) return { ...base, then: x.now[i], after: scale(x.after.totals, x.now[i]), away: x.after.away, wait: '' };
    return { ...base, wait: !g.change ? 'No change that the page can replay.' : stuck() ? 'This browser does not run the replay.' : !x ? 'Replaying…' : `No prediction. ${x.invalid ?? x.whys[x.why[i]]}` }; });
}
/** The engine calls a fix a finding. */
export const words = (t: string) => t.replace(/\bfindings\b/g, 'fixes').replace(/\bfinding\b/g, 'fix');
export const costAt = (f: Finding, r: Id) => f.cost?.find(c => c.root === r)?.us ?? 0;
/** The ledger of the changed timeline rounds to microseconds, and `now` cancels errors of the model. Fit one to the other. */
const scale = (t: Totals, to: number): Totals => { const k = to / (sum(t) || 1); return Object.fromEntries(Object.entries(t).map(([c, v]) => [c, v * k])); };
