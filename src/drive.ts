/** What to do in the page, one step after another: `--click CSS` and `--do 'type CSS => TEXT'`. The input is real: Chrome sends it, as it does for a person. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const DO = ['click', 'type', 'press', 'upload', 'wait', 'answer'] as const;
export type Step = { do: typeof DO[number]; /** The element. `text=Save` finds it by its words. Of `press`: the key. Of `answer`: yes or no. */ at: string; /** The text to type, or the files. */ with?: string };

export function step(s: string): Step {
  const m = /^\s*(\S+)\s+(.*?)(?:\s+=>\s?(.*))?$/s.exec(s), what = m?.[1] as Step['do'], help = `--do '${s}' is not a step. Give: click CSS, type CSS => TEXT, press KEY, upload CSS => FILE, wait CSS, or answer yes`;
  if (!m || !DO.includes(what) || !m[2] || (what === 'type' || what === 'upload') !== (m[3] !== undefined)) throw new Error(help);
  if (what === 'upload') for (const f of m[3].split(',')) if (!existsSync(f.trim())) throw new Error(`--do '${s}': there is no file ${f.trim()}`);
  if (what === 'answer' && !/^(yes|no)$/.test(m[2])) throw new Error(help);
  if (what === 'press') key(m[2]);
  return { do: what, at: m[2], ...(m[3] === undefined ? {} : { with: m[3] }) };
}
/** The step as it is saved. What a person types can be a secret. */
export const shown = (s: string) => /^\s*type\s/.test(s) ? s.replace(/=>.*$/s, '=> PUT_THE_TEXT_HERE') : s;

/** The first element that a person could use. A page often has hidden copies. `text=` takes the smallest one with these words. */
export const seen = (at: string) => {
  const ok = 'e.checkVisibility({visibilityProperty:true})&&e.getBoundingClientRect().width>0';
  if (!at.startsWith('text=')) return `[...document.querySelectorAll(${JSON.stringify(at)})].find(e=>${ok})`;
  return `((w,of)=>[...document.querySelectorAll('button,a,[role],input,select,textarea,label,summary'),...document.querySelectorAll('body *')].filter(e=>${ok}&&of(e).includes(w)).sort((a,b)=>of(a).length-of(b).length)[0])(${JSON.stringify(at.slice(5).trim().toLowerCase())},e=>(e.getAttribute('aria-label')||e.innerText||e.value||e.placeholder||'').toString().trim().toLowerCase())`;
};

const KEYS: Record<string, [string, number, string?]> = { Enter: ['Enter', 13, '\r'], Tab: ['Tab', 9], Escape: ['Escape', 27], Backspace: ['Backspace', 8], Delete: ['Delete', 46], Space: ['Space', 32, ' '], ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34] };
const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
function key(s: string) {
  const l = s.split('+'), k = l.pop() || '+', modifiers = l.reduce((n, m) => { if (!m) return n; if (!MODS[m]) throw new Error(`${m} is not one of Alt, Control, Meta, Shift`); return n + MODS[m]; }, 0), known = KEYS[k];
  if (!known && [...k].length !== 1) throw new Error(`perfly does not know the key ${k}. It knows one character, and ${Object.keys(KEYS).join(', ')}`);
  const text = modifiers & 7 ? undefined : known ? known[2] : k, code = k.toUpperCase().charCodeAt(0);
  return { key: k === 'Space' ? ' ' : k, code: known?.[0] ?? (/^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : /^\d$/.test(k) ? `Digit${k}` : ''), windowsVirtualKeyCode: known?.[1] ?? (/^[a-z0-9]$/i.test(k) ? code : 0), modifiers, ...(text ? { text } : {}) };
}

type Cdp = (method: string, params?: object) => Promise<any>;
/** Does one step. The element is there: the caller waited for it. */
export async function act(s: Step, cdp: Cdp, js: (e: string) => Promise<any>): Promise<void> {
  const press = async (k: string) => { const e = key(k); await cdp('Input.dispatchKeyEvent', { type: e.text ? 'keyDown' : 'rawKeyDown', ...e }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...e, text: undefined }); };
  if (s.do === 'press') return press(s.at);
  if (s.do === 'upload') {
    const { result } = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(s.at)})` });
    return void await cdp('DOM.setFileInputFiles', { objectId: result.objectId, files: s.with!.split(',').map(f => resolve(f.trim())) });
  }
  if (s.do === 'type') {
    await js(`(()=>{const e=${seen(s.at)};e.scrollIntoView({block:'nearest'});e.focus()})()`);
    for (const c of s.with!) { await press(c === '\n' ? 'Enter' : c); await new Promise(r => setTimeout(r, 40)); } // a person types a few keys in the time of one search
    return;
  }
  const [x, y] = await js(`(()=>{const e=${seen(s.at)};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`), at = { x, y, button: 'left', clickCount: 1 };
  await cdp('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' }); await new Promise(r => setTimeout(r, 60));
  void cdp('Input.dispatchMouseEvent', { ...at, type: 'mousePressed' }); await cdp('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased' });
}
