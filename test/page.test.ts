// Records test/page/index.html in Chrome. The page has faults of a known length, in the page and in its workers, so the test knows the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromePath, visit } from '../src/browser.ts';
import { step } from '../src/drive.ts';
import { load } from '../src/load.ts';
import { analyze, type Analysis } from '../src/engine/index.ts';

const here = import.meta.dirname, out = mkdtempSync(join(tmpdir(), 'perfly-page-')); let server: Server, a: Analysis;
const chrome = (() => { try { return !!chromePath(); } catch { return false; } })();
// Pages that a person has open with --show. A click stops the slides, and the poll is never quiet.
const SHOWN: Record<string, string> = {
  '/slides': `<!doctype html><button id="a">Stop</button><p></p><script>let k = 0; const p = document.querySelector('p'), t = setInterval(() => p.textContent = 'slide ' + ++k, 300); document.querySelector('#a').onclick = () => clearInterval(t)</script>`,
  '/countdown': `<!doctype html><button id="a">Go</button><p></p><script>document.querySelector('#a').onclick = () => { let k = 3; const t = setInterval(() => { if (--k) return; clearInterval(t); document.querySelector('p').textContent = 'go'; }, 200); }</script>`,
  '/poll': `<!doctype html><p></p><script>const poll = async () => { await (await fetch('/find')).text(); setTimeout(poll, 300); }; poll()</script>`,
};
before(async () => {
  if (!chrome) return;
  server = createServer((q, r) => { if (q.url === '/slow') setTimeout(() => r.end('[]'), 600); else if (q.url!.startsWith('/find')) setTimeout(() => r.end('[]'), 100); else r.writeHead(200, { 'content-type': 'text/html' }).end(SHOWN[q.url!] ?? readFileSync(join(here, 'page/index.html'))); }).listen(0);
  await new Promise(r => server.once('listening', r));
  await visit({ out, url: `http://localhost:${(server.address() as { port: number }).port}/`, steps: ['click text=Draw', 'click #once', 'type #find => ab', `upload #file => ${join(here, 'page/index.html')}`, 'click #store', 'click #press', 'click #check', 'click #several', 'click #flag', 'click #ask', 'answer yes', 'click #away', 'type .note => secret', 'click .frame', 'click #later', 'click #stream'].map(step) });
  a = analyze(load(out));
});
after(() => { server?.close(); rmSync(out, { recursive: true, force: true }); });

// The name of the request, how long its planted work takes, and the function that a person must change.
const planted: [string, number, string][] = [
  ['click #draw', 300, 'shadePicture'], // 5 pictures of 100 ms in 2 workers: one worker draws 3 of them
  ['click #once', 120, 'lastPicture'], // in a worker that the page stops when it answers
  ['key press in Find', 330, 'layRows'], // 150 ms until the person stops, 100 ms in the server, 80 ms to lay out
  ['change #file', 90, 'readFile'], // after an `await` in the page
  ['click #store', 110, 'sortStore'], // after a call of the browser that perfly does not patch
  ['click #press', 130, 'openMenu'], // the work is at the press
  ['click #check', 120, 'applyFilter'], // two events, 50 and 70 ms, and one action
  ['click #several', 240, 'parseAnswer'], // 100 ms in the server, 10 + 60 ms after two answers, 70 ms after an image
  ['click #several', 240, 'showImage'],
  ['click #flag', 140, 'drawScene'], // in a loop of frames that began with the load
  ['click #away', 720, 'showAnswer'], // 600 ms in the server for a worker, 80 ms in the worker, 40 ms in the page
  ['click #later', 258, 'setText'], // 250 ms in a timer
  ['click #stream', 300, 'setStream'], // 260 ms in a stream
];
for (const [name, least, fn] of planted) test(`page: ${name} takes its planted time and names ${fn}`, { skip: !chrome && 'no Chrome' }, () => {
  const i = a.rec.roots.findLastIndex(r => r.name === name); assert.equal(a.rec.roots.filter(r => r.name === name).length, name.startsWith('key') ? 2 : 1, 'one action for each step'); assert.ok(i >= 0, a.rec.roots.map(r => r.name).join());
  const R = a.rec.roots[i], took = (R.t1 - R.t0) / 1000;
  assert.ok(took > least - 1 && took < least + 200, `${name} took ${took} ms, planted ${least} ms`); // the word that goes away after 1.3 s is no part of it
  const own = a.ledger(i).segs.filter(s => s.cause === 'run' || s.cause === 'self'), names = new Set<string>();
  for (const s of own) for (const x of a.rec.samples) if (x.thread === s.thread && x.t > s.t0 && x.t <= s.t1) for (const f of a.rec.stacks[x.stack]) names.add(a.rec.frames[f].name);
  assert.ok(names.has(fn), `the path has ${[...names].join(', ')}`);
});

