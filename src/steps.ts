/** What caused what in a page and its workers, from Chrome's trace. One rule holds for every thread:
 *  Chrome writes where a step was made (a timer, a request, an `await`, a message to a worker) and where it ran, with one id for both.
 *  So the code that made a step is the code that ran at that place, and nothing is matched by time or by order.
 *  The stamps of record/browser.js add the few steps that Chrome does not link, and what a person did. */
import type { Node, Root, Run, Span, Id, Us } from './recording.ts';

export type Ev = { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; id?: string | number; args?: any };
export type Net = { id: string; url: string; method: string; at: number; /** It stays open, so nobody waits for its end. */ stream?: boolean; response?: number; done?: number };
/** One thread. The times in `tasks` are of the recording, and those of the events are of the trace. */
export type Lane = { tid: number; /** In time order. */ all: Ev[]; X: Ev[]; tasks: { t0: Us; t1: Us }[] };
type Call = { functionName: string; url: string; lineNumber: number; columnNumber: number };
type Found = { nodes: Node[]; runs: Run[]; roots: Root[]; spans: Span[]; /** The number that a request to a recorded server carries, and the root that asked. */ refs: Record<string, Id>; /** For each root: how long code ran that nothing links, and that is put with it. */ loose: Map<Id, Us>; /** For each root: how long the code of another ran after it began and before all was quiet, and when that ended. */ others: Map<Id, { us: Us; end: Us; by: Id }> };

export const RENDER: Record<string, string> = { Layout: 'Layout', UpdateLayoutTree: 'Style', RecalculateStyles: 'Style', PrePaint: 'Paint', Paint: 'Paint', Layerize: 'Paint', Commit: 'Paint', ParseHTML: 'Parse HTML', EvaluateScript: '', FunctionCall: '', 'v8.compile': 'Compile', 'v8.compileModule': 'Compile' };
const SCRIPT = /^(FunctionCall|EvaluateScript|RunMicrotasks|v8\.run|v8\.callFunction|v8\.evaluateModule)$/, ASYNC = 'v8::Debugger::AsyncTask', OURS = -2;
/** Steps that wait for nothing but their turn. The others wait for the browser. */
const TURN = /^(postMessage|postTask|yield|queueMicrotask|attributes|childList|characterData)$/;

