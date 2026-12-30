/* Records a stock Node 22+ program. Loaded with NODE_OPTIONS=--import, so it also loads in child processes and workers.

   While the program runs, this only appends numbers to a log. At exit it replays the log once and writes one ProcessFile
   (src/recording.ts). Nothing is printed. A hook that fails turns itself off and leaves a line in `gaps`. */
import { AsyncLocalStorage, createHook, executionAsyncId, executionAsyncResource, triggerAsyncId } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import { spawn } from 'node:child_process';
import { errorMonitor } from 'node:events';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import Module, { syncBuiltinESMExports } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { setTimeout as later, clearTimeout } from 'node:timers';
import { GCProfiler, setFlagsFromString, writeHeapSnapshot } from 'node:v8';
import { URL, fileURLToPath } from 'node:url';
import { isProxy, isUint8Array } from 'node:util/types';
import { runInNewContext } from 'node:vm';
import { MessagePort, isMainThread, threadId } from 'node:worker_threads';

const OUT = process.env.PERFLY_OUT;
const ATTACH = !!process.env.PERFLY_ATTACH; // loaded into a program that already runs: `perfly attach`
const LIGHT = process.env.PERFLY_MODE === 'light'; // no stack for each await
/** What changes the speed of the same code, as the program began. An option or a variable can hold a path or a secret, so a value is kept only when it is a number of a known option or a known word.
 *  Any other value leaves its name and a mark of 24 bits, which tells two values apart and does not give them back. `by`: the runtime and its flags. */
function noteSettings() {
  const hidden = {}, settings = {}, NONE = '(not stored)', { NODE_OPTIONS = '', NODE_ENV, UV_THREADPOOL_SIZE } = process.env;
  const hide = (name, v) => { (hidden[name] ??= []).push(v); return NONE; }, mark = s => { let h = 0x811c9dc5; for (const b of Buffer.from(s)) h = Math.imul(h ^ b, 0x01000193) >>> 0; return ((h >>> 24) ^ (h & 0xffffff)).toString(16).padStart(6, '0'); };
  const NUMBER = /^--(max-old-space-size|max-semi-space-size|min-semi-space-size|initial-old-space-size|max-heap-size|initial-heap-size|semi-space-growth-factor|stack-size|stack-trace-limit|v8-pool-size|max-http-header-size|heapsnapshot-near-heap-limit)$/;
  // Node starts only with option names that it knows, so a name is safe. A word that is no name is the value of the name before it.
  const flags = (words, of = '') => words.reduce((out, w) => { const m = /^(-[a-z]{1,2}|--[a-z][\w-]*)(?:=(.*))?$/is.exec(w), last = m ? m[1] : out.at(-1)?.split('=')[0] ?? ''; if (!m) out.pop(); const v = m ? m[2] : w; out.push(v === undefined ? last : `${last}=${NUMBER.test(last.replaceAll('_', '-')) && /^\d+(\.\d+)?$/.test(v) ? v : hide(of + last, v)}`); return out; }, []).join(' ');
  const options = flags((NODE_OPTIONS.replace(/--import "[^"]*\/record\/node\.mjs"/, '').match(/(?:[^\s"\\]|\\.|"(?:\\.|[^"\\])*")+/g) ?? []).map(w => w.replace(/\\(.)|"/g, '$1')), 'NODE_OPTIONS ');
  if (options) settings.NODE_OPTIONS = options;
  if (NODE_ENV) settings.NODE_ENV = /^(production|development|test)$/.test(NODE_ENV) ? NODE_ENV : hide('NODE_ENV', NODE_ENV);
  if (UV_THREADPOOL_SIZE) settings.UV_THREADPOOL_SIZE = /^\d{1,4}$/.test(UV_THREADPOOL_SIZE) ? UV_THREADPOOL_SIZE : hide('UV_THREADPOOL_SIZE', UV_THREADPOOL_SIZE);
  return { by: [`Node ${process.version}`, flags(process.execArgv), LIGHT ? 'light' : ''].filter(Boolean).join(' '), settings, marks: Object.fromEntries(Object.entries(hidden).map(([k, v]) => [k, mark(v.join('\n'))])) };
}
const NOTED = noteSettings();
const MOST = +(process.env.PERFLY_MOST ?? 20e6), MOST_STACKS = 250_000, MOST_AWAITS = 100_000, MOST_STATEMENTS = 20_000, W = 5;
const now = () => performance.now();
const START = ATTACH ? now() : 0, ORIGIN = performance.timeOrigin;
const us = ms => Math.round((ORIGIN + ms) * 1000);
const gaps = [];
/** Gives a wrapper the name, the length and the other properties of the call that it stands for. */
const like = (w, f) => Object.defineProperties(w, Object.getOwnPropertyDescriptors(f));
const attempt = (what, f) => { try { f(); } catch (e) { gaps.push(`${what} is not recorded: ${e.message}`); } };

// ---- the log ----
const INIT = 0, BEFORE = 1, AFTER = 2, SETTLE = 3, ROOT = 4, END = 5, SPAN = 6, SPANEND = 7, ASK = 8, GRANT = 9, RELEASE = 10, ENTER = 11, LEAVE = 12, MEMORY = 13, HELD = 14, BACK = 15, CLEAR = 16, FROM = 17, AGAIN = 18;
const CHUNK = W * 65536, log = [new Float64Array(CHUNK)];
let buffers = log[0].byteLength; // our own, which the readings leave out
let cur = log[0], at = 0, count = 0, on = false, writing = false, full = 0; // when the log was full: the recording ends there
function put(op, a, b, c, t) {
  if (writing || full) return;
  if (at === CHUNK) { log.push(cur = new Float64Array(CHUNK)); at = 0; buffers += cur.byteLength; }
  cur[at] = op; cur[at + 1] = a; cur[at + 2] = b; cur[at + 3] = c; cur[at + 4] = t;
  at += W; if (++count === MOST) full = now();
}

// ---- stacks: V8 keeps the frames now and writes the text only when it is read, at exit ----
const errors = [], capture = Error.captureStackTrace;
function stack(below, deep = 16) {
  if (errors.length >= MOST_STACKS) return -1;
  const old = Error.stackTraceLimit, e = {};
  Error.stackTraceLimit = deep; capture(e, below); Error.stackTraceLimit = old;
  return errors.push(e) - 1;
}
/** The program can have a function of its own that makes the text, such as one that maps lines to their source. When it fails, or gives
 *  something else than text, such as the list of calls, we make the text. V8 asks once for each stack, so this cannot wait for the answer. */
function textOf(e) {
  const f = Error.prepareStackTrace; if (typeof f !== 'function') return String(e.stack);
  Error.prepareStackTrace = (e, calls) => { try { const t = f.call(Error, e, calls); if (typeof t === 'string') return t; } catch {} return ['Error', ...calls].join('\n    at '); };
  try { return String(e.stack); } finally { Error.prepareStackTrace = f; }
}

// ---- async steps ----
const types = new Map(), typeNames = [], delays = new Map(), loop = performance.nodeTiming.uvMetricsInfo ? performance.nodeTiming : null;
const typeId = t => { let n = types.get(t); if (n === undefined) { types.set(t, n = typeNames.length); typeNames.push(t); } return n; };
const PROMISE = typeId('PROMISE'), quiet = new Set(['TickObject', 'Microtask'].map(typeId));
// Which ids are promises: one bit each, in pages of a million, so that this takes nothing from the heap of the program.
const pages = [];
function promise(id) { let p = pages[id >>> 20]; if (!p) { p = pages[id >>> 20] = new Uint8Array(1 << 17); buffers += p.byteLength; } p[id >>> 3 & 0x1ffff] |= 1 << (id & 7); }
const isPromise = id => { const p = pages[id >>> 20]; return p !== undefined && (p[id >>> 3 & 0x1ffff] >> (id & 7) & 1) === 1; };
let made = null; const settled = new Set(), ends = new Map(); // the promises made during a timed call, those that settled before it returned, and the span that ends when one settles
function init(id, type, trigger, resource) {
  if (writing) return; if (arming) { ourTimer = id; return; }
  const n = typeId(type);
  if (n === PROMISE) { promise(id); if (made) made.set(resource, id); }
  put(INIT, id, n, trigger, now());
  // A promise that nobody awaits yet has no trigger of its own, and needs no stack.
  const s = quiet.has(n) || (n === PROMISE && (LIGHT || errors.length >= MOST_AWAITS || trigger === executionAsyncId())) ? -1 : stack(init, n === PROMISE ? 10 : 24);
  if (s >= 0 || type === 'Timeout') put(INIT, id, type === 'Timeout' && resource?._repeat ? -2 : -1, s, type === 'Timeout' ? resource?._idleTimeout ?? -1 : -1); // -2: it repeats
}
let deep = 0, began = 0, ran = 0; // how many callbacks run inside each other, when the outer one began, and how long they all ran
/** The steps that are not the program's: the recorder asked for them, or Node did, on its own port to a worker. They can come after all that the program did.
 *  That port is the first resource of a worker. Every other port is the program's. The value: how many ms of the step are not the program's. */