test('page: a loop of frames from the load is not a part of the load, and perfly says that it guessed whose work it did', { skip: !chrome && 'no Chrome' }, () => {
  const R = a.rec.roots.find(r => r.name === 'load /')!; assert.ok(R.t1 - R.t0 < 150_000, `the load took ${(R.t1 - R.t0) / 1000} ms`);
  assert.match(a.rec.meta.gaps.join(), /click #flag/);
});

test('page: jobs in the best order are no finding, and what a person types is not kept', { skip: !chrome && 'no Chrome' }, () => {
  assert.deepEqual(a.findings().filter(f => f.kind === 'workers').map(f => f.title), []);
  const names = a.rec.roots.map(r => r.name).filter(n => /in div|in s/.test(n)); assert.deepEqual([...new Set(names)], ['key press in div']);
  assert.ok(a.rec.roots.some(r => r.name === 'click div'), 'the click on the box round the editor'); for (const f of readdirSync(out).filter(f => f.endsWith('.json'))) assert.ok(!readFileSync(join(out, f), 'utf8').includes('secret'), `${f} has the text that was typed`);
  for (const f of a.findings()) { const R = a.rec.roots[f.exemplar], took = R.t1 - R.t0; assert.ok(f.saving.worst <= took, `${f.title} saves ${f.saving.worst / 1000} ms of ${took / 1000}`); }
});

test('page: a question of the page gets a no until a step says yes, and a picture that the page made is no request', { skip: !chrome && 'no Chrome' }, () => {
  const R = a.rec.roots.find(r => r.name === 'click #ask')!; assert.ok(R.t1 - R.t0 < 150_000, `${(R.t1 - R.t0) / 1000} ms`); assert.equal(R.sent, 0);
  assert.match(a.rec.meta.gaps.join(), /asked a question in a dialog, and perfly answered no/);
});

test('page: an image is not the cause of code that did not wait for it, and a key does not wait for the frame of the next key', { skip: !chrome && 'no Chrome' }, () => {
  const i = a.rec.roots.findIndex(r => r.name === 'click #stream'); assert.ok((a.ledger(i).totals.net ?? 0) < 20_000, JSON.stringify(a.ledger(i).totals));
  const keys = a.rec.roots.filter(r => r.name === 'key press in div'); for (const [i, k] of keys.slice(0, -1).entries()) assert.ok((a.rec.nodes[k.last].io?.done ?? 0) < keys[i + 1].t0, `key ${i} ends with a frame of the next key`);
});

/** Records with --show in a Chrome that has no window. Ctrl-C comes after 2 s, and then the clicks, for a test has no person. */
async function shown(path: string, clicks: string[] = []) {
  const dir = join(out, path.slice(1)), bin = join(out, 'chrome.sh'), was = process.env.CHROME; mkdirSync(dir);
  writeFileSync(bin, `#!/bin/sh\nexec "${chromePath()}" --headless "$@"\n`, { mode: 0o755 }); process.env.CHROME = bin;
  const ctrlC = setTimeout(() => process.emit('SIGINT', 'SIGINT'), 2000);
  try { await visit({ out: dir, url: `http://localhost:${(server.address() as { port: number }).port}${path}`, steps: clicks.map(step), show: true }); } finally { clearTimeout(ctrlC); if (was === undefined) delete process.env.CHROME; else process.env.CHROME = was; }
  return new Map(load(dir).roots.map(r => [r.name, (r.t1 - r.t0) / 1000]));
}
test('page: with --show, slides that a click stops are no part of the load, and a countdown is a part of its click', { skip: !chrome && 'no Chrome' }, async () => {
  const slides = (await shown('/slides', ['click #a'])).get('load /slides')!; assert.ok(slides < 280, `the load took ${slides} ms, and the first slide comes after 300 ms`);
  const count = (await shown('/countdown', ['click #a', 'wait #a'])).get('click #a')!; assert.ok(count >= 599, `the click took ${count} ms, planted 600 ms`);
});
test('page: with --show, Ctrl-C keeps the recording of a page that is never quiet', { skip: !chrome && 'no Chrome', timeout: 12_000 }, async () => {
  assert.ok((await shown('/poll')).get('load /poll')! < 600);
});

test('streamed WebAssembly keeps its CPU samples separate from JavaScript', { skip: !chrome && 'no Chrome' }, async () => {
  // A module with one exported loop, burn(n), delivered without a wasm:// URL.
  const bytes = [0,97,115,109,1,0,0,0,1,5,1,96,1,127,0,3,2,1,0,7,8,1,4,98,117,114,110,0,0,10,16,1,14,0,3,64,32,0,65,1,107,34,0,13,0,11,11];
  const data = 'data:application/wasm;base64,' + Buffer.from(bytes).toString('base64');
  SHOWN['/module'] = `<script type="module">const {instance} = await WebAssembly.instantiateStreaming(fetch("${data}"));
    function crunch() { instance.exports.burn(100000000) } crunch()</script>`;
  const dir = mkdtempSync(join(tmpdir(), 'perfly-wasm-'));
  try {
    await visit({ out: dir, url: `http://localhost:${(server.address() as { port: number }).port}/module`, steps: [] });
    const rec = load(dir);
    assert.ok(analyze(rec).hot().packs.some(p => p.name === 'WebAssembly' && p.us > 0));
    assert.ok(rec.frames.every(f => !f.file.includes('base64,')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
