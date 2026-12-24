/** Blocking events: one stretch in which others waited. The engine finds those of a thread (`stalls`); those of a lock or a pool are put
 *  together here from the ledgers, as one event from the first that waited to the last. */
import { createMemo, createRoot } from 'solid-js';
import { fnsIn, type Seg } from '../../src/engine/index.ts';
import type { Id } from '../../src/recording.ts';
import { a, data, ms, named, noun, once, S, threadName } from './data.ts';
import { at, view } from './state.ts';
import { lane } from './request.ts';

export type Part = { text: string; us: number; frame?: Id };
export type Event = {
  i: number; thread: Id; /** A lock or a pool, or -1. */ resource: Id;
  /** The request that ran or held. -1: code of no request, or many holders. */ root: Id; node: Id;
  t0: number; t1: number;
  /** Time that other requests waited, in all. The culprit's own waits are not in it. */ waited: number;
  victims: { root: Id; us: number }[];
  /** When the queue was empty again. -1: not known. */ drained: number;
  /** Waiting after the end that would not be there without it: an estimate. -1: none. */ after: number;
  /** The function that ran, or the name of the lock or pool. */ name: string;
  /** What the stretch was by samples, largest first. Empty for a lock or a pool. */ parts: Part[];
  /** The part of the stretch in which that one request ran. A low share: many short runs, one after the other. */ share: number;
};
const HELD = (s: Seg) => s.by.resource >= 0 && (s.cause === 'lock' || s.cause === 'pool' || s.cause === 'threadpool');

export const events = once((): Event[] => {
  const out: Omit<Event, 'i'>[] = [], open = new Map<string, { e: Omit<Event, 'i'>; per: Map<Id, number>; top: number }>(), all: { e: Omit<Event, 'i'>; per: Map<Id, number> }[] = [];
  // One long run can be in the list more than once, cut by a pause. It is one event.
  for (const s of [...a.stalls()].sort((x, y) => x.t0 - y.t0 || y.t1 - x.t1)) {
    const k = `${s.thread}|${s.root}|${s.node < 0}`; let had = open.get(k);
    if (!had || s.t0 > had.e.t1 + 50) { had = { e: { thread: s.thread, resource: -1, root: s.root, node: s.node, t0: s.t0, t1: s.t1, waited: 0, victims: [], drained: -1, after: -1, name: s.site, share: 1, parts: [] }, per: new Map(), top: 0 }; open.set(k, had); all.push(had); }
    for (const v of s.victims) had.per.set(v.root, (had.per.get(v.root) ?? 0) + v.us);
    for (const x of (s as { parts?: Part[] }).parts ?? []) { const l = had.e.parts.find(p => p.text === x.text); if (l) l.us += x.us; else had.e.parts.push({ ...x }); }
    had.e.t1 = Math.max(had.e.t1, s.t1); had.e.drained = Math.max(had.e.drained, s.drained); had.e.after = Math.max(had.e.after, s.after);
    if (s.waited > had.top) { had.top = s.waited; had.e.node = s.node; had.e.name = s.site; }
  }
  for (const { e, per } of all) {
    e.victims = [...per].filter(([r]) => r !== e.root).map(([root, us]) => ({ root, us })).sort((x, y) => y.us - x.us);
    e.waited = e.victims.reduce((s, v) => s + v.us, 0); e.name = named(e.name) || (e.node < 0 ? 'nothing recorded ran' : e.root >= 0 ? data.rec.roots[e.root].name : `code of no ${noun(1)}`);
    for (const x of e.parts) x.text = named(x.text); e.parts.sort((x, y) => y.us - x.us);
    if (e.drained < e.t1) e.drained = -1;
    if (e.t1 - e.t0 > 5000) e.share = lane(e.thread, e.t0, e.t1, 0).reduce((s, b) => s + (b.root === e.root ? b.us : 0), 0) / (e.t1 - e.t0);
    out.push(e);
  }
  const by = new Map<Id, { t0: number; t1: number; root: Id }[]>();
  for (const L of a.ledgers()) for (const s of L.segs) if (HELD(s)) (by.get(s.by.resource) ?? by.set(s.by.resource, []).get(s.by.resource)!).push({ t0: s.t0, t1: s.t1, root: L.root });
  for (const [r, list] of by) {
    let e: Omit<Event, 'i'> | undefined, per = new Map<Id, number>();
    const end = () => { if (e) { e.victims = [...per].map(([root, us]) => ({ root, us })).sort((x, y) => y.us - x.us); out.push(e); } };
    for (const s of list.sort((x, y) => x.t0 - y.t0)) {
      if (!e || s.t0 > e.t1 + 200) { end(); per = new Map(); e = { thread: -1, resource: r, root: -1, node: -1, t0: s.t0, t1: s.t1, waited: 0, victims: [], drained: -1, after: -1, name: a.resources[r].name, share: 1, parts: [] }; }
      e.t1 = Math.max(e.t1, s.t1); e.drained = e.t1; e.waited += s.t1 - s.t0; per.set(s.root, (per.get(s.root) ?? 0) + s.t1 - s.t0);
    }
    end();
  }
  return out.filter(e => e.waited > 0).sort((x, y) => y.waited - x.waited).map((e, i) => ({ i, ...e }));
});
/** The events of threads, longest waits first: what the overview marks. */
export const runs = once(() => events().filter(e => e.resource < 0));
export const eventOf = (s?: string): Event | undefined => { const m = /^b:(\d+)$/.exec(s ?? ''); return m ? events()[+m[1]] : undefined; };
/** The user's function that ran the most in an event. */
export const frameOf = (e: Event): Id => e.resource >= 0 ? a.resources[e.resource].site : fnsIn(a.graph, e.thread, [[e.t0, e.t1]])[0]?.frame ?? -1;
export const bareName = (e: Event) => e.name.replace(/ \(\(?[^()\s]*\)?:\d+\)$/, '');
/** No function is half of it, so the event has the name of the request, or of code of no request. */
export const byRequest = (e: Event) => e.resource < 0 && (e.root >= 0 ? bareName(e) === data.rec.roots[e.root].name : bareName(e) === `code of no ${noun(1)}`);
const most = (e: Event) => { const x = e.parts.find(p => p.text !== 'no sample'); return x && x.us > (e.t1 - e.t0) * 0.2 ? `${x.text.replace(/ \([^()\s]*:\d+\)$/, '')} ${ms(x.us)}` : ''; };
export const whoRan = (e: Event) => byRequest(e) && !mixed(e) ? [e.root >= 0 ? `#${e.root}` : '', most(e)].filter(Boolean).join(', ') : e.resource >= 0 ? `${a.resources[e.resource].kind}, size ${a.resources[e.resource].capacity}` : mixed(e) ? `many short runs` : e.root >= 0 ? `${data.rec.roots[e.root].name} #${e.root}` : e.node < 0 ? '' : `no ${noun(1)}`;
/** No one request ran in most of it. */
export const mixed = (e: Event) => e.share < 0.6;
export const placeText = (e: Event) => e.resource >= 0 ? '' : /\(([^()\s]*:\d+)\)$/.exec(e.name)?.[1] ?? '';
export const threadText = (e: Event) => e.resource >= 0 ? '' : threadName(e.thread);

