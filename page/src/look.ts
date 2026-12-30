/** Colors. A cause has one color everywhere: a hue for its group, a shade for the cause. Kinds of request have their own hues, and only
 *  the Threads view uses them. Blue is the selection and nothing else. Checked with the dataviz palette validator, light and dark. */
import { createMemo, createRoot, createSignal } from 'solid-js';
import type { Cause } from '../../src/engine/index.ts';

export type Group = 'work' | 'blocked' | 'held' | 'outside' | 'unknown';
export const GROUPS: Group[] = ['blocked', 'held', 'outside', 'work', 'unknown'];
export const GROUP_TEXT: Record<Group, string> = { work: 'Own code', blocked: 'Queue behind other work', held: 'Held by another', outside: 'Outside: timer, network, disk', unknown: 'Unknown: no cause, or perfly itself' };
export const GROUP_OF: Record<Cause, Group> = {
  run: 'work', gc: 'work', self: 'blocked', queued: 'blocked', lock: 'held', pool: 'held', shared: 'held', request: 'held', process: 'held',
  timer: 'outside', net: 'outside', fs: 'outside', db: 'outside', dns: 'outside', child: 'outside', threadpool: 'outside', io: 'outside', recorder: 'unknown', unknown: 'unknown',
};
/** How far a cause is from the hue of its group: below 0 toward the surface, above 0 toward the ink. */
const SHADE: Partial<Record<Cause, number>> = { gc: 0.3, self: -0.3, pool: -0.18, shared: -0.36, request: 0.2, process: 0.36, timer: -0.3, net: 0, fs: 0.14, db: 0.28, dns: 0.4, child: -0.14, threadpool: 0.34, io: 0.2, recorder: -0.3 };

const LIGHT = {
  work: '#0f9f8f', blocked: '#d9432f', held: '#7a4fd0', outside: '#e0a91b', unknown: '#94a3b8',
  kinds: ['#a8447c', '#86a526', '#b5622c', '#4353b5', '#5b8fd9'], other: '#64748b',
  bad: '#b91c1c', band: '#fbe7a1', ink: '#0f172a', muted: '#475569', subtle: '#64748b', faint: '#94a3b8', line: '#e2e8f0', strong: '#cbd5e1', grid: '#eef2f7', memory: '#8794ab', panel: '#ffffff', page: '#f8fafc', wait: '#e4e9f0', busy: '#aebacb', accent: '#2563eb', selected: '#eaf2ff',
};
const DARK: typeof LIGHT = {
  work: '#1fb5a3', blocked: '#e0455f', held: '#8a70ea', outside: '#b39c1c', unknown: '#64748b',
  kinds: ['#c25b95', '#86a526', '#b5622c', '#7a5fd0', '#4a9fd0'], other: '#93a1b8',
  bad: '#ff8f8f', band: '#57491a', ink: '#e8edf5', muted: '#a9b4c6', subtle: '#8a97ac', faint: '#64748b', line: '#263246', strong: '#3a4860', grid: '#1b2536', memory: '#71819d', panel: '#111827', page: '#0b111d', wait: '#27334a', busy: '#4b5b76', accent: '#6ea0ff', selected: '#1a2b4d',
};
const [theme, setTheme] = createSignal(document.documentElement.dataset.theme as 'light' | 'dark');
export { theme };
export function flipTheme() {
  const t = theme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t; setTheme(t);
  try { localStorage.setItem('perfly-theme', t); } catch {}
}
export const P = () => theme() === 'dark' ? DARK : LIGHT;

const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
export const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join(''); };
const table = createRoot(() => createMemo(() => {
  const p = P(), out = {} as Record<Cause, string>;
  for (const c in GROUP_OF) { const s = SHADE[c as Cause] ?? 0; out[c as Cause] = mix(p[GROUP_OF[c as Cause]], s < 0 ? p.panel : theme() === 'dark' ? '#ffffff' : '#0f172a', Math.abs(s)); }
  return out;
}));
export const colorOf = (c: Cause) => table()[c];
const lum = (h: string) => { const [r, g, b] = rgb(h).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** White or near-black, whichever reads better on a fill. */
export const inkOn = (fill: string) => lum(fill) > 0.3 ? '#0f172a' : '#ffffff';
