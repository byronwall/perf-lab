/** The keyboard. Every list works the same way: j and k move, Enter opens, Escape goes back. A row that selects when it is clicked
 *  selects when the keys reach it. A row that leads to another view only gets the focus. */
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { back, quietly, VIEWS, go, view, type View } from './state.ts';
import { data, noun } from './data.ts';
import { hideTip } from './ui.tsx';

/** The first list of each view: where the keys start when no row has the focus. */
const FIRST: Record<View, string> = { findings: '.finding', request: '.st', threads: '.lrun', who: '.evt', slow: '.gaprow.row, .spr, .pk', whatif: '.fix input[type="checkbox"]', code: '.fn', compare: '.cr2' };
const ROW = '.row, .fix input[type="checkbox"]';
const [help, setHelp] = createSignal(false);
export const showKeys = () => { hideTip(); setHelp(!help()); };

/** The rows that the keys move in: the list that has the focus, else the first list of the view. */
function list(): { rows: HTMLElement[]; at: number } {
  const on = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(`${ROW}, .more`), q = (s: string) => [...document.querySelectorAll<HTMLElement>(`.main ${s.replaceAll(', ', ', .main ')}`)];
  let rows = q(FIRST[view()]);
  // Slow: the causes, and the kinds only when there are no causes.
  if (rows.some(r => !r.matches('.pk'))) rows = rows.filter(r => !r.matches('.pk'));
  if (on && !rows.includes(on) && !on.matches('.more')) { rows = [...on.parentElement!.children].filter((r): r is HTMLElement => r instanceof HTMLElement && r.matches('.row')); return { rows, at: rows.indexOf(on) }; }
  return { rows, at: on && rows.includes(on) ? rows.indexOf(on) : rows.findIndex(r => r.getAttribute('aria-pressed') === 'true') };
}
function move(d: number) {
  const { rows, at } = list(), had = document.activeElement !== document.body || rows[at]?.getAttribute('aria-pressed') === 'true', r = rows[at < 0 || !had ? Math.max(0, at) : Math.max(0, Math.min(rows.length - 1, at + d))]; if (!r) return;
  hideTip(); r.focus({ preventScroll: true }); r.scrollIntoView({ block: 'nearest' });
  if (r.getAttribute('aria-pressed') === 'false') quietly(() => r.click());
}
function open(): boolean {
  const { rows, at } = list(), r = rows[at]; if (!r) return false;
  if (r.hasAttribute('aria-pressed')) r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); else r.click(); return true;
}
const typing = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest('input:not([type="checkbox"]), select, textarea');

export function Keys() {
  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { if (help()) setHelp(false); else if (typing(e.target)) (e.target as HTMLElement).blur(); else back(); return; }
    if (typing(e.target)) return;
    if (e.key === '?') return showKeys();
    if (help()) return;
    if (e.key === 'j' || e.key === 'ArrowDown') { move(1); e.preventDefault(); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { move(-1); e.preventDefault(); }
    else if (e.key === 'Enter') { const t = document.activeElement as HTMLElement; if (t.matches('button:not(.row), a')) return; if (open()) e.preventDefault(); }
    else if (/^[1-9]$/.test(e.key)) { const v = VIEWS.filter(v => v !== 'compare' || data.compare)[+e.key - 1]; if (v) go({ v, s: undefined, z: undefined }); }
  };
  onMount(() => { addEventListener('keydown', key); onCleanup(() => removeEventListener('keydown', key)); });
  const away = (e: PointerEvent) => { if (e.target === e.currentTarget) setHelp(false); };
  const KEYS: [string[], string][] = [[['j', 'k'], 'Next or previous row of a list. The down and up arrows do the same.'], [['Enter'], 'Open the row'], [['Esc'], 'Go back one step'], [['1', '–', String(VIEWS.length - (data.compare ? 0 : 1))], 'Go to a view'], [['[', ']'], `Previous or next ${noun(1)}, in the ${noun(1)} view`], [['←', '→'], `Previous or next block of time, in the ${noun(1)} view`], [['Tab'], 'Also reaches the overview (← → and Enter) and the lanes in Threads (← → move, + − zoom)'], [['Space'], 'Turn a fix on or off, in What if. Enter does the same.'], [['?'], 'Show or hide these keys']];
  return <Show when={help()}><div class="veil" onPointerDown={away}><div class="keycard" role="dialog" aria-label="Keys"><div class="head"><h2>Keys</h2><span class="grow" /><button class="btn quiet" onClick={() => setHelp(false)}>Close</button></div>
    <dl><For each={KEYS}>{([k, t]) => <><dt><For each={k}>{x => x === '–' ? <span class="sub">to</span> : <kbd>{x}</kbd>}</For></dt><dd>{t}</dd></>}</For></dl></div></div></Show>;
}
