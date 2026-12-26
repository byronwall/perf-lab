/** Records what a page does, in Chrome: `perfly why --url URL`. The steps come from record/browser.js, the tasks, rendering and GC from
 *  Chrome's trace, the functions from its sampling profiler, and the network times from the network service. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ProcessFile, Node, Root, Frame, Id } from './recording.ts';

type Ev = { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: any };
type Taken = { /** One id for each document that the page showed. */ doc: string; origin: number; sync: number; end: number; /** When the load event was over. */ loaded: number; url: string; title: string; enters: [Id, number][]; rootOf: Id[]; spans: { name: string; attrs: Record<string, string | number>; node: Id; t0: number; t1: number }[];
  roots: { name: string; t0: number; t1?: number; first: Id; last?: Id; attrs?: Record<string, string | number>; job?: boolean }[]; nodes: { kind: Node['kind']; type: string; init: number; at: string; delay?: number; io?: string; detail?: string; url?: string; body?: boolean; input?: boolean }[] };
type Net = { url: string; at: number; /** It stays open, so nobody waits for its end. */ stream?: boolean; response?: number; done?: number };

export type Visit = { out: string; url: string; /** Real mouse clicks, one after another. */ click: string[]; /** Wait for this selector before the first click. */ ready?: string; size?: string; slow?: number; /** Show the browser, and record until its window closes. */ show?: boolean };

export function chromePath(show?: boolean) {
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  const shells = existsSync(cache) ? readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]).flatMap(d => readdirSync(join(cache, d)).map(x => join(cache, d, x, 'chrome-headless-shell'))) : [];
  const found = [process.env.CHROME, ...(show ? [] : shells), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
  if (!found) throw new Error('no Chrome found. Set CHROME to its path.');
  return found;
}

