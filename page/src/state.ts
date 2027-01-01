/** The whole state of the page is in the URL hash. Each field is its own memo, so a change of one does not wake the others. */
import { createMemo, createRoot, createSignal } from 'solid-js';

/** r the open event · x a step of a command, in `evs()` · f fix · t time zoom · k name filter · c color filter · w the chosen row of What changed · s what is selected inside: s:from-to, n:function, b:run, x:lock or pool, g:large allocation, a:time of the memory, h:variable ·
 *  z zoom inside the event · cut waits cut out · m events, memory, disk or cores: what the list shows · y off: no inspector · v compare: the comparison, off: left by choice · d before: the earlier of two recordings · l: the memory lane of the timeline is open ·
 *  le: the memory lane of an event is open · q kept or made: what the list says about memory ·
 *  by type: the snapshot is shown by type, not by variable */
const FIELDS = ['r', 'x', 'f', 't', 'k', 'c', 'w', 's', 'z', 'cut', 'm', 'y', 'v', 'd', 'l', 'le', 'q', 'by'] as const;
export type Field = typeof FIELDS[number];
type State = Partial<Record<Field, string>>;

const read = () => Object.fromEntries(new URLSearchParams(location.hash.slice(1))) as State;
const [state, set] = createSignal<State>(read());
/** The state after the last change. A view transition draws it a little later. */
let latest: State = read();
const still = matchMedia('(prefers-reduced-motion: reduce)');
/** The timeline shrinks into the strip when an event opens, and grows back. All other changes are drawn at once. */
const move = (next: State) => {
  const level = (latest.r === undefined) !== (next.r === undefined); latest = next;
  if (level && !still.matches && !document.hidden && 'startViewTransition' in document) document.startViewTransition(() => { set(next); }); else set(next);
};
/** The recording that the page has loaded. Only one is in memory, so another `d` in the address loads the page again. */
const loaded = latest.d;
const arrive = () => { const next = read(); if (next.d !== loaded) return location.reload(); if (JSON.stringify(next) !== JSON.stringify(latest)) move(next); };
addEventListener('popstate', arrive);
addEventListener('hashchange', arrive);

const fields = createRoot(() => Object.fromEntries(FIELDS.map(k => [k, createMemo(() => state()[k])])) as Record<Field, () => string | undefined>);
export const at = (k: Field) => fields[k]();
export const num = (k: Field): number | undefined => { const x = at(k); return x === undefined || x === '' || Number.isNaN(+x) ? undefined : +x; };
export const pair = (k: Field): [number, number] | undefined => { const m = /^(\d+)-(\d+)$/.exec(at(k) ?? ''); return m ? [+m[1], +m[2]] : undefined; };
export const range = (a: number, b: number) => `${Math.round(Math.min(a, b))}-${Math.round(Math.max(a, b))}`;

let quiet = false;
/** Runs `f`. What it changes makes no history entry: a move through a list with the keys is one step, not twenty. */
export const quietly = (f: () => void) => { quiet = true; try { f(); } finally { quiet = false; } };

/** Changes fields. An undefined value removes one. A step the user would want to go back over makes a history entry. */
export function go(change: { [K in Field]?: string | number | undefined }, how: 'push' | 'replace' = 'push') {
  const next: State = { ...latest };
  for (const [k, v] of Object.entries(change) as [Field, string | number | undefined][]) if (v !== undefined) next[k] = String(v); else if (k === 'v' && next.v) next.v = 'off'; else delete next[k]; // `v=off`: a reload must not open What changed again
  const hash = '#' + new URLSearchParams(next as Record<string, string>).toString();
  if (hash === location.hash) return;
  history[how === 'push' && !quiet ? 'pushState' : 'replaceState'](null, '', hash);
  move(next);
}
/** Takes the open event away, and what belongs to it. The zoom, the filters, the list and the fix stay as they were. */
export const toTimeline = () => go({ r: undefined, x: undefined, s: undefined, z: undefined, le: undefined });
