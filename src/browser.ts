/** Records what a page does, in Chrome: `perfly why --url URL`. The steps come from record/browser.js, the tasks, rendering and GC from
 *  Chrome's trace, the functions from its sampling profiler, and the network times from the network service. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { placer, readNames, type Names, type Text } from './names.ts';
import type { ProcessFile, Node, Root, Frame, Id } from './recording.ts';

type Ev = { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; id?: string; args?: any };
type Taken = { /** One id for each document that the page showed. */ doc: string; origin: number; sync: number; end: number; /** When the load event was over. */ loaded: number; url: string; title: string; enters: [Id, number][]; rootOf: Id[]; spans: { name: string; attrs: Record<string, string | number>; node: Id; t0: number; t1: number }[];
  roots: { name: string; t0: number; t1?: number; first: Id; last?: Id; attrs?: Record<string, string | number>; job?: boolean }[]; nodes: { kind: Node['kind']; type: string; init: number; /** How many of `enters` came before it. */ after: number; at: string; delay?: number; io?: string; detail?: string; url?: string; body?: boolean; input?: boolean }[] };
/** What the recorder in a worker saw. It comes in parts. */
type Part = Pick<Taken, 'doc' | 'sync' | 'nodes' | 'enters'>;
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
    const sock = new WebSocket(ws), wait = new Map<number, [(v: any) => void, (e: Error) => void]>(), on = new Map<string, (p: any, session?: string) => void>(); let n = 0;
    await new Promise(r => sock.onopen = r);
    let gone = false; sock.onclose = () => { gone = true; for (const [, no] of wait.values()) no(new Error('Chrome was closed')); };
    sock.onmessage = e => { const m = JSON.parse(String(e.data)); if (!m.id) return on.get(m.method)?.(m.params, m.sessionId); const w = wait.get(m.id); wait.delete(m.id); if (m.error) w?.[1](new Error(m.error.message)); else w?.[0](m.result); };
    const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((ok, no) => { wait.set(++n, [ok, no]); sock.send(JSON.stringify({ id: n, method, params, sessionId })); });
    const { targetInfos } = await send('Target.getTargets'), { sessionId } = await send('Target.attachToTarget', { targetId: targetInfos.find((t: any) => t.type === 'page').targetId, flatten: true });
    const by = `${(await send('Browser.getVersion')).product} ${size.join('x')}${v.show ? ' --show' : ''}${v.slow ? ` --slow ${v.slow}` : ''}`;
    const cdp = (m: string, p: object = {}) => send(m, p, sessionId), sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    const js = async (expression: string) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`); return r.result.value; };
    const until = async (selector: string) => { for (const end = Date.now() + 30_000; !await js(`!!${seen(selector)}`).catch(() => false);) { if (Date.now() > end) throw new Error(`no visible element matched ${selector} in 30 s`); await sleep(30); } };

    // Each worker is held before its first line until it has the recorder. A worker of a worker too. Its functions and tasks come from the trace.
    const recorder = readFileSync(resolve(import.meta.dirname, '../record/browser.js'), 'utf8'), workers = new Set<string>(), parts = new Map<string, Part>();
    const watch = (s: string) => send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker' }] }, s);
    on.set('Target.attachedToTarget', p => {
      const s = p.sessionId; if (p.targetInfo.type !== 'worker') return void send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {});
      // These run in the order they are sent. A worker can end at any of them.
      const steps = [watch(s), send('Runtime.addBinding', { name: '__perflyLeft' }, s), send('Runtime.evaluate', { expression: recorder }, s), send('Runtime.runIfWaitingForDebugger', {}, s)];
      void Promise.all(steps).then(() => { if (!done.has(s)) workers.add(s); }, () => {});
    });
    const done = new Set<string>(); on.set('Target.detachedFromTarget', p => { done.add(p.sessionId); workers.delete(p.sessionId); });
    const net = new Map<string, Net>(), order: Net[] = []; let busy = 0, quiet = Date.now();
    on.set('Network.requestWillBeSent', p => { if (p.request.url.startsWith('blob:') && p.type === 'Script') return; /* the text of a worker: Chrome never says that it was read */ const x: Net = { url: p.request.url, at: p.timestamp * 1e6 }; net.set(p.requestId, x); order.push(x); if (p.type !== 'EventSource') busy++; else x.stream = true; quiet = Date.now(); });
    on.set('Network.responseReceived', p => { const x = net.get(p.requestId); if (x) x.response = p.timestamp * 1e6; });
    const over = (p: any) => { const x = net.get(p.requestId); if (x && !x.done) { x.done = p.timestamp * 1e6; if (!x.stream) busy--; quiet = Date.now(); } };
    on.set('Network.loadingFinished', over); on.set('Network.loadingFailed', over);
    /** Waits until the page has done all that the last action asked for: for 300 ms the page and every worker answer at once, no message came, no request is open and no short timer is to come.
     *  A thread at work cannot answer. A page that is never quiet, such as one that asks a server again and again, gets 15 s. While threads work, it gets 60 s. */
    const settle = async (): Promise<void> => {
      let still = Date.now(); const from = still, ask = (s: string) => send('Runtime.evaluate', { expression: '__perfly.ping()', returnByValue: true }, s).then(r => r.result.value as [number, number], () => [0, 0]);
      for (let worked = still, heard = -1; Date.now() - still < 300;) {
        const t = Date.now(), all = await Promise.all([sessionId, ...workers].map(ask)), now = Date.now(), n = all.reduce((s, a) => s + a[0], 0), slow = now - t > 40;
        if (slow) worked = now;
        if (slow || n !== heard || all.some(a => a[1]) || busy > 0 || now - quiet < 200) still = now;
        heard = n; if (now - from > (now - worked < 1000 ? 60_000 : 15_000)) { restless++; break; }
        await sleep(20);
      }
      const at = await js(`performance.timeOrigin+performance.now()`).catch(() => 0); if (at) quiets.push(at - (Date.now() - still));
    };
    let restless = 0; const quiets: number[] = [];

    const left = new Map<string, Taken>(); on.set('Runtime.bindingCalled', (p, s) => {
      if (p.name !== '__perflyLeft') return;
      const t = JSON.parse(p.payload); if (s === sessionId) return void left.set(t.doc, t);
      const had = parts.get(t.doc); if (had) { for (const x of t.nodes) had.nodes.push(x); for (const x of t.enters) had.enters.push(x); } else parts.set(t.doc, t);
    });
    await cdp('Page.enable'); await cdp('Network.enable'); await cdp('Runtime.enable'); await cdp('Runtime.addBinding', { name: '__perflyLeft' });
    if (!v.show) await cdp('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
    if (v.slow) await cdp('Emulation.setCPUThrottlingRate', { rate: v.slow });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: recorder }); await watch(sessionId);
    const events: Ev[] = []; on.set('Tracing.dataCollected', p => { for (const e of p.value) events.push(e); });
    await cdp('Profiler.enable'); await cdp('Profiler.setSamplingInterval', { interval: 250 }); await cdp('Profiler.start'); await cdp('HeapProfiler.startSampling', { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8', 'loading', 'disabled-by-default-v8.cpu_profiler', '__metadata'], excludedCategories: ['*'] } });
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
      await settle();
    }
    if (gone) throw new Error('the browser closed before its trace could be read. End the recording with Ctrl-C.');
    taken = await js('__perfly.take()') as Taken; left.set(taken.doc, taken);
    await Promise.all([...workers].map(s => send('Runtime.evaluate', { expression: '__perfly.flush()' }, s).catch(() => {})));
    const { profile } = await cdp('Profiler.stop'), made = (await cdp('HeapProfiler.stopSampling')).profile.head, end = new Promise(r => on.set('Tracing.tracingComplete', r));
    await send('Tracing.end'); await end;
    const texts = await js('__perfly.texts').catch(() => ({})) as Record<string, Text>, used = new Set<string>(); for (const n of [...profile.nodes, ...events.flatMap(e => e.name === 'ProfileChunk' ? e.args?.data?.cpuProfile?.nodes ?? [] : [])]) if (n.callFrame.url) used.add(n.callFrame.url);
    const { frameTree } = await cdp('Page.getFrameTree');
    const names = await readNames(used, texts, u => Promise.race([sleep(5000).then(() => undefined), (async () => {
      const { resource: r } = await cdp('Network.loadNetworkResource', { frameId: frameTree.frame.id, url: u, options: { disableCache: false, includeCredentials: true } }); if (!r.success || !r.stream || r.httpStatusCode >= 400) return undefined;
      const parts: Buffer[] = []; for (;;) { const x = await cdp('IO.read', { handle: r.stream, size: 1 << 20 }); parts.push(Buffer.from(x.data, x.base64Encoded ? 'base64' : 'utf8')); if (x.eof) break; } void cdp('IO.close', { handle: r.stream }).catch(() => {}); return Buffer.concat(parts).toString();
    })()]));
    for (const t of left.values()) if (/^(https?|file):/.test(t.url)) writeFileSync(join(v.out, `proc-page-${t.doc}.json`), JSON.stringify({ ...build(t, events, profile, order, v.url, made, { parts, quiets: v.show ? [] : quiets, restless, names }), by, settings: {} }));
    if (!gone) void send('Browser.close').catch(() => {});
  } finally { chrome.kill(); await new Promise(r => chrome.exitCode !== null || chrome.signalCode ? r(0) : chrome.once('exit', r)); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

const RENDER: Record<string, string> = { Layout: 'Layout', UpdateLayoutTree: 'Style', RecalculateStyles: 'Style', PrePaint: 'Paint', Paint: 'Paint', Layerize: 'Paint', Commit: 'Paint', ParseHTML: 'Parse HTML', EvaluateScript: '', FunctionCall: '', 'v8.compile': 'Compile', 'v8.compileModule': 'Compile' };

export function build(p: Taken, events: Ev[], profile: any, net: Net[], url: string, made: any, more: { parts: Map<string, Part>; /** When all was done after each action, since the Unix epoch. */ quiets: number[]; restless: number; names?: Names } = { parts: new Map(), quiets: [], restless: 0 }): ProcessFile {
  // Two clocks: performance.now() in the page, and Chrome's own, which the trace, the profiler and the network share. The last mark is in both.
  const mark = events.filter(e => e.name === `perfly-sync-${p.doc}`).at(-1); if (!mark) throw new Error('the trace has no clock mark');
  const shift = p.origin * 1000 + p.sync * 1000 - mark.ts, us = (ms: number) => Math.round((p.origin + ms) * 1000), ut = (ts: number) => Math.round(ts + shift);
  const start = us(0), during = (t: number) => t >= start && t <= us(p.end); net = net.filter(q => during(ut(q.at)));
  if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify({ p, events, profile, net, url, made, more: { ...more, parts: [...more.parts] } }));
  // The threads: the page, then each worker that did something while this document was there.
  const byTid = new Map<number, Ev[]>(); for (const e of events) if (e.pid === mark.pid && during(ut(e.ts))) (byTid.get(e.tid) ?? byTid.set(e.tid, []).get(e.tid)!).push(e);
  const dedicated = new Set(events.filter(e => e.name === 'thread_name' && e.pid === mark.pid && /^DedicatedWorker/.test(e.args?.name)).map(e => e.tid));
  const lanes = [mark.tid, ...[...byTid.keys()].filter(t => dedicated.has(t) && t !== mark.tid && byTid.get(t)!.some(e => /RunTask$/.test(e.name))).sort((a, b) => byTid.get(a)![0].ts - byTid.get(b)![0].ts)].map(tid => {
    const all = byTid.get(tid) ?? [], X = all.filter(e => e.ph === 'X').sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0)); let over = 0;
    return { tid, all, X, tasks: X.filter(e => /RunTask$/.test(e.name)).map(e => ({ t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)) })).filter(t => t.t1 > over && (over = t.t1)) }; // Chrome writes a task inside a task: keep the outer one
  });
  const laneOf = new Map(lanes.map((l, i) => [l.tid, i])), main = lanes[0].X;
  const frames: Frame[] = [], stacks: Id[][] = [], fid = new Map<string, Id>(), sid = new Map<string, Id>(), here = new URL(url).origin;
  const place = placer(more.names);
  const frame = (name0: string, file0: string, line0: number, col: number, kind?: Frame['kind']) => { const { name, file, line } = place(name0, file0, line0, col), f = file.replace(here, '').replace(/\?.*$/, '') || '', g = f.endsWith('/') ? `${f}(page)` : f, k = `${name}\t${g}\t${line}`; let i = fid.get(k); if (i === undefined) fid.set(k, i = frames.push({ name: name || '(anonymous)', file: g, line, kind: kind ?? (!file ? 'sys' : /node_modules|\/deps\/|^chrome-extension|rolldown\/runtime|vite\/(preload|modulepreload)|^webpack\//.test(file) ? 'lib' : 'own') }) - 1); return i; };
  const stackOf = (l: Id[]) => { const k = l.join(); let s = sid.get(k); if (s === undefined) sid.set(k, s = stacks.push(l) - 1); return s; };
  const parse = (t: string) => { const l: Id[] = []; for (const x of String(t).split('\n')) { const m = /^\s+at (?:(?:async )?(.*?) \()?((?:https?|file|blob):.+?):(\d+):(\d+)\)?$/.exec(x); if (m) l.unshift(frame(m[1] ?? '', m[2], +m[3], +m[4])); } return l.length ? stackOf(l) : -1; };

  // The steps of a worker have the clock of that worker. Its own mark is in the trace too.
  const parts = lanes.map(l => l.all.find(e => e.name.startsWith('perfly-sync-') && more.parts.has(e.name.slice(12)))).map(e => e && { ts: e.ts, ...more.parts.get(e.name.slice(12))! });
  // Each start of a step has a stamp in the trace with the exact time. A step was made between two of them.
  const seenBy = lanes.map((l, i) => {
    const q = i ? parts[i] : { ...p, ts: mark.ts }; if (!q) return { nodes: [], inits: [], enters: [] as [Id, number][] };
    const zero = ut(q.ts), us = (ms: number) => Math.round(zero + (ms - q.sync) * 1000), stamps = l.all.filter(e => e.name === 'TimeStamp' && e.args?.data?.message === `perfly-${q.doc}`).map(e => ut(e.ts)).sort((a, b) => a - b);
    return { nodes: q.nodes, inits: q.nodes.map(n => Math.min(stamps[n.after] ?? Infinity, Math.max(stamps[n.after - 1] ?? 0, us(n.init)))), enters: q.enters.map(([n, t], k) => [n, stamps[k] ?? us(t)] as [Id, number]) };
  });
  const base: number[] = []; let many = 0; for (const s of seenBy) { base.push(many); many += s.nodes.length; }
  const steps = seenBy.flatMap(s => s.nodes.map((n, i) => ({ n, init: s.inits[i] })));

  const nodes: Node[] = steps.map(({ n, init }) => ({ kind: n.kind, type: n.type, init, creator: -1, trigger: -1, root: -1, stack: n.input ? -1 : parse(n.at), settled: -1, settler: -1, delay: n.delay === undefined ? -1 : Math.round(n.delay * 1000), ...(n.io ? { io: { kind: n.io as 'net', detail: n.detail ?? '' } } : {}) }));
  const make = (kind: Node['kind'], type: string, init: number, creator: Id, root: Id, detail?: string) => nodes.push({ kind, type, init, creator, trigger: -1, root, stack: -1, settled: -1, settler: -1, delay: -1, ...(detail ? { io: { kind: 'other' as const, detail } } : {}) }) - 1;
  const seen = new Map<string, Net[]>(); for (const x of net) (seen.get(x.url) ?? seen.set(x.url, []).get(x.url)!).push(x);
  const used = new Map<string, Net>(); // a body belongs to the last request that was matched for its address
  p.nodes.forEach((n, i) => { if (!n.url) return; const x = n.body ? used.get(n.url) : seen.get(n.url)?.shift(); if (!x) return; used.set(n.url, x); const t = n.body || n.type === 'XMLHttpRequest' ? x.done : x.response; if (t) nodes[i].io!.done = Math.max(nodes[i].init, ut(t)); });

  // A message between two threads is one step: it begins where it was sent, and runs where it came. Chrome gives both ends the same id.
  type Post = { node: Id; lane: number; t: number; heard: number };
  const posts = new Map<string, Post>(), heardBy: [Id, number][][] = lanes.map(() => []);
  lanes.forEach((l, i) => {
    // The recorder has the line of the call for a message from the page. Both lists are in the order of the calls.
    const known = i ? [] : p.nodes.flatMap((n, j) => n.type === 'Worker' ? [j] : []); let k = 0;
    for (const e of l.all.filter(e => e.name === 'SchedulePostMessage' && e.args?.data?.traceId).sort((a, b) => a.ts - b.ts)) {
      const t = ut(e.ts); while (k < known.length && nodes[known[k]].init < t - 1000) k++;
      const own = k < known.length && nodes[known[k]].init < t + 1000 ? known[k++] : -1;
      if (own >= 0) nodes[own] = { ...nodes[own], type: 'message', init: t, io: { ...nodes[own].io!, done: t } };
      posts.set(e.args.data.traceId, { node: own >= 0 ? own : make('io', 'message', t, -1, -1, i ? 'answer of a worker' : 'worker'), lane: i, t, heard: -1 }); nodes[posts.get(e.args.data.traceId)!.node].io!.done = t;
    }
  });
  lanes.forEach((l, i) => { for (const e of l.X) { const q = e.name === 'HandlePostMessage' ? posts.get(e.args?.data?.traceId) : undefined; if (q) { q.heard = i; heardBy[i].push([q.node, ut(e.ts)]); } } });

  // A run is the part of one task from the start of one step to the start of the next. A task with no known step is an entry.
  // In a worker, code with no known step goes on from the step before it, such as after an `await` of a call that the recorder does not know.
  const runs: ProcessFile['runs'] = [], firstRun = new Map<Id, number>(), SCRIPT = /^(FunctionCall|EvaluateScript|EventDispatch|TimerFire|FireAnimationFrame|FireIdleCallback|HandlePostMessage|RunMicrotasks|v8\.run|v8\.callFunction|v8\.evaluateModule)$/, OURS = -2;
  const drew = lanes.map(l => l.X.filter(e => RENDER[e.name] !== undefined || e.name === 'MajorGC' || e.name === 'MinorGC').map(e => ({ name: e.name, t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)), before: e.args?.usedHeapSizeBefore as number | undefined, after: e.args?.usedHeapSizeAfter as number | undefined }))), kinds = drew[0];
  const input = (n: Id) => n >= 0 && n < p.nodes.length && !!p.nodes[n].input, starts: number[] = [];
  lanes.forEach((l, thread) => {
    starts.push(runs.length); const kinds = drew[thread], js = l.X.filter(e => SCRIPT.test(e.name)).map(e => ({ t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)) }));
    const enters = [...seenBy[thread].enters.map(([n, t]) => [n < 0 ? OURS : n + base[thread], t] as [Id, number]).filter(([n]) => n < 0 || nodes[n].type !== 'message'), ...heardBy[thread]].sort((a, b) => a[1] - b[1]);
    let k = 0, x = 0, y = 0, step: ProcessFile['runs'][number] | undefined; // the last run of a step, and not of a small task of the browser
    l.tasks.forEach((t, turn) => {
      const here: [Id, number][] = []; while (k < enters.length && enters[k][1] < t.t0) k++; for (; k < enters.length && enters[k][1] <= t.t1; k++) here.push(enters[k]);
      let from = t.t0, now = -1; const push = (to: number) => {
        if (to <= from) return;
        if (now === OURS) { from = to; return; } // perfly asked if the thread is free
        if (now < 0) {
          while (x < kinds.length && kinds[x].t1 <= t.t0) x++; const c = kinds[x], before = step;
          while (y < js.length && js[y].t1 <= from) y++;
          const gc = c && /GC$/.test(c.name) && c.t0 < to && (c.t1 - c.t0) * 2 > to - from;
          now = thread && before && !gc && ((y < js.length && js[y].t0 < to) || to - from >= 1000) ? make('io', 'browser', before.t1, before.node, -1, 'the browser') : make('entry', c && c.t0 < t.t1 ? RENDER[c.name] || 'script' : thread && runs.length === starts[thread] ? 'worker start' : 'browser task', from, -1, -1);
          if (nodes[now].io) nodes[now].io!.done = from;
        }
        runs.push({ node: now, thread, t0: from, t1: to, turn }); if (nodes[now].kind !== 'entry' || !step) step = runs[runs.length - 1]; if (!firstRun.has(now)) firstRun.set(now, from); from = to;
      };
      if (here.length && !input(here[0][0]) && (here[0][0] === OURS || nodes[here[0][0]].init <= t.t0)) now = here[0][0]; // what comes before the first step in its task is the start of that step, unless this task made the step
      for (const [n, at] of here) if (n !== now) { push(at); now = n; }
      push(t.t1);
    });
  });
  starts.push(runs.length);

  // Who made each step: the run that held that moment on its thread. Then the roots follow the makers.
  const at = (t: number, lane = 0) => { let a = starts[lane], b = starts[lane + 1]; while (a < b) { const m = (a + b) >> 1; if (runs[m].t0 <= t) a = m + 1; else b = m; } const r = a > starts[lane] ? runs[a - 1] : undefined; return r && r.t1 >= t ? a - 1 : -1; };
  const roots: Root[] = [{ kind: 'interaction', name: `load ${new URL(p.url).pathname}`, t0: start, t1: -1, first: -1, last: -1, failed: false, attrs: { url: p.url }, parent: -1 }];
  for (const r of p.roots) roots.push({ kind: r.job ? 'job' : 'interaction', name: r.name, t0: us(r.t0), t1: r.t1 === undefined ? -1 : us(r.t1), first: r.first, last: r.last ?? -1, failed: false, attrs: r.attrs ?? {}, parent: -1 });
  const still = more.quiets.map(ms => Math.round(ms * 1000));
  const firstInput = Math.min(...p.roots.map(r => us(r.t0)), still.find(q => q >= start) ?? us(p.loaded)); // what no known step made after this belongs to nobody
  p.roots.forEach((r, i) => { nodes[r.first].root = i + 1; });
  const madeBy = (n: Id, lane: number) => { if (input(n)) return; const r = at(nodes[n].init, lane); if (r >= 0 && runs[r].node !== n) nodes[n].creator = runs[r].node; };
  seenBy.forEach((s, lane) => s.nodes.forEach((_, i) => madeBy(base[lane] + i, lane)));
  for (const q of posts.values()) madeBy(q.node, q.lane);
  // What a worker did before its first message is for the one who sent that.
  lanes.forEach((_, lane) => { if (!lane || !heardBy[lane].length) return; const by = heardBy[lane][0][0]; for (let i = starts[lane]; i < starts[lane + 1] && runs[i].node !== by; i++) if (nodes[runs[i].node].creator < 0) nodes[runs[i].node].creator = nodes[by].creator; });
  for (let n = 0; n < nodes.length; n++) { // the maker of a step is older than the step, but its number can be higher
    const way: Id[] = []; let m = n; while (m >= 0 && nodes[m].root < 0 && way.length <= nodes.length) { way.push(m); m = nodes[m].creator; }
    const root = m >= 0 ? nodes[m].root : way.length && nodes[way.at(-1)!].init < firstInput ? 0 : -1; if (root >= 0) for (const w of way) nodes[w].root = root;
  }
  // While the page loads, a task without a known step follows the response that came in since the last one, else the task before it.
  const came = net.filter(q => q.done).map(q => ({ t: ut(q.done!), url: q.url })).sort((a, b) => a.t - b.t); let c0 = 0, before = -1;
  for (let i = 0; i < starts[1]; i++) {
    const r = runs[i], n = nodes[r.node]; if (n.root !== 0) continue;
    if (n.kind === 'entry' && firstRun.get(r.node) === r.t0) {
      let got: typeof came[number] | undefined; while (c0 < came.length && came[c0].t <= r.t0) got = came[c0++];
      const from = before < 0 ? undefined : runs[before];
      nodes[r.node] = { ...n, kind: 'io', creator: from ? from.node : -1, init: from ? from.t1 : start, io: got ? { kind: 'net', detail: new URL(got.url).pathname, done: Math.max(got.t, from ? from.t1 : start) } : { kind: 'other', detail: 'the browser', done: r.t0 } };
    }
    before = i;
  }

  // An action ends with the frame that shows its last work, on any thread. Load ends the same way, or at the page's load event if nothing ran after it.
  // What comes after all was quiet, such as a timer that hides a message, is not part of the wait.
  const paints = kinds.filter(e => e.name === 'Commit' || e.name === 'Paint'), last = new Map<Id, number>(), until = roots.map(r => still.find(q => q >= r.t0) ?? Infinity);
  runs.forEach((r, i) => { const o = nodes[r.node].root; if (o >= 0 && r.t0 <= until[o] && !(runs[last.get(o)!]?.t1 > r.t1)) last.set(o, i); });
  roots.forEach((r, i) => {
    const l = last.get(i); if (r.first < 0) r.first = runs.find(q => nodes[q.node].root === i)?.node ?? -1;
    if (r.t1 >= 0 || l === undefined) return;
    const e = runs[l], c = e.thread ? undefined : paints.find(q => q.t0 >= e.t0 && q.t1 <= e.t1 + 100_000), f = c ? at(c.t0) : -1;
    if (!c || f < 0 || f <= l) { r.last = e.node; r.t1 = e.t1; return; }
    const n = make('io', 'frame', e.t1, e.node, i, 'next frame'); nodes[n].io!.done = runs[f].t0; runs[f] = { ...runs[f], node: n }; r.last = n; r.t1 = runs[f].t1;
  });

  const samples: ProcessFile['samples'] = [], byId = new Map<number, any>(profile.nodes.map((n: any) => [n.id, n])), up = new Map<number, number>(), memo = new Map<number, Id>();
  for (const n of profile.nodes) for (const c of n.children ?? []) up.set(c, n.id);
  const path = (id: number) => { let s = memo.get(id); if (s !== undefined) return s; const l: Id[] = []; for (let q: number | undefined = id; q !== undefined; q = up.get(q)) { const f = byId.get(q).callFrame; if (f.functionName !== '(root)') l.unshift(frame(f.functionName, f.url, f.lineNumber + 1, f.columnNumber + 1)); } memo.set(id, s = stackOf(l)); return s; };
  const drawn = kinds.filter(e => RENDER[e.name]); let ts = profile.startTime, d = 0;
  profile.samples.forEach((id: number, i: number) => {
    ts += profile.timeDeltas[i]; const len = profile.timeDeltas[i + 1] ?? 250, t = ut(ts + len), f = byId.get(id).callFrame.functionName;
    while (d < drawn.length && drawn[d].t1 < t - len) d++;
    if (len <= 0 || !during(t) || (f === '(idle)' && !(drawn[d] && drawn[d].t0 < t))) return;
    samples.push({ thread: 0, t, us: len, stack: /^\((program|idle)\)$/.test(f) && drawn[d] && drawn[d].t0 < t ? stackOf([frame(RENDER[drawn[d].name], '', 0, 0)]) : path(id) });
  });
  // The functions of the workers, from the trace: it has them also for a worker that was stopped.
  const tree = new Map<number, Map<number, { f: { functionName: string; url?: string; lineNumber?: number; columnNumber?: number }; up?: number; stack?: Id }>>(), marks = new Map<number, { t: number; id: number }[]>(), begun = new Map<number, number>(), of = new Map<string, number>(); // a sampler has a thread of its own, so the id says whose samples they are
  for (const e of events.filter(e => e.pid === mark.pid && (e.name === 'Profile' || e.name === 'ProfileChunk')).sort((a, b) => +(b.name === 'Profile') - +(a.name === 'Profile') || a.ts - b.ts)) {
    const d = e.args?.data; if (e.name === 'Profile') of.set(e.id!, e.tid); const lane = of.get(e.id!)!; if (!laneOf.get(lane)) continue; // the page has its own
    if (e.name === 'Profile') { begun.set(lane, d.startTime); tree.set(lane, new Map()); marks.set(lane, []); continue; }
    const T = tree.get(lane), M = marks.get(lane); if (!T || !M) continue;
    for (const n of d.cpuProfile?.nodes ?? []) T.set(n.id, { f: n.callFrame, up: n.parent });
    (d.cpuProfile?.samples ?? []).forEach((id: number, i: number) => { const t = begun.get(lane)! + d.timeDeltas[i]; begun.set(lane, t); M.push({ t, id }); });
  }
  for (const [tid, M] of marks) {
    const T = tree.get(tid)!, thread = laneOf.get(tid)!; M.sort((a, b) => a.t - b.t);
    const way = (id: number): Id => { const n = T.get(id); if (!n) return -1; if (n.stack !== undefined) return n.stack; const l: Id[] = []; for (let q: number | undefined = id; q !== undefined; q = T.get(q)?.up) { const f = T.get(q)?.f; if (f && f.functionName !== '(root)') l.unshift(frame(f.functionName, f.url ?? '', (f.lineNumber ?? -1) + 1, (f.columnNumber ?? -1) + 1)); } return n.stack = stackOf(l); };
    M.forEach(({ t, id }, i) => { const next = M[i + 1]?.t ?? t + 250, end = ut(next); if (next > t && during(end) && T.get(id)?.f.functionName !== '(idle)') { const stack = way(id); if (stack >= 0) samples.push({ thread, t: end, us: next - t, stack }); } });
  }
  const memory = events.filter(e => e.name === 'UpdateCounters' && e.tid === mark.tid && e.pid === mark.pid && during(ut(e.ts)) && e.args?.data?.jsHeapSizeUsed).map(e => ({ thread: 0, t: ut(e.ts), rss: -1, heap: e.args.data.jsHeapSizeUsed as number, buffers: -1 }));
  const allocs: ProcessFile['allocs'] = [], walk = (n: any, over: Id[]) => { const f = n.callFrame, l = f.functionName === '(root)' ? over : [...over, frame(f.functionName, f.url, f.lineNumber + 1, f.columnNumber + 1)]; if (n.selfSize && l.length) allocs.push({ stack: stackOf(l), bytes: n.selfSize }); for (const c of n.children) walk(c, l); }; walk(made, []);
  const gaps = ['In a page, code after an `await` is put with the step that ended in the same task. IndexedDB, images in the HTML and dynamic imports have no step of their own.'];
  if (lanes.length > 1) gaps.push('In a worker, code that no known step began is put with the step before it. What a worker allocates is not recorded.');
  if (more.restless) gaps.push(`The page was not quiet after ${more.restless} of ${more.quiets.length} actions, and perfly went on. Work that came later is not in the time of the action.`);
  return { pid: mark.pid, argv: ['chrome', p.title || url], start, end: us(p.end), parents: {}, gaps,
    threads: lanes.map((_, i) => ({ name: i ? `worker ${i}` : 'page', pid: mark.pid, runtime: 'browser', loop: true })), roots, nodes, runs, resources: [], holds: [], pauses: drew.flatMap((l, thread) => l.filter(e => /GC$/.test(e.name)).map(e => ({ thread, kind: 'gc' as const, t0: e.t0, t1: e.t1, detail: e.name === 'MajorGC' ? 'major' : 'minor', before: e.before, after: e.after }))),
    spans: p.spans.map(s => ({ name: s.name, attrs: s.attrs, parent: -1, node: s.node, root: s.node < 0 ? 0 : nodes[s.node].root, t0: us(s.t0), t1: us(s.t1 < 0 ? p.end : s.t1) })), frames, stacks, samples, memory, allocs };
}