/** The first element that a person could click. A page often has hidden copies. */
const seen = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.checkVisibility({visibilityProperty:true})&&e.getBoundingClientRect().width>0)`;

export async function visit(v: Visit): Promise<void> {
  mkdirSync(v.out, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), 'perfly-chrome-')), size = (v.size ?? '1480x900').split('x').map(Number), env = { ...process.env }; delete env.NODE_OPTIONS;
  const chrome = spawn(chromePath(v.show), [...(v.show ? [] : ['--headless']), '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', `--window-size=${size}`, 'about:blank'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const ws = await new Promise<string>((ok, no) => { let t = ''; chrome.stderr!.on('data', d => { const m = /ws:\/\/\S+/.exec(t += d); if (m) ok(m[0]); }); chrome.once('exit', () => no(new Error('Chrome did not start: ' + t.slice(-300)))); chrome.once('error', no); });
    const sock = new WebSocket(ws), wait = new Map<number, [(v: any) => void, (e: Error) => void]>(), on = new Map<string, (p: any) => void>(); let n = 0;
    await new Promise(r => sock.onopen = r);
    let gone = false; sock.onclose = () => { gone = true; for (const [, no] of wait.values()) no(new Error('Chrome was closed')); };
    sock.onmessage = e => { const m = JSON.parse(String(e.data)); if (!m.id) return on.get(m.method)?.(m.params); const w = wait.get(m.id); wait.delete(m.id); if (m.error) w?.[1](new Error(m.error.message)); else w?.[0](m.result); };
    const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((ok, no) => { wait.set(++n, [ok, no]); sock.send(JSON.stringify({ id: n, method, params, sessionId })); });
    const { targetInfos } = await send('Target.getTargets'), { sessionId } = await send('Target.attachToTarget', { targetId: targetInfos.find((t: any) => t.type === 'page').targetId, flatten: true });
    const settings = `${(await send('Browser.getVersion')).product} ${size.join('x')}${v.show ? ', shown' : ''}${v.slow ? `, CPU ${v.slow} times slower` : ''}`;
    const cdp = (m: string, p: object = {}) => send(m, p, sessionId), sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    const js = async (expression: string) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`); return r.result.value; };
    const until = async (selector: string) => { for (const end = Date.now() + 30_000; !await js(`!!${seen(selector)}`).catch(() => false);) { if (Date.now() > end) throw new Error(`no visible element matched ${selector} in 30 s`); await sleep(30); } };

    const net = new Map<string, Net>(), order: Net[] = []; let busy = 0, quiet = Date.now();
    on.set('Network.requestWillBeSent', p => { const x: Net = { url: p.request.url, at: p.timestamp * 1e6 }; net.set(p.requestId, x); order.push(x); if (p.type !== 'EventSource') busy++; else x.stream = true; quiet = Date.now(); });
    on.set('Network.responseReceived', p => { const x = net.get(p.requestId); if (x) x.response = p.timestamp * 1e6; });
    const over = (p: any) => { const x = net.get(p.requestId); if (x && !x.done) { x.done = p.timestamp * 1e6; if (!x.stream) busy--; quiet = Date.now(); } };
    on.set('Network.loadingFinished', over); on.set('Network.loadingFailed', over);
    const settle = async (least = 250) => { await sleep(least); for (const end = Date.now() + 15_000; (busy > 0 || Date.now() - quiet < 200) && Date.now() < end;) await sleep(30); };

    const left = new Map<string, Taken>(); on.set('Runtime.bindingCalled', p => { if (p.name === '__perflyLeft') { const t = JSON.parse(p.payload) as Taken; left.set(t.doc, t); } });
    await cdp('Page.enable'); await cdp('Network.enable'); await cdp('Runtime.enable'); await cdp('Runtime.addBinding', { name: '__perflyLeft' });
    if (!v.show) await cdp('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
    if (v.slow) await cdp('Emulation.setCPUThrottlingRate', { rate: v.slow });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(resolve(import.meta.dirname, '../record/browser.js'), 'utf8') });
    const events: Ev[] = []; on.set('Tracing.dataCollected', p => { for (const e of p.value) events.push(e); });
    await cdp('Profiler.enable'); await cdp('Profiler.setSamplingInterval', { interval: 250 }); await cdp('Profiler.start'); await cdp('HeapProfiler.startSampling', { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8', 'loading', '__metadata'], excludedCategories: ['*'] } });
    const nav = await cdp('Page.navigate', { url: v.url }); if (nav.errorText) throw new Error(`${v.url}: ${nav.errorText}`);
    for (const end = Date.now() + 30_000; !await js(`location.href!=='about:blank'&&document.readyState==='complete'`).catch(() => false);) { if (Date.now() > end) throw new Error('the page did not load in 30 s'); await sleep(30); }
    if (v.ready) await until(v.ready);
    await settle();

    let taken: Taken | undefined;
    if (v.show) { console.error('Use the page. Close the window or press Ctrl-C when you are done.'); let stop = false; process.once('SIGINT', () => stop = true); while (!stop && !gone) { await sleep(400); try { taken = await js('__perfly.take()'); } catch { if (gone) break; } } }
    for (const c of v.click) {
      try { await until(c); } catch (e) { console.error(`perfly: ${(e as Error).message}. The recording ends here.`); break; }
      const [x, y] = await js(`(()=>{const e=${seen(c)};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
      const at = { x, y, button: 'left', clickCount: 1 };
      await cdp('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' }); await sleep(60);
      void cdp('Input.dispatchMouseEvent', { ...at, type: 'mousePressed' }); await cdp('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased' });
      await settle(300);
    }
    if (gone) throw new Error('the browser closed before its trace could be read. End the recording with Ctrl-C.');
    taken = await js('__perfly.take()') as Taken; left.set(taken.doc, taken);
    const { profile } = await cdp('Profiler.stop'), made = (await cdp('HeapProfiler.stopSampling')).profile.head, end = new Promise(r => on.set('Tracing.tracingComplete', r));
    await send('Tracing.end'); await end;
    for (const t of left.values()) if (/^(https?|file):/.test(t.url)) writeFileSync(join(v.out, `proc-page-${t.doc}.json`), JSON.stringify({ ...build(t, events, profile, order, v.url, made), settings }));
    if (!gone) void send('Browser.close').catch(() => {});
  } finally { chrome.kill(); await new Promise(r => chrome.exitCode !== null || chrome.signalCode ? r(0) : chrome.once('exit', r)); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

const RENDER: Record<string, string> = { Layout: 'Layout', UpdateLayoutTree: 'Style', RecalculateStyles: 'Style', PrePaint: 'Paint', Paint: 'Paint', Layerize: 'Paint', Commit: 'Paint', ParseHTML: 'Parse HTML', EvaluateScript: '', FunctionCall: '', 'v8.compile': 'Compile', 'v8.compileModule': 'Compile' };

export function build(p: Taken, events: Ev[], profile: any, net: Net[], url: string, made: any): ProcessFile {
  // Two clocks: performance.now() in the page, and Chrome's own, which the trace, the profiler and the network share. The last mark is in both.
  const mark = events.filter(e => e.name === `perfly-sync-${p.doc}`).at(-1); if (!mark) throw new Error('the trace has no clock mark');
  const shift = p.origin * 1000 + p.sync * 1000 - mark.ts, us = (ms: number) => Math.round((p.origin + ms) * 1000), ut = (ts: number) => Math.round(ts + shift);
  const start = us(0), during = (t: number) => t >= start && t <= us(p.end); net = net.filter(q => during(ut(q.at)));
  const main = events.filter(e => during(ut(e.ts)) && e.pid === mark.pid && e.tid === mark.tid && e.ph === 'X').sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  let over = 0;
  const tasks = main.filter(e => /RunTask$/.test(e.name))
    .map(e => ({ t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)) })).filter(t => t.t1 > over && (over = t.t1)); // Chrome writes a task inside a task: keep the outer one
  const frames: Frame[] = [], stacks: Id[][] = [], fid = new Map<string, Id>(), sid = new Map<string, Id>(), here = new URL(url).origin;
  const frame = (name: string, file: string, line: number, kind?: Frame['kind']) => { const f = file.replace(here, '').replace(/\?.*$/, '') || '', g = f.endsWith('/') ? `${f}(page)` : f, k = `${name}\t${g}\t${line}`; let i = fid.get(k); if (i === undefined) fid.set(k, i = frames.push({ name: name || '(anonymous)', file: g, line, kind: kind ?? (!file ? 'sys' : /node_modules|\/deps\/|^chrome-extension/.test(file) ? 'lib' : 'own') }) - 1); return i; };
  const stackOf = (l: Id[]) => { const k = l.join(); let s = sid.get(k); if (s === undefined) sid.set(k, s = stacks.push(l) - 1); return s; };
  const parse = (t: string) => { const l: Id[] = []; for (const x of String(t).split('\n')) { const m = /^\s+at (?:(?:async )?(.*?) \()?((?:https?|file|blob):.+?):(\d+):\d+\)?$/.exec(x); if (m) l.unshift(frame(m[1] ?? '', m[2], +m[3])); } return l.length ? stackOf(l) : -1; };

  const nodes: Node[] = p.nodes.map(n => ({ kind: n.kind, type: n.type, init: us(n.init), creator: -1, trigger: -1, root: -1, stack: n.input ? -1 : parse(n.at), settled: -1, settler: -1, delay: n.delay === undefined ? -1 : Math.round(n.delay * 1000), ...(n.io ? { io: { kind: n.io as 'net', detail: n.detail ?? '' } } : {}) }));
  const make = (kind: Node['kind'], type: string, init: number, creator: Id, root: Id, detail?: string) => nodes.push({ kind, type, init, creator, trigger: -1, root, stack: -1, settled: -1, settler: -1, delay: -1, ...(detail ? { io: { kind: 'other' as const, detail } } : {}) }) - 1;
  const seen = new Map<string, Net[]>(); for (const x of net) (seen.get(x.url) ?? seen.set(x.url, []).get(x.url)!).push(x);
  const used = new Map<string, Net>(); // a body belongs to the last request that was matched for its address
  p.nodes.forEach((n, i) => { if (!n.url) return; const x = n.body ? used.get(n.url) : seen.get(n.url)?.shift(); if (!x) return; used.set(n.url, x); const t = n.body || n.type === 'XMLHttpRequest' ? x.done : x.response; if (t) nodes[i].io!.done = Math.max(nodes[i].init, ut(t)); });

  // A run is the part of one task from the start of one step to the start of the next. A task with no known step is an entry.
  const runs: ProcessFile['runs'] = [], enters = p.enters.map(([n, t]) => [n, us(t)] as const), firstRun = new Map<Id, number>(); let k = 0, x = 0;
  const kinds = main.filter(e => RENDER[e.name] !== undefined || e.name === 'MajorGC' || e.name === 'MinorGC').map(e => ({ name: e.name, t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)), before: e.args?.usedHeapSizeBefore as number | undefined, after: e.args?.usedHeapSizeAfter as number | undefined }));
  tasks.forEach((t, turn) => {
    while (k < enters.length && enters[k][1] < t.t0) k++;
    let from = t.t0, now = -1; const push = (to: number) => { if (to > from) { if (now < 0) { while (x < kinds.length && kinds[x].t1 <= t.t0) x++; const c = kinds[x]; now = make('entry', c && c.t0 < t.t1 ? RENDER[c.name] || 'script' : 'browser task', from, -1, -1); } runs.push({ node: now, thread: 0, t0: from, t1: to, turn }); if (!firstRun.has(now)) firstRun.set(now, from); from = to; } };
    if (k < enters.length && enters[k][1] <= t.t1 && !nodesInput(enters[k][0]) && nodes[enters[k][0]].init <= t.t0) { now = enters[k][0]; } // what comes before the first step in its task is the start of that step, unless this task made the step
    for (; k < enters.length && enters[k][1] <= t.t1; k++) if (enters[k][0] !== now) { push(enters[k][1]); now = enters[k][0]; }
    push(t.t1);
  });
  function nodesInput(n: Id) { return !!p.nodes[n].input; }

  // Who made each step: the run that held that moment. Then the roots follow the makers.
  const at = (t: number) => { let a = 0, b = runs.length; while (a < b) { const m = (a + b) >> 1; if (runs[m].t0 <= t) a = m + 1; else b = m; } const r = runs[a - 1]; return r && r.t1 >= t ? a - 1 : -1; };
  const roots: Root[] = [{ kind: 'interaction', name: `load ${new URL(p.url).pathname}`, t0: start, t1: -1, first: -1, last: -1, failed: false, attrs: { url: p.url }, parent: -1 }];
  for (const r of p.roots) roots.push({ kind: r.job ? 'job' : 'interaction', name: r.name, t0: us(r.t0), t1: r.t1 === undefined ? -1 : us(r.t1), first: r.first, last: r.last ?? -1, failed: false, attrs: r.attrs ?? {}, parent: -1 });
  const firstInput = Math.min(...p.roots.map(r => us(r.t0)), us(p.loaded)); // what no known step made after this belongs to nobody
  nodes.slice(0, p.nodes.length).forEach((n, i) => { const own = p.roots.findIndex(r => r.first === i); if (own >= 0) { n.root = own + 1; if (p.nodes[i].input) return; } const r = at(n.init); if (r >= 0) { n.creator = runs[r].node; if (own < 0) n.root = nodes[n.creator].root; } if (n.root < 0 && n.init < firstInput) n.root = 0; });
  for (const n of nodes) if (n.root < 0 && n.init < firstInput) n.root = 0;
  // While the page loads, a task without a known step follows the response that came in since the last one, else the task before it.
  const came = net.filter(q => q.done).map(q => ({ t: ut(q.done!), url: q.url })).sort((a, b) => a.t - b.t); let c0 = 0, before = -1;
  for (const [i, r] of runs.entries()) {
    const n = nodes[r.node]; if (n.root !== 0) continue;
    if (n.kind === 'entry' && firstRun.get(r.node) === r.t0) {
      let got: typeof came[number] | undefined; while (c0 < came.length && came[c0].t <= r.t0) got = came[c0++];
      const from = before < 0 ? undefined : runs[before];
      nodes[r.node] = { ...n, kind: 'io', creator: from ? from.node : -1, init: from ? from.t1 : start, io: got ? { kind: 'net', detail: new URL(got.url).pathname, done: Math.max(got.t, from ? from.t1 : start) } : { kind: 'other', detail: 'the browser', done: r.t0 } };
    }
    before = i;
  }

  // An action ends with the frame that shows its last work. Load ends the same way, or at the page's load event if nothing ran after it.
  const paints = kinds.filter(e => e.name === 'Commit' || e.name === 'Paint'), last = new Map<Id, number>();
  runs.forEach((r, i) => { const o = nodes[r.node].root; if (o >= 0) last.set(o, i); });
  roots.forEach((r, i) => {
    const l = last.get(i); if (r.first < 0) r.first = runs.find(q => nodes[q.node].root === i)?.node ?? -1;
    if (r.t1 >= 0 || l === undefined) return;
    const e = runs[l], c = paints.find(q => q.t0 >= e.t0 && q.t1 <= e.t1 + 100_000), f = c ? at(c.t0) : -1;
    if (!c || f < 0 || f <= l) { r.last = e.node; r.t1 = e.t1; return; }
    const n = make('io', 'frame', e.t1, e.node, i, 'next frame'); nodes[n].io!.done = runs[f].t0; runs[f] = { ...runs[f], node: n }; r.last = n; r.t1 = runs[f].t1;
  });

  const samples: ProcessFile['samples'] = [], byId = new Map<number, any>(profile.nodes.map((n: any) => [n.id, n])), up = new Map<number, number>(), memo = new Map<number, Id>();
  for (const n of profile.nodes) for (const c of n.children ?? []) up.set(c, n.id);
  const path = (id: number) => { let s = memo.get(id); if (s !== undefined) return s; const l: Id[] = []; for (let q: number | undefined = id; q !== undefined; q = up.get(q)) { const f = byId.get(q).callFrame; if (f.functionName !== '(root)') l.unshift(frame(f.functionName, f.url, f.lineNumber + 1)); } memo.set(id, s = stackOf(l)); return s; };
  const drawn = kinds.filter(e => RENDER[e.name]); let ts = profile.startTime, d = 0;
  profile.samples.forEach((id: number, i: number) => {
    ts += profile.timeDeltas[i]; const len = profile.timeDeltas[i + 1] ?? 250, t = ut(ts + len), f = byId.get(id).callFrame.functionName;
    while (d < drawn.length && drawn[d].t1 < t - len) d++;
    if (len <= 0 || !during(t) || (f === '(idle)' && !(drawn[d] && drawn[d].t0 < t))) return;
    samples.push({ thread: 0, t, us: len, stack: /^\((program|idle)\)$/.test(f) && drawn[d] && drawn[d].t0 < t ? stackOf([frame(RENDER[drawn[d].name], '', 0)]) : path(id) });
  });
  const memory = events.filter(e => e.name === 'UpdateCounters' && e.pid === mark.pid && during(ut(e.ts)) && e.args?.data?.jsHeapSizeUsed).map(e => ({ thread: 0, t: ut(e.ts), rss: -1, heap: e.args.data.jsHeapSizeUsed as number, buffers: -1 }));
  const allocs: ProcessFile['allocs'] = [], walk = (n: any, over: Id[]) => { const f = n.callFrame, l = f.functionName === '(root)' ? over : [...over, frame(f.functionName, f.url, f.lineNumber + 1)]; if (n.selfSize && l.length) allocs.push({ stack: stackOf(l), bytes: n.selfSize }); for (const c of n.children) walk(c, l); }; walk(made, []);
  return { pid: mark.pid, argv: ['chrome', p.title || url], start, end: us(p.end), parents: {}, gaps: ['In a page, code after an `await` is put with the step that ended in the same task. IndexedDB, images and dynamic imports have no step of their own.'],
    threads: [{ name: 'page', pid: mark.pid, runtime: 'browser', loop: true }], roots, nodes, runs, resources: [], holds: [], pauses: kinds.filter(e => /GC$/.test(e.name)).map(e => ({ thread: 0, kind: 'gc' as const, t0: e.t0, t1: e.t1, detail: e.name === 'MajorGC' ? 'major' : 'minor', before: e.before, after: e.after })),
    spans: p.spans.map(s => ({ name: s.name, attrs: s.attrs, parent: -1, node: s.node, root: s.node < 0 ? 0 : nodes[s.node].root, t0: us(s.t0), t1: us(s.t1 < 0 ? p.end : s.t1) })), frames, stacks, samples, memory, allocs };
}