/** A request with those that it asked and those that asked it, over every process. */
export function chain(i: Id): Id[] {
  const out: Id[] = [], { roots } = data.rec; let top = i;
  for (let k = 0; roots[top].parent >= 0 && k < 12; k++) top = roots[top].parent;
  const down = (r: Id) => { out.push(r); for (const k of a.graph.kids.get(r) ?? []) if (!out.includes(k)) down(k); };
  // Up: only the line of parents. Down: everything below the request.
  for (let r = roots[i].parent, k = 0; r >= 0 && k < 12; r = roots[r].parent, k++) out.push(r);
  down(i); return out;
}

/** The requests that the selection is about. The overview shows them in color and the others pale. */
export const lit = (() => { let m: (() => { ids: Set<Id>; what: string } | undefined) | undefined; return () => (m ??= createRoot(() => createMemo(() => {
  const s = at('s') ?? '', set = (ids: Iterable<Id>, what: string) => { const x = new Set(ids); return x.size ? { ids: x, what } : undefined; };
  if (view() === 'request' && S.root() >= 0) return set(chain(S.root()), `#${S.root()}`);
  const e = eventOf(s); if (e) return set([...e.victims.map(v => v.root), ...(e.root >= 0 ? [e.root] : [])], `${bareName(e)} and what waited for it`);
  if (s.startsWith('k:')) return set(S.inRange().ids.filter(i => data.rec.roots[i].name === s.slice(2)), s.slice(2));
  for (const f of extra) { const x = f(s); if (x) return set(x.ids, x.what); }
  const f = S.finding(); if (f?.roots.length && view() !== 'slow' && view() !== 'whatif') return set(f.roots, `${f.roots.length} affected by ${f.id}`);
  return undefined;
})))(); })();
/** Views add what their own selections light up. */
export const extra: ((s: string) => { ids: Iterable<Id>; what: string } | undefined)[] = [];