const notTheirs = new Map(), PORT = isMainThread ? -1 : 2;
const hook = createHook({
  init,
  before(id) { if (writing) return; if (!deep++) began = now(); if (id === ourTimer) { inOurs = id; return; } if (id === PORT && executionAsyncResource() instanceof MessagePort) notTheirs.set(id, Infinity); memory(now()); put(BEFORE, id, isPromise(id) || !loop ? -1 : loop.uvMetricsInfo.loopCount, 0, now()); },
  after(id) { if (writing) return; if (deep) deep--; if (id === inOurs) { inOurs = -1; return; } const t = now(); if (!deep) ran += t - began; put(AFTER, id, 0, 0, t); memory(t); if (t > late && !deep && !full) slice(t); },
  promiseResolve(id) { if (!writing) put(SETTLE, id, 0, 0, now()); if (made) settled.add(id); if (ends.has(id)) closeSpan(ends.get(id)); }, // it comes twice for a promise that follows another; the last one counts
  destroy(id) { ends.delete(id); },
});

// ---- roots, spans, holds: used by the hooks below and by the SDK ----
const keys = { map: new Map(), n: 0, get(k) { return this.map.get(k); }, set(k) { this.map.set(k, this.n++); }, delete(k) { this.map.delete(k); } };
let handoffs = 0;
let openRoots = 0; const roots = [], spans = [], holds = [], resources = [];
const inRoot = new AsyncLocalStorage(), inSpan = new AsyncLocalStorage();
const current = () => inRoot.getStore() ?? -1;
// the root of the code that runs now, for the header and the environment of children
const ref = () => { const r = current(); return writing ? undefined : r < 0 ? (roots.length ? undefined : ME + ':command') : `${ME}:${r}`; };
const CHILD = 'PERFLY_CHILD' in process.env; if (isMainThread && !ATTACH) process.env.PERFLY_CHILD = '1'; // every child of a recorded Node has it, also one of spawnSync
const ME = isMainThread ? `${process.pid}` : `${process.pid}-${threadId}`;

function openRoot(kind, name, attrs, parent) { if (writing || full) return -1; const r = roots.push({ kind, name, attrs, parent, failed: false }) - 1; openRoots++; put(ROOT, r, 0, 0, now()); return r; }
function closeRoot(r, failed) { if (writing || r < 0 || roots[r].done) return; roots[r].done = true; openRoots--; roots[r].failed = !!failed; put(END, r, 0, 0, now()); }
function openSpan(name, attrs = {}, line = true) { if (writing || full) return -1; const s = spans.push({ name, attrs, parent: inSpan.getStore() ?? -1, stack: line ? stack(openSpan) : -1 }) - 1; put(SPAN, s, 0, 0, now()); return s; }
const after = new Map(); // by span, what to do when it has ended
/** A timed call gave control back to the code that made it. What that code does next is not the call. */
function back(s) { if (s >= 0) put(BACK, s, 0, 0, now()); }
function closeSpan(s, attrs) { if (writing || s < 0) return; if (attrs) Object.assign(spans[s].attrs, attrs); put(SPANEND, s, 0, 0, now()); const f = after.get(s); if (f) { after.delete(s); f(); } }
function resource(name, kind, capacity) { return resources.push({ name, kind, capacity }) - 1; }
function ask(res) { if (writing || full) return -1; const h = holds.push({ resource: res, stack: stack(ask) }) - 1; put(ASK, h, 0, 0, now()); return h; }
function grant(h) { put(GRANT, h, 0, 0, now()); }
function release(h) { if (h != null && h >= 0) put(RELEASE, h, 0, 0, now()); }
/** A file was opened for writing, or that failed. The handle of a promise is not known: nothing is attached to it. */
function opened(s, fd) { if (s < 0) return; if (fd === undefined) delete spans[s].attrs.write; else writers.set(fd, { s, t: now() }); }
let within = false; // a call of `fs` that is made by another one, such as the open of writeFile
/** Wraps a call that returns a promise or takes a callback last, and times it as a named part. With no label, the call is not recorded.
 *  Each wrapper that passes a call on is written as `perflyCall`: the profiler shows that name, also when the program sees the name of the call. */
const writers = new Map(); // by number, each file that is open for writing: its span, and since when
function timed(owner, method, label) {
  const f = owner?.[method]; if (typeof f !== 'function' || f.__perf) return;
  const w = { perflyCall(...a) {
    if (writing || within) return f.apply(this, a);
    const l = label(a, this); if (!l) return f.apply(this, a);
    const s = openSpan(l[0], l[1]); if (s >= 0 && l[2]) after.set(s, l[2]); const cb = a.at(-1), end = () => closeSpan(s), fs = l[1].io === 'fs';
    if (typeof cb === 'function') { a[a.length - 1] = function (...r) { end(); if (l[1].write) opened(s, r[0] ? undefined : r[1]); return cb.apply(this, r); }; within = fs; try { return f.apply(this, a); } finally { within = false; back(s); } }
    const outer = made, mine = made = new WeakMap(); let r; within = fs; try { r = f.apply(this, a); if (l[1].write && typeof r === 'number') opened(s, r); } catch (e) { end(); if (l[1].write) opened(s); throw e; } finally { made = outer; within = false; back(s); }
    // Nothing is attached to the program's promise: a handler would hide a failure that it does not catch, or change the order.
    const id = r instanceof Promise ? mine.get(r) : undefined;
    // Settled already, such as a call that was cancelled before it began. A promise that follows another settles again later, so it stays in `ends`.
    if (id === undefined || settled.has(id)) end(); if (id !== undefined) ends.set(id, s);
    if (!made) settled.clear();
    return r;
  } }.perflyCall;
  like(w, f); w.__perf = true; owner[method] = w;
}

