import { render } from 'solid-js/web';
import { createSignal, Show } from 'solid-js';
import './style.css';
import App from './App.tsx';
import { start } from './data.ts';
import { unpack } from './bytes.ts';
import { go } from './state.ts';
import { isBefore } from './views/Compare.tsx';
import { warm } from './request.ts';
import { events } from './events.ts';
import { weigh } from './weights.ts';
import { drawPicture } from './views/Card.tsx';

const [state, set] = createSignal<'wait' | 'ready' | string>('wait');
render(() => <Show when={state() === 'ready'} fallback={<div class="boot">{state() === 'wait' ? 'Reading the recording…' : state()}</div>}><App /></Show>, document.getElementById('app')!);
(async () => {
  const text = document.getElementById(isBefore() && document.getElementById('before') ? 'before' : 'recording')!.textContent!;
  if (text.startsWith('__PERF')) return set('This is the empty page. `perfly page DIR` puts a recording in it.');
  if (text.startsWith('picture:')) return drawPicture(JSON.parse(text.slice(8)));
  const bin = atob(text), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const data = await unpack(bytes);
  document.title = `${data.rec.meta.title} · perfly`;
  if (data.compare && !isBefore() && !location.hash) go({ v: 'compare' }, 'replace');
  start(data, bytes); set('ready'); setTimeout(() => { events(); setTimeout(() => { weigh(); warm(); }, 60); }, 700);
})().catch(e => { console.error(e); set(`The page cannot read its recording: ${e.message}`); });
