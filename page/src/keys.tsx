/** The keys of the page, on a card. App.tsx, the timeline and the event picture handle them. */
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { noun } from './data.ts';
import { hideTip } from './ui.tsx';

const [help, setHelp] = createSignal(false);
export const keysOpen = help;
export const showKeys = () => { hideTip(); setHelp(!help()); };
export function Keys() {
  const key = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey) return; if (e.key === '?') showKeys(); else if (e.key === 'Escape' && help()) { setHelp(false); e.stopImmediatePropagation(); } };
  onMount(() => { addEventListener('keydown', key, true); onCleanup(() => removeEventListener('keydown', key, true)); });
  const KEYS: [string[], string][] = [[['↓', '↑'], `Next or previous fix. While one ${noun(1)} is open: the next or previous ${noun(1)}`], [['←', '→'], `Go through the longest ${noun()} on the timeline, or the blocks of time in one`], [['Enter'], `Open the marked ${noun(1)}`], [['Esc'], 'Go back one step'],
    [['drag'], 'Zoom to a part of the time. In the small timeline: move the zoom'], [['⌘', 'scroll'], 'Zoom at the pointer. A sideways scroll moves the time'], [['?'], 'Show or hide these keys']];
  return <Show when={help()}><div class="veil" onPointerDown={e => { if (e.target === e.currentTarget) setHelp(false); }}><div class="keycard" role="dialog" aria-label="Keys"><div class="head"><h2>Keys</h2><span class="grow" /><button class="btn quiet" onClick={() => setHelp(false)}>Close</button></div>
    <dl><For each={KEYS}>{([k, t]) => <><dt><For each={k}>{x => <kbd>{x}</kbd>}</For></dt><dd>{t}</dd></>}</For></dl></div></div></Show>;
}