// ---- what a file call or a command is about. It is decided once, at the call, and never again from the name. ----
// The recorder must not run code of the program: a getter, a proxy or a toString can count, throw, or give another value the next time.
const UNKNOWN = Symbol(), MAC = process.platform === 'darwin', look = statSync, read = readFileSync, clock = Date.now, real = realpathSync.native, QUIET = { throwIfNoEntry: false };
/** What an object of the program has under a name, or UNKNOWN when only its own code can tell. */
function field(o, k) { for (; o !== null && (typeof o === 'object' || typeof o === 'function'); o = Object.getPrototypeOf(o)) { if (isProxy(o)) return UNKNOWN; const d = Object.getOwnPropertyDescriptor(o, k); if (d) return 'value' in d ? d.value : UNKNOWN; } }
const textIn = b => { const t = b.toString(); return Buffer.from(t).equals(b) ? t : undefined; }; // a path can be bytes that are no text
/** The full path that a call names, as the system reads it. Nothing for an open file, and for what is no path. */
function pathOf(p) {
  try {
    if (typeof p === 'object' && p !== null && !isProxy(p)) p = isUint8Array(p) ? textIn(Buffer.from(p)) : Object.getPrototypeOf(p) === URL.prototype ? fileURLToPath(p) : undefined;
    return typeof p !== 'string' || !p || p.includes('\0') ? undefined : isAbsolute(p) ? p : `${folder()}/${p}`;
  } catch {}
}
const folder = process.cwd, tidy = p => { p = resolve(p); return MAC && /^\/private\/(var|tmp|etc)\//.test(p) ? p.slice(8) : p; }; // two names that each Mac has for one folder
let HOME = process.env.PERFLY_HOME; try { HOME = tidy(HOME ?? folder()); } catch { HOME = '/'; } // where the first program of the recording began
/** The one name of a path in a recording: from the folder where it began, else in full. It stays the same when the program goes to another folder. */
const nameOf = p => { p = tidy(p); return p === HOME ? '.' : p.startsWith(HOME + '/') ? p.slice(HOME.length + 1) : p; };

/** By name, a number for what a file or folder holds now. It goes up when it is another one, or when any program has changed it: the system
 *  sets the time of the last change, and no program can set that one. Some clocks for it have steps: up to 10 ms on Linux, and 2 s on some disks. A
 *  second change in one step would not show. So until the step is over, the text of a small file decides, and for others there is no number.
 *  None also for what has no such time: a device, a pipe, a file of the kernel (its size is 0). */
const versions = new Map();
function version(path, name) {
  try {
    const x = look(path, QUIET); if (x && !(x.isDirectory() || x.isFile() && (MAC || x.size))) return;
    let v = versions.get(name); if (!v) versions.set(name, v = { n: 0, ino: -1, dev: 0, size: 0, mode: 0, m: 0, c: 0, text: undefined });
    const ino = x ? x.ino : 0, dev = x ? x.dev : 0, size = x ? x.size : 0, mode = x ? x.mode : 0, m = x ? x.mtimeMs : 0, c = x ? x.ctimeMs : 0, step = c % 1 === 0 ? 2100 : MAC ? 0 : 20, young = x && step && clock() - c < step; let text;
    if (young || v.text !== undefined) { text = !x ? undefined : x.isFile() && size < 1e5 ? read(path, 'utf8') : '\ufffd'; if (text?.includes('\ufffd')) { v.ino = -1; v.text = undefined; return; } } // bytes that are no text can not be compared as text
    if (v.ino !== ino || v.c !== c || v.size !== size || v.mode !== mode || v.m !== m || v.dev !== dev || v.text !== undefined && v.text !== text) { v.n++; v.ino = ino; v.dev = dev; v.size = size; v.mode = mode; v.m = m; v.c = c; }
    v.text = young ? text : undefined; return v.n;
  } catch {}
}

// A number for each other text or object. It has a meaning only in this process, so a recording holds no value of the environment, and no hash of one.
const ids = new Map(), objects = new WeakMap(); let others = 0;
const idOf = k => { const m = k && typeof k === 'object' ? objects : ids; let n = m.get(k); if (n === undefined) m.set(k, n = ++others); return n; };
const environment = pairs => idOf(pairs.slice().sort().join('\0')), own = () => Object.entries(process.env).map(([k, v]) => `${k}=${v}`);
/** A command as Node gives it to the system: its text, its facts, and `key`, a number for all that decides its answer: each argument in full, the
 *  folder, the environment, the user and the input. No key when one of them is not known. */
function command(o) {
  const [file, args, dir, env, uid, gid] = ['file', 'args', 'cwd', 'envPairs', 'uid', 'gid'].map(k => field(o, k));
  const list = l => Array.isArray(l) && !isProxy(l) ? Array.from({ length: l.length }, (_, i) => field(l, i)) : undefined, A = args == null ? [] : list(args), E = env == null ? own() : list(env);
  const word = x => typeof x === 'string' ? x : '?', text = [typeof file === 'string' && file ? file : 'a command', ...(A ?? []).slice(1).map(word)].join(' '), attrs = { io: 'child' };
  let key; try {
    const at = real(dir == null ? folder() : pathOf(dir)), name = nameOf(at); if (name !== '.') attrs.cwd = name;
    if ([file, ...A, ...E].every(x => typeof x === 'string') && [uid, gid].every(x => x == null || typeof x === 'number')) { key = [file, A, at, environment(E), uid, gid]; }
  } catch {}
  return { text: text.slice(0, 300), attrs, key };
}
let whole = false; // each way to start a command is seen
/** The key, when nothing can reach the command that is not in it. `stdio`: as Node gives it to the system. */
function keyOf({ key }, stdio) {
  if (!whole || !key || !Array.isArray(stdio) || !stdio.every((x, i) => x.type === 'ignore' || i < 3 && x.type === 'pipe' || (i === 1 || i === 2) && (x.type === 'inherit' || x.type === 'fd' && x.fd < 3))) return {};
  try { const { input } = stdio[0]; return { key: idOf(JSON.stringify([...key, input && process.getBuiltinModule('crypto').hash('sha256', input)])) }; } catch { return {}; }
}

/** A statement of a database that answers at once. A loop can send one 60,000 times. So the same one sent again, with nothing else in the log
 *  since then, is one span: `times` it was sent, and `us` in the calls. */
let sent = {}, statements = 0;
const sqlOf = q => { const t = typeof q === 'string' ? q : field(q, 'text'); return typeof t === 'string' && t.trim() ? t : 'a statement'; };
function query(owner, method, of) {
  const f = owner?.[method]; if (typeof f !== 'function' || f.__perf) return;
  const w = { perflyQuery(...a) {
    if (writing) return f.apply(this, a);
    const [text, db] = of(this, a), more = sent.mark === count && sent.text === text && sent.db === db, t = now();
    if (!more) sent = { text, db, mark: -1, s: openSpan(text, { io: 'db', db: idOf(db), times: 0, us: 0 }, ++statements <= MOST_STATEMENTS) };
    const x = sent;
    try { return f.apply(this, a); } finally {
      if (x.s >= 0 && !writing) { const e = now(), k = spans[x.s].attrs; k.times++; k.us += (e - t) * 1000; if (more && x.mark === count) cur[at - 1] = e; else put(SPANEND, x.s, 0, 0, e); x.mark = count; }
    }
  } }.perflyQuery;
  like(w, f); w.__perf = true; owner[method] = w;
}

function hooks() {
  const { resolve: url } = { resolve: s => String(s).split('?')[0].split('/').map(p => /^\d+$|^[0-9a-f]{8,}$|^[0-9a-f-]{32,}$/i.test(p) ? ':id' : p).join('/').replace(/[^/]+(\.(?:js|mjs|ts|tsx|jsx|css|map|svg|png|jpe?g|webp|gif|ico|woff2?|ttf))$/, '*$1') }; // files of one folder are one kind
  subscribe('http.server.request.start', ({ request: q, response: s }) => {
    if (writing || full) return;
    const r = openRoot('http', `${q.method} ${url(q.url)}`, { url: q.url }, q.headers['x-perfly-root']);
    inRoot.enterWith(r); inSpan.enterWith(-1);
    // Nobody waits for the end of an event stream. It is usable when it opens.
    const head = s.writeHead; s.writeHead = like({ perflyCall(...a) { const out = head.apply(this, a); if (/^content-type: *text\/event-stream/im.test(s._header)) { roots[r].attrs.stream = 'open'; closeRoot(r, false); } return out; } }.perflyCall, head);
    s.once('finish', () => { roots[r].attrs.status = s.statusCode; closeRoot(r, s.statusCode >= 500); });
    s.once('close', () => { if (!s.writableFinished && !roots[r].done) { roots[r].attrs.closed = 'by the client'; closeRoot(r, true); } });
  });
  const calls = new WeakMap(), begin = (q, name) => calls.set(q, openSpan(name, { io: 'net' })), end = q => { const s = calls.get(q); if (s != null) { calls.delete(q); closeSpan(s); } };
  subscribe('undici:request:create', ({ request: q }) => { begin(q, `${q.method} ${q.origin}${url(q.path)}`); const r = ref(); if (r && /\/\/(localhost|127\.|\[::1)/.test(q.origin)) q.addHeader('x-perfly-root', r); });
  for (const c of ['undici:request:trailers', 'undici:request:error']) subscribe(c, ({ request: q }) => end(q));
  subscribe('http.client.request.created', ({ request: q }) => { const r = ref(); if (r && /^(localhost|127\.|::1)/.test(q.host) && !q.headersSent) q.setHeader('x-perfly-root', r); }); // at `start` the headers are sent
  subscribe('http.client.request.start', ({ request: q }) => begin(q, `${q.method} ${q.host}${url(q.path)}`));
  subscribe('http.client.response.finish', ({ request: q }) => end(q));

  const get = process.getBuiltinModule, fs = get('fs');
  // Every call that changes a file, so that a command after it is known to be a new one. What goes through an open file is not seen, only that it was opened for that.
  const CHANGES = /^(writeFile|appendFile|copyFile|cp|rename|rm|rmdir|unlink|mkdir|mkdtemp(Disposable)?|link|symlink|truncate|open|l?utimes|l?chmod|l?chown)(Sync)?$/, writes = f => typeof f === 'number' ? (f & 0xe03) !== 0 : typeof f === 'string' && !/^rs?$/.test(f); // 0xe03: write, create, empty
  /** What else decides the answer of a read. Nothing when it is not known. */
  const how = (m, o) => {
    if (m === 'access') return o === undefined || typeof o === 'number' ? `${o ?? 0}` : undefined;
    const [e, flag, types, deep, big] = typeof o === 'string' ? [o] : ['encoding', 'flag', 'withFileTypes', 'recursive', 'bigint'].map(k => field(o, k));
    if ((e != null && typeof e !== 'string') || (flag != null && flag !== 'r') || deep || [types, big].includes(UNKNOWN)) return; // a list of all below can change with no change of the folder
    return `${m === 'stat' ? '' : (e ?? '').toLowerCase().replace('utf-8', 'utf8')}${types ? ' types' : ''}${big ? ' bigint' : ''}`;
  };
  attempt('File names', () => { for (const [o, asks] of [[fs.promises, /^(readFile|readdir|stat|access)$/], [fs, /^(readFile|readdir)(Sync)?$/]]) for (const m of Object.keys(o)) if (asks.test(m) || CHANGES.test(m)) timed(o, m, a => {
    const write = /^open/.test(m) && writes(a[1]), read = asks.test(m); if (o === fs && /^open/.test(m) && !write) return;
    const path = pathOf(a[0]); if (m === 'readFileSync' && (typeof a[0] === 'string' ? /^file:|node_modules/.test(a[0]) : path && !isUint8Array(a[0]))) return; // Node loads modules with it
    const name = path && nameOf(path), attrs = { io: 'fs', ...(write ? { write: 1 } : {}) }, text = `${m} ${name ?? 'an open file'}`;
    if (read) {
      const h = path && how(m.replace('Sync', ''), a[1]), v = h === undefined ? undefined : version(path, name); if (h) attrs.how = h;
      if (typeof a[1] === 'object' && a[1] && writes(field(a[1], 'flag'))) attrs.write = 1; // it makes or empties the file
      return [text, attrs, v && (() => { if (version(path, name) === v) attrs.v = v; })]; // changed while it was read: nobody knows which one it got
    }
    return [text, attrs];
  }); });
  attempt('Closed files', () => { for (const m of ['close', 'closeSync']) {
    const f = fs[m], w = { perflyCall(...a) { const o = writers.get(a[0]); if (o && !writing) { writers.delete(a[0]); spans[o.s].attrs.open = Math.round((now() - o.t) * 1000); } return f.apply(this, a); } }.perflyCall;
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(f)); fs[m] = w;
  } });
  attempt('Child processes', () => {
    const P = get('child_process').ChildProcess.prototype, spawn = P.spawn, w = { perflyCall(...a) {
      if (writing || typeof field(this, 'once') !== 'function') return spawn.apply(this, a);
      const o = a[0], c = command(o), s = openSpan(c.text, c.attrs), r = ref(), env = field(o, 'envPairs');
      if (r && Array.isArray(env) && !isProxy(env)) env.push(`PERFLY_ROOT=${r}`);
      let input; this.once('exit', code => closeSpan(s, { exit: code ?? 'signal', ...(input?.bytesWritten || input?.writableLength ? {} : keyOf(c, field(o, 'stdio'))) })); this.once(errorMonitor, () => closeSpan(s));
      try { const out = spawn.apply(this, a); input = this.stdin; if (s >= 0 && this.pid) spans[s].attrs.pid = this.pid; if (this.pid) for (const x of [this, ...this.stdio ?? []]) { const id = x?._handle?.getAsyncId?.(); if (id > 0) put(FROM, id, this.pid, 0, now()); } return out; } catch (e) { closeSpan(s); throw e; }
    } }.perflyCall;
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(spawn)); P.spawn = w;
  });
  attempt('The end of timers', () => { // async_hooks tells it later, and not who did it
    const timers = get('node:timers'), t = later(() => {}, 0), ID = Object.getOwnPropertySymbols(t).find(s => s.description === 'asyncId'); clearTimeout(t); if (!ID) throw new Error('this Node keeps no number in a timer');
    for (const m of ['clearTimeout', 'clearInterval']) {
      const f = timers[m], w = like({ perflyCall(t) { if (!writing && t) { if (typeof t === 'number' || typeof t === 'string') put(CLEAR, +t, 0, 0, now()); else if (typeof t === 'object' && !isProxy(t) && t._destroyed === false) put(CLEAR, t[ID], 1, 0, now()); } return f(t); } }.perflyCall, f);
      if (globalThis[m] === f) globalThis[m] = w; timers[m] = w;
    }
    const T = Object.getPrototypeOf(t), f = T.refresh; // in its own turn it makes a timer repeat. Node calls it for each piece of data of a socket: that needs no entry
    T.refresh = like({ perflyCall() { if (!writing && this[ID] === executionAsyncId()) put(AGAIN, this[ID], 0, 0, now()); return f.call(this); } }.perflyCall, f);
  });
  attempt('Commands that the program waits for', () => {
    // execSync, execFileSync and spawnSync all end here, where Node has read the options of the program, once.
    const warn = process.emitWarning, held = []; let B; process.emitWarning = (...a) => { held.push(a); }; try { B = process.binding('spawn_sync'); } finally { process.emitWarning = warn; }
    if (held.length) { const b = process.binding; process.binding = like({ perflyCall(...a) { process.binding = b; for (const h of held) process.emitWarning(...h); return b.apply(this, a); } }.perflyCall, b); } // with --pending-deprecation the first use warns: that is the program's
    const f = B.spawn, w = { perflyWait(o) { // the profiler shows this name: the thread waits for the child here
      if (writing) return f.call(this, o);
      const c = command(o), s = openSpan(c.text, c.attrs), k = keyOf(c, o.stdio); let r;
      try { return r = f.call(this, o); } finally { closeSpan(s, { exit: r?.error ? 'error' : r?.status ?? 'signal', ...k }); }
    } }.perflyWait;
    B.spawn = like(w, f); whole = true;
  });
  attempt('SQLite statements', () => {
    // Some versions of Node warn when it is loaded. We load it for every program, so the warning waits until the program uses it.
    const warn = process.emitWarning, held = [], late = () => { for (const a of held.splice(0)) process.emitWarning(...a); };
    let q; process.emitWarning = (...a) => { held.push(a); }; try { q = get('node:sqlite'); } finally { process.emitWarning = warn; }
    if (!q) return;
    const sql = new WeakMap(), D = q.DatabaseSync.prototype, prep = D.prepare, store = D.createTagStore; let tags = false;
    D.prepare = like({ perflyQuery(t, ...a) { late(); const s = prep.call(this, t, ...a); sql.set(s, [t, this]); return s; } }.perflyQuery, prep);
    query(D, 'exec', (d, a) => { late(); return [sqlOf(a[0]), d]; });
    for (const m of ['applyChangeset', 'deserialize']) query(D, m, d => [m, d]);
    for (const m of ['all', 'get', 'run', 'iterate']) query(q.StatementSync.prototype, m, s => sql.get(s) ?? ['statement', q]);
    if (store) D.createTagStore = like({ perflyQuery(...a) { const s = store.apply(this, a); if (!tags) { tags = true; for (const m of ['all', 'get', 'run', 'iterate']) query(Object.getPrototypeOf(s), m, (x, a) => [a[0]?.join?.('?') ?? 'statement', x]); } return s; } }.perflyQuery, store);
  });
  syncBuiltinESMExports();

  const known = {
    'better-sqlite3'(D) { const S = new D(':memory:').prepare('select 1').constructor.prototype; for (const m of ['all', 'get', 'run', 'iterate']) query(S, m, s => [s.source, s.database]); query(D.prototype, 'exec', (d, a) => [sqlOf(a[0]), d]); },
    pg(pg) { timed(pg.Client.prototype, 'query', (a, c) => [sqlOf(a[0]), { io: 'db', db: idOf(`${c.host}:${c.port}/${c.database}`) }]); },
    'pg-pool'(P) {
      const C = P.prototype.connect, pools = new WeakMap();
      P.prototype.connect = like({ perflyCall(cb) {
        if (!pools.has(this)) pools.set(this, resource('pg pool', 'pool', this.options.max));
        const h = ask(pools.get(this)), got = c => { grant(h); const rel = c.release; c.release = like({ perflyCall(...a) { release(h); c.release = rel; return rel.apply(this, a); } }.perflyCall, rel); return c; };
        if (cb) return C.call(this, (e, c, d) => { if (c) { got(c); d = c.release; } cb(e, c, d); });
        return C.call(this).then(got);
      } }.perflyCall, C);
    },
  };
  attempt('Database libraries', () => { const load = Module._load; Module._load = like({ perflyCall(name, ...a) { const m = load.call(this, name, ...a), k = known[name]; if (k) { delete known[name]; attempt(name, () => k(m)); } return m; } }.perflyCall, load); });
}

