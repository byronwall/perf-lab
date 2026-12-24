import { render } from 'solid-js/web';
import { createSignal, Show } from 'solid-js';
import './style.css';
import App from './App.tsx';
import { start } from './data.ts';
import { unpack } from './bytes.ts';
import { startAt } from './state.ts';
import { isBefore } from './views/Compare.tsx';
import { warm } from './request.ts';
import { events } from './events.ts';
import { weigh } from './flame.tsx';
import { loopQueue, usedThreads } from './views/Threads.tsx';

const [state, set] = createSignal<'wait' | 'ready' | string>('wait');
render(() => <Show when={state() === 'ready'} fallback={<div class="boot">{state() === 'wait' ? 'Reading the recording…' : state()}</div>}><App /></Show>, document.getElementById('app')!);
(async () => {
  const text = document.getElementById(isBefore() && document.getElementById('before') ? 'before' : 'recording')!.textContent!;
  if (text.startsWith('__PERF')) return set('This is the empty page. `perf-lab page DIR` puts a recording in it.');
  const bin = atob(text), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const data = await unpack(bytes);
  document.title = `${data.rec.meta.title} · perf-lab`;
  if (data.compare && !isBefore()) startAt('compare');
  start(data, bytes); set('ready'); setTimeout(() => { events(); usedThreads().forEach(loopQueue); setTimeout(() => { weigh(); warm(); }, 60); }, 700);
})().catch(e => { console.error(e); set(`The page cannot read its recording: ${e.message}`); });
