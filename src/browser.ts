/** Records what a page does, in Chrome: `perfly why --url URL`. The steps, tasks, rendering and GC come from Chrome's trace
 *  (src/steps.ts), what a person did from record/browser.js, the functions from its sampling profiler, and the network times from the network service. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { act, seen, type Step } from './drive.ts';
import { placer, readNames, type Names, type Text } from './names.ts';
import { RENDER, steps, type Ev, type Net } from './steps.ts';
import type { ProcessFile, Frame, Id } from './recording.ts';

type Taken = { /** One id for each document that the page showed. */ doc: string; origin: number; sync: number; end: number; /** When the load event was over. */ loaded: number; url: string; title: string; texts: Record<string, Text> };

export type Visit = { out: string; url: string; /** What to do, one after another. */ steps: Step[]; /** Wait for this selector before the first step. */ ready?: string; size?: string; slow?: number; /** Show the browser, and record until its window closes. */ show?: boolean };

export function chromePath(show?: boolean) {
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  const shells = existsSync(cache) ? readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]).flatMap(d => readdirSync(join(cache, d)).map(x => join(cache, d, x, 'chrome-headless-shell'))) : [];
  const found = [process.env.CHROME, ...(show ? [] : shells), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
  if (!found) throw new Error('no Chrome found. Set CHROME to its path.');
  return found;
}