// ---- CPU samples, on a clock of their own ----
let session, began0 = 0;
const post = (m, p) => { let r, e; session.post(m, p, (x, y) => { e = x; r = y; }); if (e) throw new Error(e.message); return r; };
/** With these settings Node loads certificates on threads of its own while the program starts. If the profiler's signals come at the same
 *  time, macOS can lose the wake-up of a lock in OpenSSL, and the program hangs for ever (19 of 400 starts on a busy Mac). So that load ends first. */
function certificates() {
  if (!process.env.NODE_USE_SYSTEM_CA && !process.env.NODE_EXTRA_CA_CERTS && !/--use-(system|openssl)-ca/.test(`${process.execArgv} ${process.env.NODE_OPTIONS}`)) return;
  const tls = process.getBuiltinModule('tls'); for (const k of ['bundled', 'system', 'extra']) try { tls.getCACertificates?.(k); } catch {}
}
function profile() { certificates(); session = new Session(); session.connect(); post('Profiler.enable'); post('Profiler.setSamplingInterval', { interval: +(process.env.PERFLY_INTERVAL ?? 1000) }); began0 = now(); post('Profiler.start'); }

// ---- memory: a reading (1 us) between two steps, when the last one is over 1 ms old. The collector's own numbers fill the time inside a long step. ----
let readAt = -Infinity, reads = 0, collector;
function memory(t) { if (writing || t - readAt < (reads < 50_000 ? 1 : 20)) return; readAt = t; reads++; const m = process.memoryUsage(); put(MEMORY, m.rss, m.heapUsed, m.external - buffers, t); put(HELD, m.heapTotal, 0, 0, t); if (t - lowAt > 500) { lowAt = t; low = [m.heapUsed, low[0]]; } else if (m.heapUsed < low[0]) low[0] = m.heapUsed; }
function heap() { collector = new GCProfiler(); collector.start(); if (LIGHT) return; sample(); sliceAt = now(); }

