/** The whole state of the page is in the URL hash. Each field is its own memo, so a change of one does not wake the others. */
import { createMemo, createRoot, createSignal } from 'solid-js';

export const VIEWS = ['findings', 'request', 'threads', 'who', 'slow', 'whatif', 'code', 'compare'] as const;
export type View = typeof VIEWS[number];
/** v view · r request · f finding · k kind filter · t time filter · s what the inspector shows · z zoom of the canvas · w fixes · m mode of the flame graph · c kind to compare · q range on the threads · l frames of the flame graph · cut waits cut out · p a pair in Who, which filters its events · d which of two recordings */
export type Field = 'v' | 'r' | 'f' | 'k' | 't' | 's' | 'z' | 'w' | 'm' | 'c' | 'q' | 'l' | 'cut' | 'p' | 'd';
type State = Partial<Record<Field, string>>;

const read = (): State => Object.fromEntries(new URLSearchParams(location.hash.slice(1))) as State;
const [state, set] = createSignal<State>(read());
addEventListener('popstate', () => set(read()));
addEventListener('hashchange', () => set(read()));

const fields = createRoot(() => {
  const one = (k: Field) => createMemo(() => state()[k]);
  return { v: one('v'), r: one('r'), f: one('f'), k: one('k'), t: one('t'), s: one('s'), z: one('z'), w: one('w'), m: one('m'), c: one('c'), q: one('q'), l: one('l'), cut: one('cut'), p: one('p'), d: one('d') };
});
export const at = (k: Field) => fields[k]();
/** The view of an address that names none. A page that compares two recordings starts there. */
let first: View = 'findings';
export const startAt = (v: View) => { first = v; };
export const view = (): View => (VIEWS as readonly string[]).includes(at('v') ?? '') ? at('v') as View : first;
export const num = (k: Field): number | undefined => { const x = at(k); return x === undefined || x === '' || Number.isNaN(+x) ? undefined : +x; };
export const pair = (k: Field): [number, number] | undefined => { const m = /^(\d+)-(\d+)$/.exec(at(k) ?? ''); return m ? [+m[1], +m[2]] : undefined; };
export const range = (a: number, b: number) => `${Math.round(Math.min(a, b))}-${Math.round(Math.max(a, b))}`;

let quiet = false;
/** Runs `f`. What it changes makes no history entry: a move through a list with the keys is one step, not twenty. */
export const quietly = (f: () => void) => { quiet = true; try { f(); } finally { quiet = false; } };
/** Goes back over the last step, when it was a step in this page. */
export const back = () => { if (history.state?.n) history.back(); };

/** Changes fields. An undefined value removes one. A step the user would want to go back over makes a history entry. */
export function go(change: { [K in Field]?: string | number | undefined }, how: 'push' | 'replace' = 'push') {
  const next: State = { ...state() };
  for (const [k, v] of Object.entries(change) as [Field, string | number | undefined][]) if (v === undefined) delete next[k]; else next[k] = String(v);
  const hash = '#' + new URLSearchParams(next as Record<string, string>).toString();
  if (hash === location.hash) return;
  const n = (history.state?.n ?? 0) as number, push = how === 'push' && !quiet;
  history[push ? 'pushState' : 'replaceState']({ n: push ? n + 1 : n }, '', hash);
  set(next);
}