export async function visit(v: Visit): Promise<void> {
  mkdirSync(v.out, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), 'perfly-chrome-')), size = (v.size ?? '1480x900').split('x').map(Number), env = { ...process.env }; delete env.NODE_OPTIONS;
  const chrome = spawn(chromePath(v.show), [...(v.show ? [] : ['--headless']), '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', `--window-size=${size}`, 'about:blank'], { env, stdio: ['ignore', 'ignore', 'pipe'], detached: v.show /* a terminal sends Ctrl-C to all of its group, and Chrome must stay until its trace is read */ });
  // Without this, Chrome goes on after perfly. Each call to it then fails. With --show, the first Ctrl-C ends the recording and keeps it, also while the page loads.
  let asked = false; const stop = (s: NodeJS.Signals) => { if (v.show && s === 'SIGINT' && !asked) asked = true; else chrome.kill(); }; const ends = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const; for (const s of ends) process.on(s, stop);
  try {
    const ws = await new Promise<string>((ok, no) => { let t = ''; chrome.stderr!.on('data', d => { const m = /ws:\/\/\S+/.exec(t += d); if (m) ok(m[0]); }); chrome.once('exit', () => no(new Error('Chrome did not start: ' + t.slice(-300)))); chrome.once('error', no); });
    const sock = new WebSocket(ws), wait = new Map<number, [(v: any) => void, (e: Error) => void, string | undefined]>(), on = new Map<string, (p: any, session?: string) => void>(); let n = 0;
    await new Promise(r => sock.onopen = r);
    let gone = false; sock.onclose = () => { gone = true; for (const [, no] of wait.values()) no(new Error('Chrome was closed')); };
    sock.onmessage = e => { const m = JSON.parse(String(e.data)); if (!m.id) return on.get(m.method)?.(m.params, m.sessionId); const w = wait.get(m.id); wait.delete(m.id); if (m.error) w?.[1](new Error(m.error.message)); else w?.[0](m.result); };
    const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((ok, no) => { if (gone) return no(new Error('Chrome was closed')); wait.set(++n, [ok, no, sessionId]); sock.send(JSON.stringify({ id: n, method, params, sessionId })); });
    const { targetInfos } = await send('Target.getTargets'), { sessionId } = await send('Target.attachToTarget', { targetId: targetInfos.find((t: any) => t.type === 'page').targetId, flatten: true });
    const by = `${(await send('Browser.getVersion')).product} ${size.join('x')}${v.show ? ' --show' : ''}${v.slow ? ` --slow ${v.slow}` : ''}`;
    const cdp = (m: string, p: object = {}) => send(m, p, sessionId), sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    const js = async (expression: string) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`); return r.result.value; };
    const until = async (selector: string, hidden = false) => { for (const end = Date.now() + 30_000; !await js(hidden ? `!!document.querySelector(${JSON.stringify(selector)})` : `!!${seen(selector)}`).catch(() => false);) { if (gone) throw new Error('Chrome was closed'); if (asked && !hidden && selector === v.ready) return; if (Date.now() > end) throw new Error(`no ${hidden ? '' : 'visible '}element matched ${selector} in 30 s`); await sleep(30); } };

    // No code of perfly runs in a worker. It is held before its first line only until Chrome follows its promises.
    const recorder = readFileSync(resolve(import.meta.dirname, '../record/browser.js'), 'utf8'), workers = new Set<string>();
    // Without this, Chrome does not say which `await` goes on where. It costs about 4 us for each.
    const follow = (s: string) => [send('Runtime.enable', {}, s), send('Network.enable', {}, s), send('Runtime.setAsyncCallStackDepth', { maxDepth: 1 }, s), send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker' }] }, s)];
    on.set('Target.attachedToTarget', p => {
      const s = p.sessionId; if (p.targetInfo.type !== 'worker') return void send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {});
      // These run in the order they are sent. A worker can end at any of them.
      void Promise.all([...follow(s), send('Runtime.runIfWaitingForDebugger', {}, s)]).then(() => { if (!done.has(s)) workers.add(s); }, () => {});
    });
    const done = new Set<string>(); on.set('Target.detachedFromTarget', p => { done.add(p.sessionId); workers.delete(p.sessionId); for (const [k, x] of net) if (k.startsWith(`${p.sessionId} `) && !x.done && !x.stream) { x.done = x.at; busy--; } for (const [k, [, no, s]] of wait) if (s === p.sessionId) { wait.delete(k); no(new Error('the worker ended')); } }); // Chrome does not answer for a worker that was stopped
    const net = new Map<string, Net>(), order: Net[] = [], ask = (p: any, s?: string) => `${s} ${p.requestId}`; let busy = 0, quiet = Date.now();
    on.set('Network.requestWillBeSent', (p, s) => { if (p.request.url.startsWith('blob:') && p.type === 'Script') return; /* the text of a worker: Chrome never says that it was read */ const x: Net = { id: p.requestId, url: p.request.url, method: p.request.method, at: p.timestamp * 1e6 }; const was = net.get(ask(p, s)); if (was && !was.done && !was.stream) busy--; /* the server sent it on to another address */ net.set(ask(p, s), x); order.push(x); if (p.type !== 'EventSource') busy++; else x.stream = true; quiet = Date.now(); });
    on.set('Network.responseReceived', (p, s) => { const x = net.get(ask(p, s)); if (x) x.response = p.timestamp * 1e6; });
    const over = (p: any, s?: string) => { const x = net.get(ask(p, s)); if (x && !x.done) { x.done = p.timestamp * 1e6; if (!x.stream) busy--; quiet = Date.now(); } };
    on.set('Network.loadingFinished', over); on.set('Network.loadingFailed', over);
    /** Waits until the page has done all that the last action asked for: for 300 ms the page and every worker answer at once, no message came, no request is open and no short timer is to come.
     *  A thread at work cannot answer. A page that is never quiet, such as one that asks a server again and again, gets 15 s. While threads work, it gets 60 s. */
    const settle = async (): Promise<void> => {
      let still = Date.now(); const from = still, ask = (s: string) => send('Runtime.evaluate', { expression: `globalThis.__perfly?.ping()??(console.timeStamp('perfly - ?'),[0,0])`, returnByValue: true }, s).then(r => r.result.value as [number, number], () => [0, 0]);
      for (let worked = still, heard = -1, calm = true; Date.now() - still < 300;) {
        const t = Date.now(), all = await Promise.all([sessionId, ...workers].map(ask)), now = Date.now(), n = all.reduce((s, a) => s + a[0], 0), slow = now - t > 40;
        if (slow) worked = now;
        if (slow || n !== heard || all.some(a => a[1]) || busy > 0 || now - quiet < 200) { still = now; calm = false; } else if (!calm) { still = now; calm = true; } // what it waited for ended after the last question
        heard = n; if (now - from > (now - worked < 1000 ? 60_000 : 15_000)) { restless++; break; }
        await sleep(20);
      }
      const at = await js(`performance.timeOrigin+performance.now()`).catch(() => 0); if (at) quiets.push(at - (Date.now() - still));
    };
    let restless = 0; const quiets: number[] = [];

    const left = new Map<string, Taken>(); on.set('Runtime.bindingCalled', p => { if (p.name === '__perflyLeft') { const t = JSON.parse(p.payload) as Taken; left.set(t.doc, t); } });
    // The page stops while a dialog is open. It can ask to delete something, so the answer is no until a step says yes.
    let yes = false, refused = 0; if (!v.show) on.set('Page.javascriptDialogOpening', p => { const accept = yes || p.type === 'alert'; if (!accept) refused++; void cdp('Page.handleJavaScriptDialog', { accept }).catch(() => {}); });
    await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Runtime.addBinding', { name: '__perflyLeft' });
    if (!v.show) await cdp('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
    if (v.slow) await cdp('Emulation.setCPUThrottlingRate', { rate: v.slow });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: recorder }); await Promise.all(follow(sessionId));
    const events: Ev[] = []; on.set('Tracing.dataCollected', p => { for (const e of p.value) events.push(e); });
    await cdp('HeapProfiler.startSampling', { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8', 'loading', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.inspector', 'disabled-by-default-devtools.timeline.stack', '__metadata'], excludedCategories: ['*'] } });
    const nav = await cdp('Page.navigate', { url: v.url }); if (nav.errorText) throw new Error(`${v.url}: ${nav.errorText}`);
    for (const end = Date.now() + 30_000; !await js(`location.href!=='about:blank'&&document.readyState==='complete'`).catch(() => false);) { if (gone) throw new Error('Chrome was closed'); if (asked) break; if (Date.now() > end) throw new Error('the page did not load in 30 s'); await sleep(30); }
    if (v.ready) await until(v.ready);
    if (!v.show) await settle(); // a person says when it is done

    let taken: Taken | undefined;
    if (v.show) { console.error('Use the page. Close the window or press Ctrl-C when you are done.'); while (!asked && !gone) { await sleep(400); try { taken = await js('__perfly.take()'); } catch { if (gone) break; } } }
    for (const x of v.steps) {
      if (x.do === 'answer') { yes = x.at === 'yes'; continue; }
      try { if (x.do === 'upload') await until(x.at, true); else if (x.do !== 'press') await until(x.at); } catch (e) { console.error(`perfly: ${(e as Error).message}. The recording ends here.`); break; }
      if (x.do !== 'wait') await act(x, cdp, js);
      await settle();
    }
    if (gone) throw new Error('the browser closed before its trace could be read. End the recording with Ctrl-C.');
    taken = await js('__perfly.take()') as Taken; left.set(taken.doc, taken);
    const made = (await cdp('HeapProfiler.stopSampling')).profile.head, end = new Promise(r => on.set('Tracing.tracingComplete', r));
    await send('Tracing.end'); await end;
    const texts = Object.assign({}, ...[...left.values()].map(t => t.texts)) as Record<string, Text>, used = new Set<string>(); for (const n of events.flatMap(e => e.name === 'ProfileChunk' ? e.args?.data?.cpuProfile?.nodes ?? [] : [])) if (n.callFrame.url) used.add(n.callFrame.url);
    const { frameTree } = await cdp('Page.getFrameTree');
    // Chrome knows which map each script names. To ask the server for the script again would put a request in its recording.
    const maps = new Map<string, string>(); on.set('Debugger.scriptParsed', (p, s) => { if (s === sessionId) maps.set(p.url, p.sourceMapURL); }); await cdp('Debugger.enable'); await cdp('Debugger.setSkipAllPauses', { skip: true }); for (const t of left.values()) if (!maps.has(t.url)) maps.set(t.url, '');
    for (const [u, t] of Object.entries(texts)) maps.set(u, t.map ?? '');
    const names = await readNames(used, texts, maps, u => Promise.race([sleep(5000).then(() => undefined), (async () => {
      const { resource: r } = await cdp('Network.loadNetworkResource', { frameId: frameTree.frame.id, url: u, options: { disableCache: false, includeCredentials: true } }); if (!r.success || !r.stream || r.httpStatusCode >= 400) return undefined;
      const parts: Buffer[] = []; for (;;) { const x = await cdp('IO.read', { handle: r.stream, size: 1 << 20 }); parts.push(Buffer.from(x.data, x.base64Encoded ? 'base64' : 'utf8')); if (x.eof) break; } void cdp('IO.close', { handle: r.stream }).catch(() => {}); return Buffer.concat(parts).toString();
    })()]));
    for (const t of left.values()) if (/^(https?|file):/.test(t.url)) writeFileSync(join(v.out, `proc-page-${t.doc}.json`), JSON.stringify({ ...build(t, events, order, v.url, made, { quiets: v.show ? [] : quiets, restless, refused, names }), by, settings: {} }));
    if (!gone) void send('Browser.close').catch(() => {});
  } finally { for (const s of ends) process.off(s, stop); chrome.kill(); await new Promise(r => chrome.exitCode !== null || chrome.signalCode ? r(0) : chrome.once('exit', r)); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

export function build(p: Taken, events: Ev[], net: Net[], url: string, made: any, more: { /** When all was done after each action, since the Unix epoch. */ quiets: number[]; restless: number; /** How many questions of the page got a no. */ refused?: number; names?: Names } = { quiets: [], restless: 0 }): ProcessFile {
  // Two clocks: performance.now() in the page, and Chrome's own, which the trace, the profiler and the network share. The last mark is in both.
  const mark = events.filter(e => e.name === `perfly-sync-${p.doc}`).at(-1); if (!mark) throw new Error('the trace has no clock mark');
  const shift = p.origin * 1000 + p.sync * 1000 - mark.ts, us = (ms: number) => Math.round((p.origin + ms) * 1000), ut = (ts: number) => Math.round(ts + shift);
  const start = us(0), during = (t: number) => t >= start && t <= us(p.end); net = net.filter(q => during(ut(q.at)));
  // The threads: the page, then each worker that did something while this document was there.
  const byTid = new Map<number, Ev[]>(); for (const e of events) if (e.pid === mark.pid && during(ut(e.ts))) (byTid.get(e.tid) ?? byTid.set(e.tid, []).get(e.tid)!).push(e);
  const dedicated = new Set(events.filter(e => e.name === 'thread_name' && e.pid === mark.pid && /^DedicatedWorker/.test(e.args?.name)).map(e => e.tid));
  const lanes = [mark.tid, ...[...byTid.keys()].filter(t => dedicated.has(t) && t !== mark.tid && byTid.get(t)!.some(e => /RunTask$/.test(e.name))).sort((a, b) => byTid.get(a)![0].ts - byTid.get(b)![0].ts)].map(tid => {
    const all = (byTid.get(tid) ?? []).sort((a, b) => a.ts - b.ts), X = all.filter(e => e.ph === 'X').sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0)); let over = 0;
    return { tid, all, X, tasks: X.filter(e => /RunTask$/.test(e.name)).map(e => ({ t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)) })).filter(t => t.t1 > over && (over = t.t1)) }; // Chrome writes a task inside a task: keep the outer one
  });
  const laneOf = new Map(lanes.map((l, i) => [l.tid, i]));
  const frames: Frame[] = [], stacks: Id[][] = [], fid = new Map<string, Id>(), sid = new Map<string, Id>(), here = new URL(url).origin;
  const place = placer(more.names);
  const frame = (name0: string, file0: string, line0: number, col: number, codeType?: string) => {
    const { name, file, line } = place(name0, file0, line0, col);
    // Streaming gives Chrome a resource URL. Keep the code type after removing data URLs and query strings.
    const path = file.replace(here, '').replace(/\?.*$/, '') || '';
    const f = codeType === 'wasm' && !path.startsWith('wasm://') ? 'wasm://' + (path || 'module') : path;
    const g = f.endsWith('/') ? `${f}(page)` : f, k = `${name}\t${g}\t${line}`; let i = fid.get(k); if (i === undefined) fid.set(k, i = frames.push({ name: name || '(anonymous)', file: g, line, kind: (!file ? 'sys' : /node_modules|\/deps\/|^chrome-extension|rolldown\/runtime|vite\/(preload|modulepreload)|^webpack\//.test(file) ? 'lib' : 'own') }) - 1); return i; };
  const stackOf = (l: Id[]) => { const k = l.join(); let s = sid.get(k); if (s === undefined) sid.set(k, s = stacks.push(l) - 1); return s; };
  const drew = lanes.map(l => l.X.filter(e => RENDER[e.name] !== undefined || e.name === 'MajorGC' || e.name === 'MinorGC').map(e => ({ name: e.name, t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)), before: e.args?.usedHeapSizeBefore as number | undefined, after: e.args?.usedHeapSizeAfter as number | undefined }))), kinds = drew[0];
  const { nodes, runs, roots, spans, refs, loose, others } = steps(lanes, net, { doc: p.doc, page: p.url, start, end: us(p.end), ut, us, still: more.quiets.map(ms => Math.round(ms * 1000)).filter(t => t >= start), loaded: us(p.loaded),
    stackOf: l => stackOf(l.filter(f => f.url).map(f => frame(f.functionName, f.url, f.lineNumber + 1, f.columnNumber + 1)).reverse()) });

  const samples: ProcessFile['samples'] = [], drawn = kinds.filter(e => RENDER[e.name]);
  // The functions, from the trace: it has them also for a worker that was stopped, and for a page that a link replaced.
  const tree = new Map<number, Map<number, { f: { functionName: string; codeType?: string; url?: string; lineNumber?: number; columnNumber?: number }; up?: number; stack?: Id }>>(), marks = new Map<number, { t: number; id: number }[]>(), begun = new Map<number, number>(), of = new Map<string | number, number>(); // a sampler has a thread of its own, so the id says whose samples they are
  for (const e of events.filter(e => e.pid === mark.pid && (e.name === 'Profile' || e.name === 'ProfileChunk')).sort((a, b) => +(b.name === 'Profile') - +(a.name === 'Profile') || a.ts - b.ts)) {
    const d = e.args?.data; if (e.name === 'Profile') of.set(e.id!, e.tid); const lane = of.get(e.id!)!; if (!laneOf.has(lane)) continue;
    if (e.name === 'Profile') { begun.set(lane, d.startTime); tree.set(lane, new Map()); marks.set(lane, []); continue; }
    const T = tree.get(lane), M = marks.get(lane); if (!T || !M) continue;
    for (const n of d.cpuProfile?.nodes ?? []) T.set(n.id, { f: n.callFrame, up: n.parent });
    (d.cpuProfile?.samples ?? []).forEach((id: number, i: number) => { const t = begun.get(lane)! + d.timeDeltas[i]; begun.set(lane, t); M.push({ t, id }); });
  }
  for (const [tid, M] of marks) {
    const T = tree.get(tid)!, thread = laneOf.get(tid)!; M.sort((a, b) => a.t - b.t);
    const way = (id: number): Id => { const n = T.get(id); if (!n) return -1; if (n.stack !== undefined) return n.stack; const l: Id[] = []; for (let q: number | undefined = id; q !== undefined; q = T.get(q)?.up) { const f = T.get(q)?.f; if (f && f.functionName !== '(root)') l.unshift(frame(f.functionName, f.url ?? '', (f.lineNumber ?? -1) + 1, (f.columnNumber ?? -1) + 1, f.codeType)); } return n.stack = stackOf(l); };
    let d = 0; M.forEach(({ t, id }, i) => {
      const next = M[i + 1]?.t ?? t + 250, end = ut(next), f = T.get(id)?.f.functionName; if (next <= t || !during(end)) return;
      while (!thread && d < drawn.length && drawn[d].t1 < ut(t)) d++; const draws = !thread && drawn[d]?.t0 < end && /^\((program|idle)\)$/.test(f ?? ''); // the profiler does not know what the browser draws
      const stack = draws ? stackOf([frame(RENDER[drawn[d].name], '', 0, 0)]) : f === '(idle)' ? -1 : way(id); if (stack >= 0) samples.push({ thread, t: end, us: next - t, stack });
    });
  }
  const memory = events.filter(e => e.name === 'UpdateCounters' && e.tid === mark.tid && e.pid === mark.pid && during(ut(e.ts)) && e.args?.data?.jsHeapSizeUsed).map(e => ({ thread: 0, t: ut(e.ts), rss: -1, heap: e.args.data.jsHeapSizeUsed as number, buffers: -1 }));
  const allocs: ProcessFile['allocs'] = [], walk = (n: any, over: Id[]) => { const f = n.callFrame, l = f.functionName === '(root)' ? over : [...over, frame(f.functionName, f.url, f.lineNumber + 1, f.columnNumber + 1)]; if (n.selfSize && l.length) allocs.push({ stack: stackOf(l), bytes: n.selfSize, t0: start, t1: us(p.end) }); for (const c of n.children) walk(c, l); }; walk(made, []);
  const gaps = lanes.length > 1 ? ['What a worker allocates is not recorded.'] : [], say = (t: number) => `${Math.round(t / 1000)} ms`;
  for (const [i, t] of loose) if (t > 20_000 && t > (roots[i].t1 - roots[i].t0) / 10) gaps.push(`Chrome does not say what caused ${say(t)} of the code that ran after \`${roots[i].name}\`. perfly put it with that action, since it ran before the page was quiet.`);
  for (const [i, x] of others) { const R = roots[i], own = R.t1 - R.t0; if (x.us > 20_000 && x.us > own && x.end > R.t1) gaps.push(`After \`${R.name}\`, code that \`${roots[x.by].name}\` began ran for ${say(x.us)}, until ${say(x.end - R.t0)} after the start. If the action asked for that work, it took up to ${say(x.end - R.t0)}, and not ${say(own)}.`); }
  if (more.refused) gaps.push(`The page asked ${more.refused === 1 ? 'a question' : `${more.refused} questions`} in a dialog, and perfly answered no. To say yes, put \`--do 'answer yes'\` before the step.`);
  if (more.restless) gaps.push(`The page was not quiet after ${more.restless} of ${more.quiets.length} actions, and perfly went on. Work that came later is not in the time of the action.`);
  return { pid: mark.pid, argv: ['chrome', p.title || url], start, end: us(p.end), parents: {}, refs, gaps,
    threads: lanes.map((_, i) => ({ name: i ? `worker ${i}` : 'page', pid: mark.pid, runtime: 'browser', loop: true })), roots, nodes, runs, resources: [], holds: [], pauses: drew.flatMap((l, thread) => l.filter(e => /GC$/.test(e.name)).map(e => ({ thread, kind: 'gc' as const, t0: e.t0, t1: e.t1, detail: e.name === 'MajorGC' ? 'major' : 'minor', before: e.before, after: e.after }))),
    spans, frames, stacks, samples, memory, allocs };
}