/** Who makes objects, in slices, so that each allocation has a time range. V8 ends a slice with one full collection. It is ours, not the
 *  program's: the recording says when we held the thread, and its readers never blame the program for that time. What the collection left is a
 *  real reading of the heap.
 *  Cost: a slice begins only when its likely cost and that of all before it are at most 1.5% of the time so far, so that one that takes longer
 *  still stays under 2% in nearly all recordings. A busy machine can make one take three times as long. Then the next ones wait, and only a recording that ends soon after it is over 2%.
 *  The first has nothing to go by, so it counts 5 ms and 0.2 ms for each MB on the heap, our own part included. What costs time is what stays. So later ones go by what the last one left and an eighth of the rest. Their rate is one and a half times the middle one of the last three: one slow one says little, and what it took is counted anyway.
 *  The gap also grows with the time so far, so that an hour has a few hundred slices.
 *  When it is due, it waits a quarter of a second for an idle loop with no open event, then for an idle loop. A program that is never idle gets its
 *  slice after one second, between two callbacks. */
const FIRST = 1000, GAP = 500, SHARE = 0.015, slices = [], rates = [];
const sample = () => post('HeapProfiler.startSampling', { samplingInterval: 131072, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
let sliceAt = 0, spent = 0, stays = 0, late = Infinity, dueAt = -1, seen = 0, lookAt = -Infinity, ranAt = 0;
/** The least on the heap in this half second and in the one before. The time of a collection goes by what lives, and garbage can be most of the heap. */
let low = [Infinity, Infinity], lowAt = -Infinity;
/** The earliest time for the next slice. */
function due(t) {
  const mb = Math.min(process.memoryUsage().heapUsed, ...low) / 1e6, cost = rates.length ? 1 + (stays + Math.max(0, mb - stays) / 8) * 1.5 * [...rates].sort((x, y) => x - y)[rates.length - 1 >> 1] : 5 + mb * 0.2, past = t - START;
  // While the program did nothing at all, there is little to tell.
  return Math.max(START + FIRST, sliceAt + Math.max(GAP, past / (count === seen ? 10 : 40)), START + (spent + cost) / SHARE);
}
/** Our timer: the hooks leave it out, and it does not keep the program alive. */
let timer, arming = false, ourTimer = -1, inOurs = -1;
function arm(ms) { arming = true; try { timer = later(perhaps, ms).unref(); } finally { arming = false; } }
/** `quiet`: nothing much ran since the last time. */
function perhaps() {
  if (writing || full) return;
  const t = now(), quiet = t - lookAt < 300 && ran - ranAt < 2; lookAt = t; ranAt = ran; // Node's own idle time is wrong here: the signals of the CPU sampler cut it
  const at = due(t); if (t < at) { dueAt = -1; late = at + 1200; return arm(Math.min(at - t, 250)); }
  if (dueAt < 0) dueAt = t;
  const waited = t - dueAt; if (quiet && (!openRoots || waited > 250) || waited > 1000) { slice(t); if (late === Infinity) return; }
  arm(15);
}
function slice(t) {
  const at = due(t); late = at + 1200; if (t < at) return;
  try {
    const m = process.memoryUsage(), a = now(); put(MEMORY, m.rss, m.heapUsed, m.external - buffers, a); put(HELD, m.heapTotal, 0, 0, a); if (full) return;
    const head = pack(post('HeapProfiler.stopSampling').profile.head); sample();
    const heap = process.memoryUsage().heapUsed, end = now(); // with what the answer of the profiler left on it
    slices.push({ t0: sliceAt, t1: a, end, heap, before: m.heapUsed, head }); buffers += head.byteLength;
    spent += end - a; stays = heap / 1e6; rates.unshift((end - a) / stays); rates.length = Math.min(3, rates.length); sliceAt = readAt = end; dueAt = -1; seen = count;
  } catch (e) { late = Infinity; gaps.push(`What makes objects is recorded only until ${Math.round(t - START)} ms: ${e.message}`); }
}

/** Our own objects are in the heap of the program: the spans with their names, and the stacks, which keep their functions and the objects of
 *  those alive until their text is made. Both move to buffers, which are not in the heap, and a collection after each step tells how much
 *  it was, so that it can be taken off. */
let heldSpans = 0, heldStacks = 0, gcStats = [];
const pack = x => Buffer.from(JSON.stringify(x)); // a function of its own: here the text would stay alive during the next collection
/** What is on the heap after a full collection. The inspector's own command collects later, not now. */
function used() { setFlagsFromString('--expose-gc'); try { runInNewContext('gc')(); } finally { setFlagsFromString('--no-expose-gc'); } return process.memoryUsage().heapUsed; }
function measure() {
  gcStats = collector.stop().statistics; const n = errors.length, lists = [spans, roots, holds]; if (!n) return;
  if (process.memoryUsage().heapUsed > 1e9) throw new Error('the heap is over 1 GB. Its numbers include the recorder');
  const h0 = used(), saved = lists.map(pack);
  for (const l of lists) l.length = 0; ends.clear(); after.clear(); versions.clear(); ids.clear();
  try {
    const h1 = used(), ids = new Map(), which = new Uint32Array(n);
    for (let i = 0; i < n; i++) { const t = textOf(errors[i]); let k = ids.get(t); if (k === undefined) ids.set(t, k = ids.size); which[i] = k; }
    const texts = pack([...ids.keys()]); ids.clear(); errors.length = 0;
    heldSpans = Math.max(0, h0 - h1); heldStacks = Math.max(0, h1 - used());
    const made = JSON.parse(texts).map(stack => ({ stack })); for (const k of which) errors.push(made[k]);
  } finally { lists.forEach((l, i) => { for (const x of JSON.parse(saved[i])) l.push(x); }); }
}

const pauses = [], KIND = { 1: 'minor', 4: 'major', 8: 'incremental', 16: 'weak callbacks' };

let idle; // when Node last had nothing more to wait for
let stopped = false; // by a signal: a server, or a command that somebody gave up on
function finish(signal) {
  if (signal) notTheirs.set(executionAsyncId(), Infinity); // no listener of the program has this signal
  if (writing || !on) return; readAt = -Infinity; memory(now()); writing = true; if (typeof signal === 'string') stopBy(signal);
  const end = full || now(), last = executionAsyncId(); clearTimeout(timer);
  attempt('The recording', () => {
    hook.disable();
    if (!LIGHT) attempt('What makes objects', () => { slices.push({ t0: sliceAt, t1: end, head: pack(post('HeapProfiler.stopSampling').profile.head) }); }); // before our own work makes objects
    attempt('The part of the recorder in the heap', measure);
    const text = JSON.stringify(build(end, last));
    mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, `proc-${ME}.json`), text);
  });
  delete globalThis[Symbol.for('perfly')]; session?.disconnect(); log.length = errors.length = 0; spans.length = 0; ends.clear(); slices.length = 0; // an attached program goes on
  if (gaps.some(g => g.startsWith('The recording'))) { try { writeFileSync(join(OUT, `failed-${ME}.txt`), gaps.join('\n')); } catch {} return; }
  if (READER && wanted && isMainThread && !((CHILD || process.env.PERFLY_ROOT) && end < SHORT)) snapshot();
}

/** What is on the heap, after the recording is safe in its file, so that neither its time nor its memory is in it. A snapshot holds the text of
 *  the program. So its file has no name while it is written: it is gone when the last process that has it open ends, also when that is
 *  killed. Another process turns it into sums, so the program waits only until it is written. `busy-*` tells perfly whom to wait for. */
const READER = process.env.PERFLY_HEAP, STOP = process.env.PERFLY_HEAP_WHEN; // the Node that runs perfly
/** A program that ends by itself has no snapshot unless somebody asked. A SIGTERM to a child counts only when perfly stops the program. It makes the file STOP then:
 *  another one comes from the program itself, such as a test that ends its server, and that would wait for the snapshot. Decided when the signal comes: the program can take
 *  long to end, and get another signal. */
