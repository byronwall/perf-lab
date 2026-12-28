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
  server = createServer((q, r) => { if (q.url === '/find') setTimeout(() => r.end('[]'), 100); else r.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(here, 'page/index.html'))); }).listen(0);
  await new Promise(r => server.once('listening', r));
  await visit({ out, url: `http://localhost:${(server.address() as { port: number }).port}/`, steps: ['click text=Draw', 'click #once', 'type #find => ab', `upload #file => ${join(here, 'page/index.html')}`].map(step) });
  a = analyze(load(out));
});
after(() => { server?.close(); rmSync(out, { recursive: true, force: true }); });

// The name of the request, how long its planted work takes, and the function that a person must change.
const planted: [string, number, string][] = [
  ['click #draw', 300, 'shadePicture'], // 5 pictures of 100 ms in 2 workers: one worker draws 3 of them
  ['click #once', 120, 'lastPicture'], // in a worker that the page stops when it answers
  ['key press in Find', 330, 'layRows'], // 150 ms until the person stops, 100 ms in the server, 80 ms to lay out
  ['change #file', 90, 'readFile'], // after an `await` in the page
];
for (const [name, least, fn] of planted) test(`page: ${name} takes its planted time and names ${fn}`, { skip: !chrome && 'no Chrome' }, () => {
  const i = a.rec.roots.findLastIndex(r => r.name === name); assert.ok(i >= 0, a.rec.roots.map(r => r.name).join());
  const R = a.rec.roots[i], took = (R.t1 - R.t0) / 1000;
  assert.ok(took > least - 1 && took < least + 200, `${name} took ${took} ms, planted ${least} ms`); // the word that goes away after 1.3 s is no part of it
  const own = a.ledger(i).segs.filter(s => s.cause === 'run'), names = new Set<string>();
  for (const s of own) for (const x of a.rec.samples) if (x.thread === s.thread && x.t > s.t0 && x.t <= s.t1) for (const f of a.rec.stacks[x.stack]) names.add(a.rec.frames[f].name);
  assert.ok(names.has(fn), `the path has ${[...names].join(', ')}`);
});