export function steps(lanes: Lane[], net: Net[], o: {
  doc: string; page: string; start: Us; end: Us; ut: (ts: number) => Us; /** From a time of `Event.timeStamp`. */ us: (ms: number) => Us; /** When all was done after each action. */ still: Us[]; loaded: Us;
  /** The place of a call as a stack, with the function that it is in. */ stackOf: (l: Call[]) => Id;
}): Found {
  const { ut, us } = o, nodes: Node[] = [], runs: Run[] = [], loose = new Map<Id, Us>();
  const make = (kind: Node['kind'], type: string, init: Us, creator: Id = -1, stack: Id = -1, io?: Node['io'], delay = -1): Id => nodes.push({ kind, type, init, creator, trigger: -1, root: -1, stack, settled: -1, settler: -1, delay, ...(io ? { io } : {}) }) - 1;
  const madeOn: number[] = []; // the thread that made each step

  // 1. Where steps were made. Each start has a flow event at the same place, with the id that its run has too.
  const key = (e: Ev) => `${e.tid} ${e.ts}`, flows = (ph: string) => { const m = new Map<string, Ev[]>(); for (const l of lanes) for (const e of l.all) if (e.ph === ph && e.name.startsWith(ASYNC)) { const k = key(e), q = m.get(k); if (q) q.push(e); else m.set(k, [e]); } return m; };
  const outs = flows('s'), ins = flows('f'), flow = (e: Ev) => `${e.tid} ${e.id}` /* two threads can use one id */, byFlow = new Map<string, Id>(), posts = new Map<string, Id>(), own = new Map<number, Id>(), installs = new Map<number, Ev>();
  const inputs: { node: Id; t: Us; at: Us; name: string; type: string; join: boolean }[] = [], notes: { what: string; t: Us; n: number; o: any }[] = [], jobs = new Map<number, { name: string; attrs?: Root['attrs'] }>();
  const stops: { t: Us; lane: number; turns: Id[] }[] = []; // each interval that the page stopped
  const heard: { lane: number; e: Ev }[] = [];
  type Cut = { t0: Us; t1: Us; /** -1: back to the step before. */ node: Id };
  const cuts: Cut[][] = lanes.map(() => []);
  lanes.forEach((l, lane) => {
    // The function that runs at a place: the innermost call around it.
    const open: Ev[] = [], site = (e: Ev) => { while (open.length && open.at(-1)!.ts + (open.at(-1)!.dur ?? 0) < e.ts) open.pop(); const f = open.at(-1)?.args?.data; return f?.url ? o.stackOf([f]) : -1; };
    const add = (id: Id) => { madeOn[id] = lane; return id; };
    for (const e of l.all) {
      if (e.name === 'FunctionCall') { site(e); open.push(e); continue; }
      const t = ut(e.ts), d = e.args?.data;
      if (e.name === 'TimerInstall') installs.set(d.timerId, e);
      else if (e.name === 'SchedulePostMessage' && d?.traceId) posts.set(d.traceId, add(make('io', 'message', t, -1, d.stackTrace ? o.stackOf(d.stackTrace) : site(e), { kind: 'other', detail: lane ? 'answer of a worker' : 'worker', done: t })));
      else if (e.name === `${ASYNC}Scheduled` && e.ph !== 's' && e.ph !== 'f') {
        const f = outs.get(key(e))?.find(f => f.name === e.name && !byFlow.has(flow(f))); if (!f) continue;
        const type = String(e.args?.taskName ?? 'task'), at = site(e);
        byFlow.set(flow(f), add(/^set(Timeout|Interval)$/.test(type) ? make('timer', type, t, -1, at, undefined, 0) : /^(await|Promise\.)/.test(type) ? make('reaction', type, t, -1, at) : TURN.test(type) ? make('tick', type, t, -1, at)
          : make('io', type, t, -1, at, { kind: 'other', detail: type === 'requestAnimationFrame' ? 'next frame' : type === 'requestIdleCallback' ? 'idle time' : type })));
      } else if (e.name === `${ASYNC}Run` && e.ph !== 's' && e.ph !== 'f') {
        const f = ins.get(key(e))?.shift(), node = f && byFlow.get(flow(f)); if (node === undefined) continue;
        cuts[lane].push({ t0: t, t1: ut(e.ts + (e.dur ?? 0)), node });
        // It can run again: a timer that repeats, or an event of a request that has more. The next time is a step of its own.
        const again = /^(requestAnimationFrame|requestIdleCallback|setTimeout)$/.test(nodes[node].type) ? undefined : outs.get(key(e))?.find(f => f.name === e.name && !byFlow.has(flow(f))), n = nodes[node];
        if (again) byFlow.set(flow(again), add(make(n.kind, n.type, t, node, n.stack, n.io && { ...n.io }, n.delay)));
      } else if (e.name === 'HandlePostMessage') heard.push({ lane, e });
      else if (e.name === 'TimeStamp' && String(d?.message).startsWith('perfly ')) {
        const m = /^perfly (\S+) (.)(\d*)(?: (.*))?$/s.exec(d.message); if (!m || (m[1] !== o.doc && m[2] !== '?')) continue;
        const n = +m[3], x = m[4] ? JSON.parse(m[4]) : {}, point = (node: Id) => cuts[lane].push({ t0: t, t1: t, node });
        if (m[2] === '?') point(OURS);
        else if (m[2] === '+') { own.set(n, add(make(x.kind ?? 'immediate', x.type, t, -1, site(e), x.io && { kind: x.io, detail: x.detail }))); if (x.type === 'job') jobs.set(n, x); }
        else if (m[2] === '>') { const node = own.get(n); if (node !== undefined) point(node); }
        else if (m[2] === '<') point(-1);
        else if (m[2] === '!') { const node = make('immediate', x.type, us(x.t)); inputs.push({ node, t: us(x.t), at: t, name: x.name, type: x.type, join: x.join }); point(node); }
        else notes.push({ what: m[2], t, n, o: x });
      }
    }
    // Chrome gives the delay of a timer, and the whole stack, with the number of the timer.
    const stopped = new Map(l.all.filter(e => e.name === 'TimerRemove').map(e => [e.args?.data?.timerId, { t: ut(e.ts), lane, turns: [] as Id[] }])); stops.push(...stopped.values());
    let q = 0; for (const e of l.X) if (e.name === 'TimerFire') { while (q < cuts[lane].length && cuts[lane][q].t0 < ut(e.ts)) q++; const i = installs.get(e.args?.data?.timerId)?.args.data, c = cuts[lane][q]; if (i && c && c.t0 <= ut(e.ts + (e.dur ?? 0)) && c.node >= 0 && nodes[c.node].kind === 'timer') { if (nodes[c.node].type === 'setInterval') stopped.get(e.args.data.timerId)?.turns.push(c.node); nodes[c.node].delay = Math.round(i.timeout * 1000); if (i.stackTrace) nodes[c.node].stack = o.stackOf(i.stackTrace); } }
  });

  for (const { lane, e } of heard) { const node = posts.get(e.args?.data?.traceId); if (node !== undefined) cuts[lane].push({ t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)), node }); }

  for (const n of nodes) if (n.type === 'setInterval' && n.creator >= 0 && nodes[n.creator].type === 'setInterval') n.stack = nodes[n.creator].stack; // each turn of it is from the same call

  // 2. A run is a part of a task that one step had. What comes before the first step in its task is the start of that step, unless this task made it.
  const starts: number[] = [], bare: { run: number; script: boolean }[] = [], entry = new Set<Id>();
  const before = new Map<Id, Id>(); // for the code after an `await`: the step that ran just before it in the same task, which let it go on
  lanes.forEach((l, thread) => {
    starts.push(runs.length); const list = cuts[thread].sort((a, b) => a.t0 - b.t0 || b.t1 - a.t1), kinds = l.X.filter(e => RENDER[e.name] || /^M(aj|in)orGC$/.test(e.name)), js = l.X.filter(e => SCRIPT.test(e.name)); let k = 0, x = 0, y = 0;
    l.tasks.forEach((t, turn) => {
      while (k < list.length && list[k].t0 < t.t0) k++;
      const here: Cut[] = []; while (k < list.length && list[k].t0 <= t.t1) here.push(list[k++]);
      if (here.some(c => c.node === OURS)) return; // perfly asked if the thread is free
      const frame = here.some(c => nodes[c.node]?.type === 'requestAnimationFrame');
      let from = t.t0, now = -1; const mine = runs.length;
      const put = (to: Us) => {
        if (to <= from) return; let node = now;
        if (node < 0 && to - from < 20 && runs.length > mine) node = runs.at(-1)!.node; // the time between two callbacks
        while (x < kinds.length && ut(kinds[x].ts + (kinds[x].dur ?? 0)) <= from) x++; while (y < js.length && ut(js[y].ts + (js[y].dur ?? 0)) <= from) y++;
        if (node < 0) { const c = kinds[x], script = y < js.length && ut(js[y].ts) <= t.t1; node = make('entry', c && ut(c.ts) < t.t1 ? RENDER[c.name] ?? 'script' : script ? 'script' : thread && runs.length === starts[thread] ? 'worker start' : 'browser task', from); entry.add(node); bare.push({ run: runs.length, script }); now = node; }
        if (runs.length > mine && runs.at(-1)!.node === node) runs.at(-1)!.t1 = to; else { const p = runs.at(-1); if (runs.length > mine && !entry.has(p!.node) && nodes[node].kind === 'reaction' && !before.has(node)) before.set(node, p!.node); runs.push({ node, thread, t0: from, t1: to, turn }); }
        from = to;
      };
      const first = here.find(c => c.node >= 0); if (first && nodes[first.node].init <= t.t0 && !inputs.some(i => i.node === first.node)) now = first.node;
      const over: { t1: Us; node: Id }[] = [], close = (t1: Us) => { while (over.length && over.at(-1)!.t1 <= t1) { const c = over.pop()!; put(c.t1); if (frame && !over.length) now = -1; } }; // the callbacks of a frame can be of many actions, and the drawing after them is of none
      const marks: Id[] = [];
      for (const c of here) {
        close(c.t0);
        if (c.t1 > c.t0) { put(c.t0); over.push({ t1: c.t1, node: c.node }); now = c.node; } // a slice: what follows it in the task had to wait for it, so it goes on as that step
        else { put(c.t0); if (c.node < 0) now = marks.pop() ?? now; else { marks.push(now); now = c.node; } } // a stamp: to the end of the slice, or to `back`
      }
      close(t.t1); put(t.t1);
    });
  });
  starts.push(runs.length);

  // 3. Who made each step: the run that held that place on its thread.
  const at = (t: Us, lane: number) => { let a = starts[lane], b = starts[lane + 1]; while (a < b) { const m = (a + b) >> 1; if (runs[m].t0 <= t) a = m + 1; else b = m; } const r = a > starts[lane] ? runs[a - 1] : undefined; return r && r.t1 >= t ? a - 1 : -1; };
  madeOn.forEach((lane, n) => { if (nodes[n].creator >= 0) return; const r = at(nodes[n].init, lane); if (r >= 0 && runs[r].node !== n) nodes[n].creator = runs[r].node; });
  // What a worker did before its first message is for the one who sent that, if it began in the time of the same action. A worker can also be made long before.
  lanes.forEach((_, lane) => { const c = lane ? cuts[lane].find(c => c.node >= 0 && nodes[c.node].type === 'message') : undefined; const act = c ? inputs.findLast(i => i.t <= nodes[c.node].init)?.t ?? 0 : 0; if (c) for (let i = starts[lane]; i < starts[lane + 1] && runs[i].t0 < c.t0; i++) if (entry.has(runs[i].node) && runs[i].t0 >= act) nodes[runs[i].node].creator = nodes[c.node].creator; });

  // 4. The roots: the load, and each thing that a person or the driver did.
  const none = { first: -1, last: -1, failed: false, parent: -1 }, roots: Root[] = [{ kind: 'interaction', name: `load ${new URL(o.page).pathname}`, t0: o.start, t1: -1, attrs: { url: o.page }, ...none }];
  const heavy = lanes[0].X.filter(e => e.name === 'FunctionCall' && (e.dur ?? 0) >= 1000);
  let past: typeof inputs[number] | undefined;
  for (const i of inputs) {
    if (i.join && past) {
      const R = roots.at(-1)!; nodes[i.node].root = roots.length - 1; nodes[i.node].creator = past.node;
      // A person holds the button for a while. That is no wait, unless the page did something at the press.
      if (i.type === 'change' && past.type === 'input' && R.first === past.node) R.name = i.name;
      if (i.type === 'click' && past.type.startsWith('pointer')) { R.name = i.name; if (!heavy.some(e => ut(e.ts) >= R.t0 && ut(e.ts) < i.at)) { R.t0 = i.t; R.first = i.node; nodes[i.node].creator = -1; } }
    } else { nodes[i.node].root = roots.length; roots.push({ kind: 'interaction', name: i.name, t0: i.t, t1: -1, attrs: {}, ...none, first: i.node }); }
    past = i;
  }
  for (const [n, j] of jobs) { const node = own.get(n)!; nodes[node].root = roots.length; roots.push({ kind: 'job', name: j.name, t0: nodes[node].init, t1: -1, attrs: j.attrs ?? {}, ...none, first: node }); }

  // 5. Each step has the root of the step that made it. In time order, so that the maker is known.
  const until = roots.map(r => o.still.find(q => q >= r.t0) ?? Infinity), acts = roots.map((r, i) => i).filter(i => i && roots[i].kind === 'interaction');
  const quiet0 = Math.min(o.still[0] ?? o.loaded, ...acts.map(i => roots[i].t0)), came = net.filter(q => q.done).map(q => ({ t: ut(q.done!), q })).sort((a, b) => a.t - b.t); let c0 = 0;
  const order = runs.map((_, i) => i).sort((a, b) => runs[a].t0 - runs[b].t0), lastOf = new Map<string, number>(), known = new Set(bare.filter(b => b.script).map(b => b.run)); let a = 0;
  /** Did an answer at `t` let this run go on? Only if the run came at once, or when its thread was free. Else a slow image is the cause of all that comes after it. */
  const fresh = (t: Us, r: Run) => { let gap = r.t0 - t; for (let i = at(r.t0, r.thread) - 1; i >= starts[r.thread] && runs[i].t1 > t && gap > 3000; i--) gap -= runs[i].t1 - Math.max(t, runs[i].t0); return gap <= 3000; };
  const free = new Set<Id>(); // steps with no root, as far as the time that we are at
  const rootOf = (n: Id) => { const way: Id[] = []; while (n >= 0 && nodes[n].root < 0 && !free.has(n)) { free.add(n); way.push(n); n = nodes[n].creator; } const r = n < 0 ? -1 : nodes[n].root; if (r >= 0) for (const w of way) { nodes[w].root = r; free.delete(w); } return r; };
  // A loop that began earlier can do the work of an action: the click sets a variable, and the next frame sees it. No trace links that.
  // One turn that is far longer than the others of its loop, in the time of an action, is most likely that work.
  const site = (n: Id) => { const x = nodes[n]; return /^(requestAnimationFrame|setInterval|setTimeout)$/.test(x.type) ? `${x.type} ${x.stack}` : ''; }, turns = new Map<string, number[]>(), forced = new Map<Id, Id>(), next = new Map<Id, Id>();
  nodes.forEach((n, i) => { if (n.creator >= 0 && site(i) && site(i) === site(n.creator)) next.set(n.creator, i); });
  for (const i of order) { const s = site(runs[i].node), c = nodes[runs[i].node].creator; if (s && c >= 0 && site(c) === s) (turns.get(s) ?? turns.set(s, []).get(s)!).push(i); }
  if (o.still.length) for (const l of turns.values()) {
    const long = l.map(i => runs[i].t1 - runs[i].t0).sort((a, b) => a - b), usual = long[long.length >> 1];
    if (l.length > 4) for (const i of l) { const r = runs[i], act = acts.findLast(a => roots[a].t0 <= r.t0); if (act === undefined || r.t0 > until[act] || r.t1 - r.t0 < Math.max(20_000, 3 * usual) || runs[l[0]].t0 >= roots[act].t0) continue; forced.set(r.node, act); const n = next.get(r.node); if (n !== undefined) nodes[n].creator = nodes[r.node].creator; nodes[r.node].creator = -1; }
  }
  for (const i of order) {
    const r = runs[i], n = nodes[r.node], act = forced.get(r.node); let root = act ?? rootOf(r.node); if (act !== undefined) loose.set(act, (loose.get(act) ?? 0) + r.t1 - r.t0);
    while (a < acts.length && roots[acts[a]].t0 <= r.t0) a++;
    let got: typeof came[number] | undefined; while (c0 < came.length && came[c0].t <= r.t0) got = came[c0++]; if (got && !fresh(got.t, r)) got = undefined;
    if (root < 0 && entry.has(r.node) && n.type !== 'browser task') {
      // Nothing links this code. In the time of an action it is most likely a part of it: only that action was asked for. perfly says how much there was.
      const act = a ? acts[a - 1] : 0, mine = act ? known.has(i) && o.still.length > 0 && r.t0 <= until[act] : r.t0 < quiet0 && !(o.still.length && r.t0 > until[0]);
      if (mine) { root = act; if (act) loose.set(act, (loose.get(act) ?? 0) + r.t1 - r.t0); }
    }
    if (root < 0) continue;
    if (n.kind === 'entry' || act !== undefined) {
      const ended = lanes.map((_, l) => lastOf.get(`${root} ${l}`)).filter(p => p !== undefined && runs[p].t1 <= r.t0) as number[], same = lastOf.get(`${root} ${r.thread}`), p = same ?? ended.sort((x, y) => runs[y].t1 - runs[x].t1)[0], from = p === undefined ? undefined : runs[p]; // on its own thread, if the root had that
      const init = from ? from.t1 : Math.min(roots[root].t0, r.t0);
      nodes[r.node] = { ...n, kind: 'io', root, creator: from ? from.node : n.creator >= 0 ? n.creator : root ? roots[root].first : -1, init, io: got ? { kind: 'net', detail: path(got.q), done: Math.max(got.t, init) } : { kind: 'other', detail: 'the browser', done: r.t0 } };
    }
    lastOf.set(`${root} ${r.thread}`, i);
  }
  free.clear(); for (let n = 0; n < nodes.length; n++) rootOf(n);

  // 6. What an `await` waited for: the step that ran just before it in the same task, else a request of the same action, else the browser.
  const asks: { q: Net; t: Us; root: Id }[] = []; // a request belongs to the code that sent it
  const byId = new Map(net.map(q => [q.id, q])); lanes.forEach((l, lane) => { for (const e of l.all) if (e.name === 'ResourceSendRequest') { const q = byId.get(e.args?.data?.requestId), t = ut(e.ts), r = at(t, lane); if (q) asks.push({ q, t, root: r >= 0 ? nodes[runs[r].node].root : -1 }); } });
  for (const R of roots) if (R.kind === 'interaction') R.sent = 0;
  for (const q of net) if (/^https?:/.test(q.url)) /* not a picture that the page holds itself */ { const t = ut(q.at), by = asks.find(x => x.q === q)?.root ?? -1, R = roots[by >= 0 ? by : acts.findLast(a => roots[a].t0 <= t) ?? 0]; R.sent = (R.sent ?? 0) + 1; }
  const firstRun = new Map<Id, Run>(); for (const r of runs) if (!firstRun.has(r.node)) firstRun.set(r.node, r);
  nodes.slice().forEach((n, i) => {
    const r = firstRun.get(i); if (!r) return; const s = before.get(i);
    if (n.kind === 'reaction' && s !== undefined) { n.trigger = make('reaction', 'PROMISE', n.init, n.creator, n.stack); Object.assign(nodes[n.trigger], { root: n.root, settled: Math.max(r.t0, n.init), settler: s }); return; }
    if (n.kind !== 'reaction' && !(n.kind === 'io' && n.io!.kind === 'other' && !/^(message|requestAnimationFrame|requestIdleCallback)$/.test(n.type))) return;
    let best: { q: Net; t: Us } | undefined; for (const x of asks) if (x.root === n.root) for (const e of [x.q.response, x.q.done]) { const t = e ? ut(e) : -1; if (t >= n.init && t <= r.t0 && !(best && best.t >= t) && fresh(t, r)) best = { q: x.q, t }; }
    if (best) { n.kind = 'io'; n.io = { kind: 'net', detail: path(best.q), done: best.t }; } else if (n.kind === 'reaction') { n.kind = 'io'; n.io = { kind: 'other', detail: 'the browser' }; }
  });
  function path(q: Net) { const u = new URL(q.url); return `${q.method} ${u.origin === new URL(o.page).origin ? '' : u.origin}${u.protocol === 'data:' ? 'data' : u.pathname}`; }

  // 7. The names from the SDK.
  const spans: Span[] = [], spanOf = new Map<number, Span>(), rootAt = (t: Us) => { const r = at(t, 0); return r < 0 ? -1 : nodes[runs[r].node].root; };
  for (const x of notes) {
    const r = at(x.t, 0), node = r < 0 ? -1 : runs[r].node, root = x.what === 'x' && x.n ? nodes[own.get(x.n)!]?.root ?? -1 : rootAt(x.t);
    if (x.what === '[') { const s: Span = { name: x.o.name, attrs: x.o.attrs ?? {}, parent: -1, node, root: Math.max(root, 0), t0: x.t, t1: o.end }; spans.push(s); spanOf.set(x.n, s); }
    else if (x.what === ']') { const s = spanOf.get(x.n); if (s) { s.t1 = x.t; Object.assign(s.attrs, x.o.attrs); } }
    else if (x.what === '#' && root >= 0) Object.assign(roots[root].attrs, x.o);
    else if (x.what === 'x' && root >= 0 && roots[root].t1 < 0) { roots[root].t1 = x.t; roots[root].last = node >= 0 && nodes[node].root === root ? node : runs.findLast(q => q.t0 <= x.t && nodes[q.node].root === root)?.node ?? node; }
  }

  // 8. When each root was done: with its last work before all was quiet, and the frame that shows it.
  // A loop of frames or timers that goes on after that is no part of the wait.
  const loop = new Set<Id>();
  /** The turn before this one: the step from the same line that led here, also through an `await`. */
  const turnBefore = (n: Id) => { const s = site(n); let c = s ? nodes[n].creator : -1; for (let k = 0; c >= 0 && k < 50; k++) { if (site(c) === s) return c; c = nodes[c].creator; } return -1; };
  const goesOn = (n: Id) => { while (n >= 0 && !loop.has(n)) { const p = turnBefore(n); loop.add(n); if (p >= 0) for (let c = nodes[n].creator; c !== p; c = nodes[c].creator) loop.add(c); n = p; } };
  for (const r of runs) { const R = nodes[r.node].root; if (R >= 0 && r.t0 > until[R]) goesOn(r.node); }
  // With a person at the page, nobody knows when it was quiet. A loop is then one whose next turn was due at the end.
  if (!o.still.length) {
    const ended = new Set<Id>(); // turns of an interval that did its job and stopped itself. One that another action stopped was a loop until then.
    for (const s of stops) if (s.turns.length) {
      const r = at(s.t, s.lane), by = r < 0 ? -1 : runs[r].node, last = s.turns.at(-1)!; let c = by; while (c >= 0 && !s.turns.includes(c)) c = nodes[c].creator;
      if (c >= 0) for (const n of s.turns) ended.add(n); else if (by >= 0 && nodes[by].root >= 0 && nodes[by].root !== nodes[last].root) goesOn(last);
    }
    for (const r of runs) { const p = ended.has(r.node) ? undefined : firstRun.get(turnBefore(r.node)); if (p && r.t1 + 1.5 * (r.t0 - p.t0) + 50_000 >= o.end) goesOn(r.node); }
    for (const i of order) if (loop.has(nodes[runs[i].node].creator)) loop.add(runs[i].node); // with all that its turns did
  }
  for (const i of order) { const n = nodes[runs[i].node]; if (n.io?.detail === 'the browser' && n.creator >= 0 && loop.has(n.creator) && !known.has(i)) loop.add(runs[i].node); } // and what the browser does after each turn of it
  const last = new Map<Id, number>(), paints = lanes[0].X.filter(e => e.name === 'Commit' || e.name === 'Paint').map(e => ({ t0: ut(e.ts), t1: ut(e.ts + (e.dur ?? 0)) }));
  runs.forEach((r, i) => { const R = nodes[r.node].root; if (R >= 0 && r.t0 <= until[R] && !loop.has(r.node) && nodes[r.node].type !== 'browser task' && !(runs[last.get(R)!]?.t1 > r.t1)) last.set(R, i); });
  roots.forEach((R, i) => {
    const l = last.get(i); if (R.first < 0) R.first = runs.find(q => nodes[q.node].root === i)?.node ?? -1;
    if (R.t1 >= 0 || l === undefined) return;
    const after = R.kind === 'interaction' ? roots[acts.find(a => a > i) ?? -1]?.t0 ?? Infinity : Infinity; // a frame after the next action shows that one
    const e = runs[l], c = e.thread ? undefined : paints.find(q => q.t0 >= e.t0 && q.t1 <= e.t1 + 100_000 && q.t0 < after), f = c ? at(c.t0, 0) : -1;
    if (!c || f < 0 || f <= l) { R.last = e.node; R.t1 = e.t1; return; }
    const n = make('io', 'frame', e.t1, e.node, -1, { kind: 'other', detail: 'next frame', done: runs[f].t0 }); nodes[n].root = i; runs[f] = { ...runs[f], node: n }; R.last = n; R.t1 = runs[f].t1;
  });
  // Another root can do the work of an action: a loop that began with the load looks at a variable. The trace cannot link that.
  const others: Found['others'] = new Map();
  for (const i of acts) if (until[i] < Infinity) for (const r of runs) { const by = nodes[r.node].root; if (by < 0 || by === i || r.t0 < roots[i].t0 || r.t0 > until[i] || r.t1 - r.t0 < 1000) continue; const x = others.get(i); if (x) { x.us += r.t1 - r.t0; x.end = Math.max(x.end, r.t1); } else others.set(i, { us: r.t1 - r.t0, end: r.t1, by }); }
  const refs: Record<string, Id> = {}; for (const [n, node] of own) if (nodes[node].type === 'ref' && nodes[node].root >= 0) refs[`r${n}`] = nodes[node].root;
  return { nodes, runs, roots, spans, refs, loose, others };
}
