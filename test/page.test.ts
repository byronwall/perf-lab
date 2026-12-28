// Records test/page/index.html in Chrome. The page has faults of a known length, in the page and in its workers, so the test knows the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromePath, visit } from '../src/browser.ts';
import { step } from '../src/drive.ts';
import { load } from '../src/load.ts';
import { analyze, type Analysis } from '../src/engine/index.ts';

const here = import.meta.dirname, out = mkdtempSync(join(tmpdir(), 'perfly-page-')); let server: Server, a: Analysis;
const chrome = (() => { try { return !!chromePath(); } catch { return false; } })();
before(async () => {
  if (!chrome) return;
  server = createServer((q, r) => { if (q.url === '/slow') setTimeout(() => r.end('[]'), 600); else if (q.url!.startsWith('/find')) setTimeout(() => r.end('[]'), 100); else r.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(here, 'page/index.html'))); }).listen(0);
  await new Promise(r => server.once('listening', r));
  await visit({ out, url: `http://localhost:${(server.address() as { port: number }).port}/`, steps: ['click text=Draw', 'click #once', 'type #find => ab', `upload #file => ${join(here, 'page/index.html')}`, 'click #store', 'click #press', 'click #check', 'click #several', 'click #flag', 'click #ask', 'answer yes', 'click #away', 'type .note => secret', 'click #later', 'click #stream'].map(step) });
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
});

test('page: a question of the page gets a no until a step says yes, and a picture that the page made is no request', { skip: !chrome && 'no Chrome' }, () => {
  const R = a.rec.roots.find(r => r.name === 'click #ask')!; assert.ok(R.t1 - R.t0 < 150_000, `${(R.t1 - R.t0) / 1000} ms`); assert.equal(R.sent, 0);
  assert.match(a.rec.meta.gaps.join(), /asked a question in a dialog, and perfly answered no/);
});

test('page: an image is not the cause of code that did not wait for it, and a key does not wait for the frame of the next key', { skip: !chrome && 'no Chrome' }, () => {
  const i = a.rec.roots.findIndex(r => r.name === 'click #stream'); assert.ok((a.ledger(i).totals.net ?? 0) < 20_000, JSON.stringify(a.ledger(i).totals));
  const keys = a.rec.roots.filter(r => r.name === 'key press in div'); for (const [i, k] of keys.slice(0, -1).entries()) assert.ok((a.rec.nodes[k.last].io?.done ?? 0) < keys[i + 1].t0, `key ${i} ends with a frame of the next key`);
});