let wanted = !STOP;
function stopBy(s) { stopped = true; wanted ||= s !== 'SIGTERM' || !(CHILD || process.env.PERFLY_ROOT) || existsSync(STOP); }
const SHORT = 1000; // A child that lived for less than SHORT ms has no snapshot: its parent would wait for it
function snapshot() {
  const busy = join(OUT, `busy-${ME}`), file = join(OUT, `heap-${ME}`); let fd;
  const failed = why => writeFileSync(`${file}.json`, JSON.stringify({ failed: why }));
  try {
    writeFileSync(busy, `${process.pid}`);
    if (used() > 1e9) return failed('it is over 1 GB'); // without what making the recording left behind
    fd = openSync(file, 'wx+', 0o600); unlinkSync(file); writeHeapSnapshot(`/dev/fd/${fd}`);
    const reader = spawn(READER, ['--import', new URL('../bin.js', import.meta.url).href, join(import.meta.dirname, '../src/read-heap.ts'), OUT, ME, `${process.pid}`], { detached: true, stdio: ['ignore', 'ignore', 'ignore', fd], env: {} });
    reader.on('error', () => {}); reader.unref(); if (!reader.pid) return failed('its reader did not start');
    writeFileSync(busy, `${reader.pid}`);
  } catch (e) { try { failed(`it was not written (${e.code ?? e.name})`); } catch {} } finally { if (fd !== undefined) closeSync(fd); }
}

// ---- at exit: the log becomes nodes and runs ----
const NET = /^(TCP|TLS|UDP|HTTP|JSSTREAM)/, FS = /^(FS|FILEHANDLE|STATWATCHER)/, POOL = /^(PBKDF2|SCRYPT|RANDOMBYTES|KEYPAIRGEN|HASHREQ|SIGNREQ|CIPHERREQ|DERIVEBITS|CHECKPRIME|ZLIB|ARGON2)/, SHARED = /^(TCPWRAP|TLSWRAP|TCPSERVERWRAP|TTYWRAP|UDPWRAP)$/;
function kindOf(type) {
  if (type === 'Timeout') return ['timer'];
  if (type === 'TickObject' || type === 'Microtask') return ['tick'];
  if (type === 'Immediate') return ['immediate'];
  const io = NET.test(type) ? 'net' : FS.test(type) ? 'fs' : /ADDRINFO|QUERY.*WRAP|CARES/.test(type) ? 'dns' : /^PROCESSWRAP|^PIPE/.test(type) ? 'child' : POOL.test(type) ? 'threadpool' : null;
  return io ? ['io', io] : /WRAP$|REQ$|^WORKER|^MESSAGEPORT|^FSEVENT|^DIRHANDLE/.test(type) ? ['io', 'other'] : ['tick'];
}

/** Joins the microtasks of one burst. A microtask runs because something in its own burst let it go, and all of that goes back to the
 *  callback that began the burst. So a stretch of one root with no gap has one cause, and one run says as much about waits as a
 *  thousand do. A step that began to wait clearly later than the callback's own node stays: until then the code ran. What is lost is the line of each await in between, and the split between the request's own code and
 *  the queue behind that same code; the samples still name the functions. */
const SMALL = +(process.env.PERFLY_SMALL ?? 150_000);
function compact(nodes, runs, roots, spans, timers) {
  const into = new Int32Array(nodes.length).fill(-1), times = new Uint32Array(nodes.length), keep = new Uint8Array(nodes.length);
  for (const r of runs) times[r.node]++;
  const out = []; let last;
  for (const r of runs.sort((a, b) => a.t0 - b.t0)) {
    const n = nodes[r.node], p = nodes[n.trigger], near = last && r.t0 - last.t1 <= 20;
    if (near && times[r.node] === 1 && (n.kind === 'reaction' || n.kind === 'tick') && n.hold === undefined && nodes[last.node].root === n.root && (n.init >= last.t0 || n.init - nodes[last.node].init <= 50) && (p ? p.settled >= last.t0 && nodes[p.settler]?.root === n.root : n.init >= last.t0 && nodes[n.creator]?.root === n.root)) { into[r.node] = last.node; last.t1 = Math.max(last.t1, r.t1); }
    else out.push(last = r);
  }
  const to = n => n < 0 ? -1 : into[n] < 0 ? n : into[n]; // a run is joined to one that stays, so one step is enough
  runs.length = 0; for (const r of out) { runs.push(r); keep[r.node] = 1; }
  nodes.forEach((n, i) => { n.creator = to(n.creator); n.settler = to(n.settler); if (into[i] < 0 && ['io', 'timer', 'entry'].includes(n.kind) && !/^FILEHANDLE/.test(n.type)) keep[i] = 1; });
  const todo = [], need = n => { todo.push(n); while (todo.length) { const i = todo.pop(); if (i >= 0 && !keep[i]) { keep[i] = 1; todo.push(nodes[i].creator, nodes[i].trigger, nodes[i].settler); } } };
  nodes.forEach((n, i) => { if (keep[i]) for (const k of [n.creator, n.trigger, n.settler]) need(k); });
  for (const r of roots) if (r) { r.first = to(r.first); r.last = to(r.last); need(r.first); need(r.last); }
  for (const s of spans) if (s) { s.node = to(s.node); need(s.node); }
  timers.last = to(timers.last); need(timers.last); for (const e of timers.ended) { e[2] = to(e[2]); need(e[2]); }
  const at = new Int32Array(nodes.length).fill(-1); let n = 0;
  for (let i = 0; i < nodes.length; i++) if (keep[i]) { at[i] = n; // a joined step can still be the promise that another one waits for
    nodes[n++] = nodes[i]; }
  nodes.length = n; const id = i => i < 0 ? -1 : at[i];
  for (const x of nodes) { x.creator = id(x.creator); x.trigger = id(x.trigger); x.settler = id(x.settler); }
  for (const r of runs) r.node = id(r.node);
  for (const r of roots) if (r) { r.first = id(r.first); r.last = id(r.last); }
  for (const s of spans) if (s) s.node = id(s.node);
  timers.last = id(timers.last); for (const e of timers.ended) { e[0] = id(e[0]); e[2] = id(e[2]); } for (const c of timers.child) c[0] = id(c[0]); timers.open = timers.open.map(id);
}

function build(end, last) {
  const nodes = [], runs = [], byId = new Map(), T = 0, frames = [], stacks = [], samples = [], recorder = [], readings = [], ownAt = [], allocs = []; let taken = 0, begun = 0; // how many stacks and spans there are so far, and our own bytes at each reading
  const text = new Map(), frameIds = new Map(), stackIds = new Map(), home = import.meta.url, folder = u => new URL(u, home).href.replace('file://', ''), OURS = folder('.'), SDK = folder('../sdk/'), mine = f => frames[f].file.startsWith(OURS);
  // `begins`: this is the place where the function begins, and not a line of it that made a call. Two functions of a bundle can have one name.
  const frame = (name, file, line, col, begins = false) => {
    file = file.replace(/^file:\/\//, ''); const k = `${name}\t${file}\t${line}\t${col}\t${begins}`; let f = frameIds.get(k);
    if (f === undefined) { f = frames.push({ name: name || '(anonymous)', file, line, kind: !file || /^node:|^native|^wasm:/.test(file) ? 'sys' : /node_modules|perfly\/sdk\//.test(file) || file.startsWith(SDK) ? 'lib' : 'own', ...(col > 0 && file ? { col } : {}), ...(begins && name && file ? { def: line } : {}) }) - 1; frameIds.set(k, f); }
    return f;
  };
  const stackOf = l => { const k = l.join(); let s = stackIds.get(k); if (s === undefined) stackIds.set(k, s = stacks.push(l) - 1); return s; };
  const parsed = i => {
    if (i < 0) return -1; const t = textOf(errors[i]); if (text.has(t)) return text.get(t);
    const l = []; for (const x of t.split('\n')) { if (x.includes(home)) continue; const m = /^\s+at (?:(async )?(.*?) \()?(?:async )?(.+?):(\d+):(\d+)\)?$/.exec(x); if (m && !/^node:internal\/(async_hooks|timers|promise)/.test(m[3])) l.unshift(frame((m[2] ?? '').replace(/^Object\.|^new /, ''), m[3], +m[4], +m[5])); }
    const s = l.length ? stackOf(l) : -1; text.set(t, s); return s;
  };
  const make = (kind, type, t, creator, root, io) => nodes.push({ kind, type, init: us(t), creator, trigger: -1, root, stack: -1, settled: -1, settler: -1, delay: -1, ...(io ? { io: { kind: io, detail: '' } } : {}) }) - 1;

  // `stackNow` holds the nodes that run now. A run inside another run (AsyncResource, a request that starts inside the socket's
  // callback) becomes its own node, made by the outer one at that moment, and what follows in the outer run becomes another.
  const boot = make('entry', 'program start', START, -1, -1), stackNow = ATTACH ? [] : [{ id: 1, exec: 1, node: boot, root: -1 }], R = roots.map(() => null), S = [], H = holds.map(() => null);
  byId.set(1, boot); const ended = new Map(), lastOf = new Map(); let following = -1, burst = 0; // when each node last stopped, and the last node of each root
  const repeats = new Set(), again = new Set(), cleared = new Map(), children = [];
  let ran = boot, open = ATTACH ? null : { node: boot, t0: 0, turn: 0 }, turn = 0, booting = !ATTACH;
  const close = t => { if (open) { if (t > open.t0) { runs.push({ node: open.node, thread: T, t0: us(open.t0), t1: us(t), turn: open.turn }); ended.set(ran = open.node, us(t)); lastOf.set(nodes[open.node].root, open.node); } open = null; } };
  const start = (node, t) => { open = { node, t0: t, turn }; };
  const top = () => stackNow.at(-1);
  // Node goes on with loading modules from native code, with no context. Until the event loop starts, that is still the start of the program.
  const loopAt = performance.nodeTiming.loopStart, starting = t => !ATTACH && (loopAt < 0 || t < loopAt);
  const inner = (id, exec, type, root, t) => { const n = make('tick', type, t, top()?.node ?? (starting(t) ? boot : -1), root); close(t); stackNow.push({ id, exec, node: n, root }); start(n, t); return n; };
  for (const [ci, c] of log.entries()) for (let i = 0; i < (ci === log.length - 1 ? at : CHUNK); i += W) {
    const op = c[i], a = c[i + 1], b = c[i + 2], x = c[i + 3], t = c[i + 4];
    switch (op) {
      case INIT: {
        if (b < 0) { if (x >= taken) taken = x + 1; const n = nodes[byId.get(a)]; n.stack = parsed(x); if (b === -2) repeats.add(byId.get(a)); n.delay = t < 0 ? -1 : Math.round(t * 1000); break; }
        const type = typeNames[b], [kind, io] = b === PROMISE ? ['reaction'] : kindOf(type), from = top() ?? { node: starting(t) ? ran : -1, root: -1, exec: 0 };
        const n = make(kind, type, t, from.node, SHARED.test(type) ? -1 : from.root, io); byId.set(a, n);
        if (b === PROMISE && x !== from.exec) { const q = nodes[n].trigger = byId.get(x) ?? -1; if (following >= 0 && top()?.node === following && q >= 0) { const by = nodes[q].creator, e = ended.get(by); if (by >= 0 && nodes[by].root === nodes[following].root && e >= us(burst) - 1000) { nodes[following].creator = by; nodes[following].init = e; } following = -1; } }
        break;
      }
      case BEFORE: {
        if (b >= 0) turn = b;
        let n = byId.get(a); if (n === undefined) byId.set(a, n = starting(t) ? make('tick', 'program start', t, ran, -1) : make('entry', 'unknown', t, -1, -1));
        if (booting) { booting = false; close(t); stackNow.length = 0; }
        // `return promise` in an async function makes V8 run the function's own promise once, to follow the returned one. No hook says who
        // caused that run. It is the code that returned: the last run of this root, or better, the run that made the followed promise.
        again.delete(n); const p = nodes[n]; following = -1;
        if (!stackNow.length && b < 0) { if (!burst) burst = t; } else burst = 0;
        if (p.type === 'PROMISE' && (p.trigger < 0 || ended.has(n))) { const by = lastOf.get(p.root) ?? -1; following = n = make('tick', 'follow a returned promise', t, by, p.root); nodes[n].init = by < 0 ? us(t) : ended.get(by); }
        if (stackNow.length) { inner(a, a, nodes[n].type, nodes[n].root, t); break; }
        stackNow.push({ id: a, exec: a, node: n, root: nodes[n].root }); start(n, t); break;
      }
      case AFTER: {
        const k = stackNow.findLastIndex(e => e.id === a); if (k < 0) break;
        const done = top().node; close(t); stackNow.length = k;
        if (k) { const o = top(); o.node = make('tick', nodes[o.node].type, t, done, o.root); start(o.node, t); } // the rest of the outer run
        break;
      }
      case SETTLE: { const n = nodes[byId.get(a)]; if (n) { n.settled = us(t); n.settler = top()?.node ?? -1; } break; }
      case ROOT: {
        const r = roots[a], o = top(); let n = -1; // a job's own steps start at the ENTER that follows
        if (o && r.kind === 'http') { n = make('tick', 'request', t, o.node, a); close(t); o.node = n; o.root = a; start(n, t); }
        R[a] = { kind: r.kind, name: r.name, t0: us(t), t1: -1, first: n, last: -1, failed: r.failed, attrs: r.attrs, parent: -1 }; break;
      }
      case ENTER: { const n = inner(`s${a}`, top()?.exec ?? 0, 'job', b, t); if (b >= 0 && R[b].first < 0) R[b].first = n; break; }
      case LEAVE: { const k = stackNow.findLastIndex(e => e.id === `s${a}`); if (k >= 0) { const d = top().node; close(t); stackNow.length = k; const o = top(); if (!o) break; o.node = make('tick', nodes[o.node].type, t, d, o.root); start(o.node, t); } break; }
      case END: R[a].t1 = us(t); R[a].last = top()?.node ?? -1; break;
      case SPAN: begun = a + 1; taken = Math.max(taken, spans[a].stack + 1); S[a] = { name: spans[a].name, root: top()?.root ?? -1, parent: spans[a].parent, node: top()?.node ?? -1, t0: us(t), t1: -1, attrs: spans[a].attrs, stack: parsed(spans[a].stack) };
        const k = S[a].attrs; if (k.times === 1) { delete k.times; delete k.us; } else if (k.times) k.us = Math.round(k.us);
        // Node makes the handles of a child just before it starts it.
        if (spans[a].attrs.io === 'child') for (let k = nodes.length - 1; k >= 0 && nodes[k].creator === S[a].node; k--) if (nodes[k].io?.kind === 'child' && !nodes[k].io.detail) nodes[k].io.detail = spans[a].name;
        break;
      case SPANEND: S[a].t1 = us(t); break;
      case BACK: S[a].back = us(t); break;
      case ASK: H[a] = { resource: holds[a].resource, root: top()?.root ?? -1, request: us(t), grant: -1, release: -1, stack: parsed(holds[a].stack) }; break;
      case GRANT: H[a].grant = us(t); break;
      case RELEASE: H[a].release = us(t); break;
      case MEMORY: ownAt.push(heldStacks * taken / (errors.length || 1) + heldSpans * begun / (spans.length || 1)); readings.push({ thread: T, t: us(t), rss: a, heap: b, buffers: x }); break;
      case HELD: readings.at(-1).held = a; break;
      case CLEAR: { const n = byId.get(a); if (nodes[n]?.kind === 'timer' && !cleared.has(n) && (b || repeats.has(n) || !ended.has(n))) cleared.set(n, [n, us(t), top()?.node ?? -1]); break; } // by its number, it can be one that ran already
      case AGAIN: again.add(byId.get(a)); break;
      case FROM: if (byId.has(a)) children.push([byId.get(a), b]); break;
    }
  }
  if (full) gaps.push(`The log was full after ${MOST / 1e6} million events. Nothing after ${Math.round(full - START).toLocaleString('en')} ms is recorded.`);
  if (errors.length >= MOST_AWAITS) gaps.push(`The program made very many async steps. After the first ${MOST_AWAITS.toLocaleString('en')}, an await has no source line.`);
  if (statements > MOST_STATEMENTS) gaps.push(`The program sent very many statements to a database. After the first ${MOST_STATEMENTS.toLocaleString('en')}, a statement has no source line.`);
  // The program ends with its own last step. A step in `notTheirs` says nothing about what the program waited for, unless the program had over 1 ms of it.
  const endsIn = top()?.node; close(end);
  const mute = new Map(Array.from(notTheirs, ([id, ms]) => [byId.get(id), ms * 1000 + 1000])); for (const r of runs) if (mute.has(r.node)) mute.set(r.node, mute.get(r.node) - (r.t1 - r.t0));
  const theirs = node => !(mute.get(node) >= 0), lastNode = endsIn !== undefined && theirs(endsIn) ? endsIn : runs.findLast(r => theirs(r.node))?.node ?? boot;
  if (!roots.length) { // a command: everything it does is one root
    for (const n of nodes) n.root = 0;
    for (const s of S) s.root = 0; for (const h of H) h.root = 0;
    R.push({ kind: 'command', name: process.argv.slice(1).map(a => a.split('/').at(-1)).join(' ').slice(0, 120) || 'node', t0: us(START), t1: stopped || ATTACH ? -1 : us(end), first: boot, last: lastNode, failed: !!process.exitCode, attrs: process.exitCode ? { exit: process.exitCode } : {}, parent: -1 });
  }

  const timers = { last: lastNode, ended: [...cleared.values()], open: [...repeats, ...again].filter(n => !cleared.has(n)), child: children, asked: [], ...(idle === undefined ? {} : { idle: us(idle) }) };
  if (nodes.length > SMALL) compact(nodes, runs, R, S, timers);

  const cuts = slices.filter(x => x.end).map(x => ({ ...x, from: x.t0, t0: us(x.t1), t1: us(x.end) })); // when a slice ended and we held the thread
  attempt('CPU samples', () => {
    const stopped = now(), { profile: p } = post('Profiler.stop'), parent = new Map(), byNode = new Map(p.nodes.map(n => [n.id, n]));
    for (const n of p.nodes) for (const k of n.children ?? []) parent.set(k, n.id);
    // V8 has its own clock. It reads it for each end of the profile just after we asked, so the end that it read sooner gives the difference, to less than 0.1 ms.
    const shift = -Math.min(p.startTime - us(began0), p.endTime - us(stopped)), memo = new Map();
    // A sample is the recorder's own work when its innermost frame of the recorder is no wrapper and no code of the program is above it. All other samples
    // stay, without the recorder's frames. The profiler has no frame for a statement of SQLite: its time is in `perflyQuery` itself.
    const path = id => { if (memo.has(id)) return memo.get(id); const l = []; for (let k = id; k !== undefined; k = parent.get(k)) { const f = byNode.get(k).callFrame; if (f.functionName !== '(root)') l.unshift(frame(f.functionName, f.url, f.lineNumber + 1, f.columnNumber + 1, true)); }
      const i = l.findLastIndex(f => mine(f) || frames[f].file === 'node:internal/async_hooks'), above = l.slice(i + 1), at = i >= 0 && mine(l[i]) ? frames[l[i]].name : '', passes = above.some(f => frames[f].kind !== 'sys') || at === 'perflyQuery' || at === 'perflyCall' && above.length > 0, waits = at === 'perflyWait';
      const s = i < 0 ? stackOf(l) : passes ? stackOf(l.filter(f => !mine(f))) : waits ? stackOf([...l.filter(f => !mine(f)), frame('(off CPU)', '', 0)]) : -1; memo.set(id, s); return s; };
    const last = us(end); // the profiler goes on while the recording is made, and that is no time of the program
    // V8 shows our own collections as the program's. They are pauses of their own. So a sample inside the end of a slice goes, and one that began before it ends there.
    let c = 0, t = p.startTime; p.samples.forEach((id, i) => {
      const d = p.timeDeltas[i]; t += d; const next = p.timeDeltas[i + 1] ?? d; if (byNode.get(id).callFrame.functionName === '(idle)' || next <= 0) return;
      const from = Math.round(t + shift); while (c < cuts.length && cuts[c].t1 <= from) c++;
      const to = Math.min(last, from + next, c < cuts.length ? cuts[c].t0 : Infinity); if (to <= from) return; const s = path(id), own = recorder.at(-1);
      if (s >= 0) samples.push({ thread: T, t: to, us: to - from, stack: s }); else if (own && own.t === from) { own.t = to; own.us += to - from; } else recorder.push({ thread: T, t: to, us: to - from });
    });
  });
  let gcs = pauses.map(g => ({ thread: T, kind: 'gc', t0: us(g.startTime), t1: us(g.startTime + g.duration), detail: KIND[g.detail?.kind] ?? '' }));
  // V8 counts bytes at each collection but gives no time, and Node gives the time but no bytes. Both have every collection, in order.
  const ours = i => i < 0 ? 0 : Math.round(ownAt[i]); let near = -1;
  gcs.forEach((g, i) => { const s = gcStats[i]; if (!s) return; while (near + 1 < readings.length && readings[near + 1].t <= g.t0) near++; g.before = Math.max(0, s.beforeGC.heapStatistics.usedHeapSize - ours(near)); g.after = Math.max(0, s.afterGC.heapStatistics.usedHeapSize - ours(near)); });
  // The end of a slice is one pause, from the first thing that we did to the last. What the profiler's answer left on the heap is not the
  // program's either: it goes with the next collection.
  let r = 0, k = 0; const left = gcs; gcs = [];
  for (const c of cuts) {
    while (k < left.length && left[k].t1 <= c.t0) gcs.push(left[k++]);
    const inside = []; while (k < left.length && left[k].t0 < c.t1) inside.push(left[k++]);
    while (r + 1 < readings.length && readings[r + 1].t <= c.t0) r++;
    const major = inside.findLast(g => g.detail === 'major' && g.after !== undefined), after = major?.after ?? Math.max(0, c.heap - ours(r)), junk = Math.max(0, c.heap - ours(r) - after), next = left[k];
    gcs.push({ thread: T, kind: 'gc', t0: c.t0, t1: c.t1, detail: 'major', before: Math.max(0, c.before - ours(r)), after, ours: true });
    for (let i = r + 1; i < readings.length && !(next && readings[i].t > next.t0); i++) readings[i].heap -= junk;
    if (next?.before !== undefined) next.before = Math.max(0, next.before - junk);
  }
  gcs.push(...left.slice(k));
  readings.forEach((r, i) => { r.heap = Math.max(0, r.heap - ours(i)); });
  if (!LIGHT) attempt('What makes objects', () => { // not the recorder's own, but what a call makes that a wrapper passes on
    const walk = (n, up) => { const f = n.callFrame, l = f.functionName === '(root)' ? up : [...up, frame(f.functionName, f.url, f.lineNumber + 1, f.columnNumber + 1, true)]; const k = l.findLastIndex(mine); if (n.selfSize && (k < 0 || /^perfly(Call|Query)$/.test(frames[l[k]].name) && frames[l[k + 1]]?.file)) allocs.push({ stack: stackOf(l), bytes: n.selfSize, t0: us(s.t0), t1: us(s.t1) }); for (const k of n.children) walk(k, l); };
    let s; for (s of slices) walk(JSON.parse(s.head), []);
  });
  return { pid: process.pid, argv: process.argv, ...NOTED, start: us(START), end: us(end), gaps, parents: Object.fromEntries(R.map((r, i) => [i, r.kind === 'command' ? process.env.PERFLY_ROOT : roots[i]?.parent]).filter(x => x[1])),
    threads: [{ name: isMainThread ? 'main' : `worker ${threadId}`, pid: process.pid, runtime: 'node', loop: true }], roots: R, nodes, runs, resources, holds: H, pauses: gcs, memory: readings, allocs, spans: S.map(s => (s.t1 < 0 ? { ...s, t1: us(end), open: true } : s)), frames, stacks, samples, recorder, timers };
}

if (OUT) {
  attempt('CPU samples', profile);
  // Node calls this in a step of its own, after the program's, and calls each observer of the program in the same step.
  attempt('GC', () => new PerformanceObserver(l => { const t = now(); pauses.push(...l.getEntries()); if (!triggerAsyncId()) notTheirs.set(executionAsyncId(), now() - t); }).observe({ entryTypes: ['gc'] }));
  attempt('Memory', heap);
  attempt('Library names', hooks);
  hook.enable(); on = true; if (sliceAt) arm(FIRST); // after the hooks, so that they know this timer
  process.nextTick(() => { notTheirs.set(executionAsyncId(), Infinity); }); // its `before` marks the end of the program's first synchronous part
  process.on('beforeExit', () => { idle = now(); }); process.on('exit', () => finish());
  // The runner sends SIGUSR2 to a program that catches SIGTERM and does not end.
  if (ATTACH) gaps.push('The recorder joined a program that already ran. Work that began before that has no known cause.');
  else {
  if (isMainThread) process.on('SIGUSR2', () => { finish('SIGUSR2'); process.kill(process.pid, 'SIGKILL'); });
  if (isMainThread) for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) { const f = () => { stopBy(s); if (process.listenerCount(s) > 1) return; finish(s); process.removeListener(s, f); process.kill(process.pid, s); }; process.on(s, f); }
  }
  // The SDK finds the recorder here. Without the recorder, the SDK does nothing.
  globalThis[Symbol.for('perfly')] = { openRoot, closeRoot, openSpan, closeSpan, resource, ask, grant, release, inRoot, inSpan, enterRoot(k, r) { keys.set(k); put(ENTER, keys.get(k), r, 0, now()); }, leave(k) { put(LEAVE, keys.get(k), 0, 0, now()); keys.delete(k); },
    note(facts) { const r = current(); if (r >= 0) Object.assign(roots[r].attrs, facts); }, usable() { const r = current(); if (r >= 0) closeRoot(r, false); }, handoff: () => handoffs++, stop: () => finish() };
}
