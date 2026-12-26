/** "Asked again" against what programs really do. Each case is a program that runs twice: by itself, and with the recorder. It says each answer
 *  that it got, so the truth does not come from perfly: a thing was asked for again when its answers, one after the other, are the same.
 *  C1 to X13 are the 21 breaks that reviews found (TASK-0256). E are other shapes. ONLY=X9,E1 runs a few, CLI=file another perfly, CASES=file other cases. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..'), CLI = process.env.CLI ?? join(ROOT, 'src/cli.ts');
type Case = { id: string; what: string; code: string;
  /** What is asked for again: the name of a file or a command, and how many times one after the other with one answer. */ again?: Record<string, number>;
  /** Asked for again in truth, but perfly says nothing, and why. */ quiet?: Record<string, string>;
  /** Text that the findings must have. */ says?: RegExp[]; not?: RegExp;
  /** Only that the program does the same. */ loose?: boolean; /** A recording for each value of V. */ runs?: string[]; /** Two of the recordings, and the lines about repeats that `compare` prints for them. */ compare?: [number, number, RegExp[]][] };

const HEAD = `import fs from 'node:fs'; import cp from 'node:child_process'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module'; import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { root } from '${ROOT}/sdk/js/index.js';
const require = createRequire(import.meta.url), W = process.cwd(), V = process.env.V, log = [], fsp = fs.promises, sleep = ms => new Promise(r => setTimeout(r, ms));
const say = (thing, answer) => { log.push([thing, String(answer)]); return answer; }, text = f => fs.readFileSync(f, 'utf8'), out = (f, a = [], o) => String(cp.execFileSync(f, a, o));
const tried = f => { try { return f(); } catch (e) { return e.name + ' ' + e.code + ' ' + e.message; } }, three = async (ask, change) => { for (let i = 0; i < 3; i++) { await ask(i); await change?.(i); } };
if (isMainThread) process.on('exit', () => fs.writeSync(1, '\\n@@' + JSON.stringify(log) + '\\n'));
`;

const CASES: Case[] = [
  { id: 'C1', what: 'a file changes by a sync call, a callback or a command', code: `
    fs.writeFileSync('state', '0'); await three(() => say('state', text('state')), i => { fs.writeFileSync('tmp', 'n' + i); fs.renameSync('tmp', 'state'); });
    fs.mkdirSync('u'); for (const f of 'abc') fs.writeFileSync('u/' + f, f); await three(() => say('u', fs.readdirSync('u')), i => fsp.unlink('u/' + 'abc'[i]));
    await three(() => say('.', fs.readdirSync('.')), i => fs.mkdirSync('d' + i));
    for (const i of [0, 1, 2]) fs.writeFileSync('v' + i, 'v' + i); await three(() => say('state', text('state')), i => new Promise(r => fs.copyFile('v' + i, 'state', r)));
    await three(() => say('state', text('state')), i => cp.execFileSync('/bin/sh', ['-c', 'echo ' + i + ' > state']));` },
  { id: 'C2', what: 'one command in three folders', code: `
    for (const d of ['r1', 'r2', 'r3']) { fs.mkdirSync(d); fs.writeFileSync(d + '/name', d); } for (const d of ['r1', 'r2', 'r3']) say('ls in ' + d, out('cat', ['name'], { cwd: d }));` },
  { id: 'C3', what: 'a count after each insert', code: `
    fs.mkdirSync('node_modules/pg', { recursive: true }); fs.writeFileSync('node_modules/pg/index.js', 'exports.Client = class { n = 0; async query(q) { if (/^insert/.test(q)) this.n++; return this.n; } }');
    const db = new (require('pg').Client)(); for (let i = 0; i < 9; i++) { say('select count(*) from job', await db.query('select count(*) from job')); await db.query('insert into job values ($1)'); }` },
  { id: 'C4', what: 'a listing of all folders below, after a write there', code: `
    fs.mkdirSync('deep/in', { recursive: true }); await three(() => say('deep', fs.readdirSync('deep', { recursive: true })), i => fsp.writeFile('deep/in/' + i, 'x'));` },
  { id: 'C5', what: 'a folder with a slash at its end', code: `fs.mkdirSync('data'); await three(async () => say('data', await fsp.readdir('data/')), i => fsp.writeFile('data/' + i, 'x'));` },
  { id: 'C6', what: 'a running command writes the file', code: `
    fs.writeFileSync('c', '0'); const p = cp.spawn('/bin/sh', ['-c', 'for i in 1 2 3 4; do echo $i > c; echo $i; read x; done']); for await (const x of p.stdout) { say('c', text('c')); p.stdin.write('go\\n'); }` },
  { id: 'C9', what: 'compare: nothing changed, and a real fix', runs: ['1', '1', '2'], again: { a: 3, b: 3, n: 20 }, code: `
    process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'rep-'))); for (const f of 'abn') fs.writeFileSync(f, f); const ls = require('node:util').promisify(cp.execFile), D = process.cwd();
    await root('fix', async () => { for (let i = 0; i < (V === '2' ? 1 : 3); i++) say('a', text('a')); for (let i = 0; i < 3; i++) say('b', text('b')); for (let i = 0; i < (V === '2' ? 3 : 20); i++) say('n', await fsp.readFile('n', 'utf8')); });
    async function lint() { await ls('ls', ['/usr']); return fsp.readFile('b'); } async function types() { await ls('ls', ['/etc']); return fsp.readFile('b'); } async function docs() { await ls('ls', ['/bin']); return fsp.readFile('b'); }
    await root('beside', () => Promise.all([lint(), types(), docs()]));`,
    compare: [[0, 1, []], [0, 2, [/less often/, /\bn( in \S+)?: 20 times in one request before, 3 times now/, /\ba( in \S+)?: 3 times in one request before, once now/]]] },
  { id: 'C10', what: 'the title has a count that one request had', again: { a: 4, b: 4, c: 6 }, says: [/^R1 .*mixed reads c 6 times in one request/m], code: `
    for (const f of 'abc') fs.writeFileSync(f, f); async function many(f, n) { for (let i = 0; i < n; i++) say(f, await fsp.readFile(f)); }
    await root('mixed', async () => { await many('a', 4); await many('b', 4); }); await root('mixed', () => many('c', 6));` },
  { id: 'X1', what: 'a file is replaced three times, and read three times after each', again: { data: 3 }, says: [/once after each change/], not: /once in a request/, code: `
    for (let i = 1; i <= 3; i++) { fs.writeFileSync('data.next', 'v' + i); fs.renameSync('data.next', 'data'); for (let k = 0; k < 3; k++) say('data', text('data')); }` },
  { id: 'X2', what: 'compare: the same command moves to another folder', runs: ['p', 'q', 'p q'], again: { 'ls -1 in p': 3 }, code: `
    for (const d of 'pq') { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(d + '/' + d, d); } for (const cwd of V.split(' ')) for (let i = 0; i < 3; i++) say('ls -1 in ' + cwd, out('ls', ['-1'], { cwd }));`,
    compare: [[0, 1, [/less often/, /ls -1 in (\S+\/)?p: 3 times .* not at all now/, /more often/, /ls -1 in (\S+\/)?q: not at all .* 3 times now/]], [0, 2, [/more often/, /ls -1 in (\S+\/)?q: not at all .* 3 times now/]]] },
  { id: 'X3', what: 'a closed file, and one that did not open, hide nothing', again: { log: 4, 'git --version': 4 }, code: `
    const fd = fs.openSync('log', 'w'); fs.writeSync(fd, 'done'); fs.closeSync(fd); try { fs.openSync('log', 'wx'); } catch {} for (let i = 0; i < 4; i++) { say('log', text('log')); say('git --version', out('git', ['--version'])); }` },
  { id: 'X4', what: 'compare: one of two temporary files is gone, the other is as before', runs: ['1', '2'], code: `
    const [p, q] = ['job-', 'cache-'].map(n => fs.mkdtempSync(path.join(os.tmpdir(), n)) + '/data.json'); fs.writeFileSync(p, 'p'); fs.writeFileSync(q, 'q');
    for (let i = 0; i < 3; i++) { text(p); if (V === '1') text(q); }`, compare: [[0, 1, [/less often/, /cache-.*data.json: 3 times .* not at all now/]]] },
  { id: 'X5', what: 'the program changes its own environment between the calls', code: `for (const v of 'abc') { process.env.MODE = v; say('printenv MODE', out('printenv', ['MODE'])); }` },
  { id: 'X6', what: 'a request that waits between its reads', quiet: { f: 'it waits and asks again' }, code: `fs.writeFileSync('f', 'f'); await root('Refresh', async () => { for (let i = 0; i < 12; i++) { await sleep(8); say('f', text('f')); } });` },
  { id: 'X7', what: 'a worker inserts rows between the queries', code: `
    const { DatabaseSync } = require('node:sqlite'), turn = new Int32Array(isMainThread ? new SharedArrayBuffer(4) : workerData), wait = n => { while (Atomics.load(turn, 0) !== n) Atomics.wait(turn, 0, Atomics.load(turn, 0)); }, go = n => { Atomics.store(turn, 0, n); Atomics.notify(turn, 0); };
    if (isMainThread) { const db = new DatabaseSync('w.db'); db.exec('create table t (v int)'); const w = new Worker(process.argv[1], { workerData: turn.buffer }), n = db.prepare('select count(*) as n from t'); await new Promise(r => w.once('online', r)); await sleep(300);
      for (let i = 0; i < 10; i++) { go(2 * i + 1); wait(2 * i + 2); say('select count(*) as n from t', n.get().n); } }
    else { const db = new DatabaseSync('w.db'); for (let i = 0; i < 10; i++) { wait(2 * i + 1); db.exec('insert into t values (' + i + ')'); go(2 * i + 2); } }` },
  { id: 'X8', what: 'an option that gives another value each time it is read', code: `
    let n = 0; fs.mkdirSync('other'); say('pwd', path.basename(out('/bin/pwd', [], { get cwd() { return ++n === 1 ? W : W + '/other'; } }).trim()) === path.basename(W)); say('n', n);` },
  { id: 'X9', what: 'one read, a rewrite, four reads', again: { config: 4 }, says: [/once after each change/], not: /once in a request/, code: `
    fs.writeFileSync('config', 'old'); const load = () => say('config', text('config')); load(); const fd = fs.openSync('config', 'w'); fs.writeSync(fd, 'new'); fs.closeSync(fd); for (let i = 0; i < 4; i++) load();` },
  { id: 'X10', what: 'compare: one unchanged program with 1,200 temporary folders', runs: ['1', '1'], code: `
    for (let i = 0; i < 1200; i++) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'run-')), f = d + '/file'; fs.writeFileSync(f, 'ok'); for (let j = 0; j < 3; j++) fs.readFileSync(f); fs.unlinkSync(f); fs.rmdirSync(d); }`, compare: [[0, 1, []]] },
  { id: 'X11', what: 'one full path, read from two folders', runs: ['p q', 'p', 'q'], again: { f: 6 }, not: /same 2 files/, code: `
    fs.writeFileSync('f', 'f'); for (const d of V.split(' ')) { fs.mkdirSync(path.join(W, d), { recursive: true }); process.chdir(path.join(W, d)); for (let i = 0; i < 6 / V.split(' ').length; i++) say('f', text(W + '/f')); }`, compare: [[1, 2, []]] },
  { id: 'X12', what: 'three environments with as many variables', code: `
    const all = { ...process.env }, one = k => { const e = { ...all }; for (const x of ['LANG', 'LC_ALL', 'LC_TIME']) if (x !== k) delete e[x]; return e; };
    for (const k of ['LANG', 'LC_ALL', 'LC_TIME']) say('env', out('/usr/bin/env', [], { env: one(k) }).split('\\n').filter(x => /^L(ANG|C_)/.test(x)).join());` },
  { id: 'X13', what: 'an environment of null', code: `say('ls', cp.spawnSync('ls', [], { env: null }).status);` },

  { id: 'X17', what: 'one file read as text and as bytes, one folder listed in two ways, one command with two environments', again: { one: 3, d: 3, 'which tool': 3, 'printenv A': 3 }, not: /same 2 |each in one/,
    says: [/reads one 3 times in one request\./, /lists d 3 times in one request\./, /runs which tool 3 times in one request\./, /need to run printenv A 3 times in one request\?/, /It was read with 2 different options/, /2 different commands have this text/], code: `
    fs.writeFileSync('one', 'one'); for (const d of 'dpq') { fs.mkdirSync(d); fs.writeFileSync(d + '/tool', d, { mode: 0o755 }); }
    for (const e of ['utf8', undefined]) for (let i = 0; i < 3; i++) say('one', JSON.stringify(fs.readFileSync('one', e)));
    for (const o of ['utf8', { withFileTypes: true }]) for (let i = 0; i < 3; i++) say('d', JSON.stringify(fs.readdirSync('d', o)));
    for (const d of 'pq') for (let i = 0; i < 3; i++) say('which tool', out('which', ['tool'], { env: { PATH: W + '/' + d + ':/usr/bin:/bin' } }));
    for (const A of '12') for (let i = 0; i < 3; i++) say('printenv A', out('printenv', ['A'], { env: { PATH: process.env.PATH, A } }));` },
  { id: 'X19', what: 'one request reads a file, lists a folder and runs a command, and another one also changes what they give', again: { f: 5, d: 5, 'ls d': 5, 'cat f': 5 },
    says: [/build reads f 5 times in one request\.[^]*?It did not change[^]*?Read it once in a request/, /build reads f 3 times in one request with no change in between[^]*?Read it once after each change/, /build lists d 3 times in one request with no change in between[^]*?List it once after each change/, /build runs ls d 3 times in one request with no change in between[^]*?Run it once after each change/, /need to run cat f 3 times in one request with no change in between\?[^]*?once after each change/],
    not: /with no change in between(?:(?!\n\n)[^])*(It did not change|No recorded|in a request)/, code: `
    fs.mkdirSync('d'); const asks = [() => say('f', text('f')), () => say('d', fs.readdirSync('d')), () => say('ls d', out('ls', ['d'])), () => say('cat f', out('cat', ['f']))], put = v => { fs.writeFileSync('f', v); fs.writeFileSync('d/' + v, ''); };
    for (const ask of asks) { put('a' + asks.indexOf(ask)); await root('build', () => { for (let i = 0; i < 5; i++) ask(); }); put('b' + asks.indexOf(ask)); await root('build', () => { ask(); put('c' + asks.indexOf(ask)); for (let i = 0; i < 3; i++) ask(); }); }` },
  { id: 'X19b', what: 'a file that each request reads once, and that changes between two requests', quiet: { conf: 'one time in each request, so it is a question' }, says: [/need to read conf each time\? 24 requests did/, /Up to/], not: /It did not change/, code: `
    for (const v of 'ab') { fs.writeFileSync('conf', v); for (let i = 0; i < 12; i++) await root('GET /', () => say('conf', text('conf'))); }` },

  { id: 'E1', what: 'a write through another name of the file, and one of its folder', again: { same: 3 }, code: `
    fs.writeFileSync('real', '0'); fs.symlinkSync('real', 'link'); fs.linkSync('real', 'hard'); fs.mkdirSync('d1'); fs.mkdirSync('d2'); fs.writeFileSync('d1/f', '1'); fs.writeFileSync('d2/f', '2'); fs.writeFileSync('same', 's');
    await three(() => say('link', text('link')), i => fs.writeFileSync('real', 'r' + i)); await three(() => say('real', text('real')), i => fs.writeFileSync('hard', 'h' + i));
    await three(() => say('d1/f', text('d1/f')), () => { fs.renameSync('d1', 'x'); fs.renameSync('d2', 'd1'); fs.renameSync('x', 'd2'); }); await three(() => say('same', text('same')), i => fs.writeFileSync('d1/new' + i, ''));` },
  { id: 'E2', what: 'a path from the current folder, after the folder changed', again: { 'a/f': 3 }, code: `
    for (const d of 'abc') { fs.mkdirSync(d); fs.writeFileSync(d + '/f', d); } for (const d of 'bc') { process.chdir(path.join(W, d)); say(d + '/f', text('f')); }
    process.chdir(W); say('a/f', text('a/f')); process.chdir('a'); say('a/f', text('f')); say('a/f', text('../a/./f'));` },
  { id: 'E3', what: 'a path as text, as bytes and as a URL', again: { 'a b': 3, bytes: 3 }, code: `
    const { pathToFileURL } = require('node:url'); fs.writeFileSync('a b', 'x'); fs.writeFileSync('bytes', 'x'); for (const p of ['a b', W + '/a b', pathToFileURL(W + '/a b')]) say('a b', await fsp.readFile(p, 'utf8')); for (const p of ['bytes', Buffer.from('bytes'), new Uint8Array(Buffer.from('bytes'))]) say('bytes', text(p));` },
  { id: 'E4', what: 'options that change the answer', again: { g: 3 }, code: `
    fs.writeFileSync('f', 'f'); fs.writeFileSync('g', 'g'); for (const e of ['utf8', 'hex', 'base64']) say('f', fs.readFileSync('f', e)); fs.readFileSync('f'); for (const o of ['utf8', { encoding: 'UTF-8' }, { encoding: 'utf8', flag: 'r' }]) say('g', fs.readFileSync('g', o));
    say('.', fs.readdirSync('.')); say('.', JSON.stringify(fs.readdirSync('.', { withFileTypes: true }))); say('.', fs.readdirSync('.', 'hex')); for (const m of [fs.constants.F_OK, fs.constants.R_OK, fs.constants.X_OK]) say('access', await fsp.access('f', m).then(() => m, () => 'no' + m));` },
  { id: 'E5', what: 'open files and streams', code: `
    fs.writeFileSync('f', 'abc'); const fd = fs.openSync('f'); for (let i = 0; i < 3; i++) say('fd' + i, fs.readFileSync(fd, 'utf8')); const h = await fsp.open('f'); await three(async i => say('h' + i, await fsp.readFile(h, 'utf8'))); await h.close(); fs.closeSync(fd);
    fs.writeFileSync('s', ''); const o = fs.createWriteStream('s'); for (let i = 0; i < 4; i++) { await new Promise(r => o.write('x', r)); say('s', text('s')); say('cat s', out('cat', ['s'])); } o.end(); await new Promise(r => o.once('close', r));` },
  { id: 'E6', what: 'reads at one time, and reads while a write runs', again: { par: 5 }, code: `
    fs.writeFileSync('par', 'p'); for (const x of await Promise.all([1, 2, 3, 4, 5].map(() => fsp.readFile('par', 'utf8')))) say('par', x);
    const big = 'x'.repeat(8e6); fs.writeFileSync('big', 'old'); const w = fsp.writeFile('big', big); await Promise.all([1, 2, 3].map(() => fsp.readFile('big'))); await fsp.readFile('big'); await w;` },
  { id: 'E7', what: 'a worker thread, a Python program and a program that perfly does not know write the file', code: `
    fs.writeFileSync('f', '-'); const add = n => new Promise(r => new Worker('require("fs").writeFileSync("f", "w' + n + '")', { eval: true }).once('exit', r));
    await three(() => say('f', text('f')), add); await three(() => say('f', text('f')), i => cp.execFileSync('python3', ['-c', 'import os, pathlib; os.chdir("/"); pathlib.Path("' + W + '/f").write_text("p' + i + '")']));
    await three(() => say('f', text('f')), i => cp.execSync('echo ' + i + ' > f', { env: { PATH: process.env.PATH } }));` },
  { id: 'E8', what: 'what a command gets as input', again: { 'cat -u': 3 }, code: `
    for (const input of ['a', 'b', 'c']) say('cat', out('cat', [], { input })); for (let i = 0; i < 3; i++) say('cat -u', out('cat', ['-u'], { input: ['secret', 'word'].join('-') }));
    await three(i => new Promise(r => { const c = cp.execFile('cat', ['-'], (e, o) => { say('cat -', o); r(); }); c.stdin.end('in' + i); })); fs.writeFileSync('f', 'abc'); const fd = fs.openSync('f'); for (let i = 0; i < 3; i++) say('cat -n', out('cat', ['-n'], { stdio: [fd, 'pipe', 'inherit'] }));` },
  { id: 'E9', what: 'long commands that differ at the end', again: { ['echo ' + 'x'.repeat(290) + ' same']: 3 }, code: `const x = 'x'.repeat(400); for (const w of 'abc') say('long', out('echo', [x, w])); for (let i = 0; i < 3; i++) say('echo ' + 'x'.repeat(290) + ' same', out('echo', ['x'.repeat(290), 'same'])); for (const a of [['a b'], ['a', 'b'], ['a b', '']]) say('printf', out('printf', ['%s,', ...a]));` },
  { id: 'E10', what: 'the same length, and the old time put back', code: `
    const old = new Date(1e12); fs.writeFileSync('f', '0'); fs.utimesSync('f', old, old); await three(() => say('f', text('f')), i => { fs.writeFileSync('f', String(i + 1)); fs.utimesSync('f', old, old); });
    fs.writeFileSync('g', '0'); await three(() => say('g', text('g')), i => { const fd = fs.openSync('g', 'r+'); fs.writeSync(fd, String(i + 1), 0); fs.closeSync(fd); }); await three(() => say('m', fs.existsSync('m') + tried(() => text('m')).slice(0, 9)), i => i ? fs.unlinkSync('m') : fs.writeFileSync('m', 'm'));` },
  { id: 'E11', loose: true, what: 'the recorder runs no code of the program and changes no result', code: `
    let n = 0; const seen = f => { n = 0; const r = tried(f); say('odd', n + ' ' + (r?.length ?? r?.status ?? r)); }, trap = o => new Proxy(o, { get(t, k) { n++; return t[k]; }, has(t, k) { n++; return k in t; }, getOwnPropertyDescriptor(t, k) { n++; return Reflect.getOwnPropertyDescriptor(t, k); }, ownKeys(t) { n++; return Reflect.ownKeys(t); }, getPrototypeOf(t) { n++; return Reflect.getPrototypeOf(t); } });
    fs.writeFileSync('f', 'f'); const bad = { get encoding() { n++; throw new Error('mine'); } }, name = { toString() { n++; return 'f'; } }, url = Object.create(URL.prototype);
    for (const p of ['f', name, trap({}), null, undefined, '', 'a\\0b', 5000, Symbol('s'), url, {}, [], 1.5, Buffer.from([255, 254])]) for (const o of [undefined, 'utf8', null, bad, trap({ encoding: 'utf8' }), 'nope', 7, { get flag() { n++; return 'r'; } }]) { seen(() => fs.readFileSync(p, o)); }
    for (const m of ['readdirSync', 'writeFileSync', 'openSync', 'renameSync', 'mkdirSync', 'unlinkSync', 'mkdtempSync']) for (const p of [name, trap({}), null, undefined, url]) { seen(() => fs[m](p, name)); seen(() => fs[m](p, trap({}))); }
    for (const p of [name, trap({}), null, url]) { n = 0; say('odd', await fsp.readFile(p, bad).catch(e => e.name + e.code) + n); say('odd', await fsp.stat(p, bad).catch(e => e.name + e.code) + n); }
    for (const o of [undefined, null, {}, trap({}), trap({ env: trap({ PATH: process.env.PATH }) }), { env: null }, { env: {} }, { env: { get PATH() { n++; return process.env.PATH; } } }, { cwd: null }, { cwd: 5 }, { cwd: 'none' }, { shell: name }, { input: 5 }, { input: new Uint8Array(2) }, { stdio: 'ignore' }, { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }, { get cwd() { n++; throw new Error('mine'); } }, 5])
      for (const a of [undefined, null, [], ['-d', '.'], [5], [name], trap(['-d']), 'x']) for (const m of ['spawnSync', 'execFileSync']) seen(() => cp[m]('ls', a, o));
    for (const f of [undefined, null, name, '', 'no-such-program', 'a\\0']) for (const m of ['spawnSync', 'execFileSync', 'execSync']) seen(() => cp[m](f));
    const kid = o => new Promise(r => { n = 0; const end = x => { say('kid', x + n); r(); }; try { const c = new cp.ChildProcess(); c.once('error', e => end(e.code)); c.once('exit', x => end('exit' + x)); const v = c.spawn(o); say('kid', v); } catch (e) { end(e.name + e.code + e.message); } });
    for (const o of [undefined, null, {}, 5, { file: 'ls' }, { file: name }, { file: 'ls', args: ['ls', name] }, { file: 'ls', args: 5 }, { file: 'ls', get cwd() { n++; return W; } }, { file: 'ls', envPairs: 5 }, { file: 'no-such' }, trap({ file: 'ls' })]) await kid(o);
    for (const m of ['readFileSync', 'readFile', 'openSync', 'close', 'closeSync', 'rename']) { const { value, ...d } = Object.getOwnPropertyDescriptor(fs, m); say('shape', JSON.stringify([m, d, value.name, value.length])); }
    for (const [o, m] of [[cp, 'spawnSync'], [cp, 'execSync'], [cp.ChildProcess.prototype, 'spawn']]) { const { value, ...d } = Object.getOwnPropertyDescriptor(o, m); say('shape', JSON.stringify([m, d, value.name, value.length])); }
    say('this', await new Promise(r => fs.readFile('f', function (...a) { r(typeof this + a.length); })));` },
  { id: 'E12', what: 'a program that gets messages', code: `
    fs.writeFileSync('kid.mjs', 'process.once("message", m => { process.send(m * 2); process.disconnect(); })'); await three(i => new Promise(r => { const c = cp.fork('kid.mjs'); c.once('message', m => say('fork', m)); c.once('exit', r); c.send(i); }));` },
  { id: 'E13', what: 'one environment in another order, and one folder by two names', again: { 'printenv A B': 3, 'ls in d': 3 }, code: `
    const P = { PATH: process.env.PATH, TOKEN: ['secret', 'word'].join('-') }; for (const env of [{ ...P, A: '1', B: '2' }, { B: '2', A: '1', ...P, no: undefined }, { ...P, A: '1', no: undefined, B: '2' }]) say('printenv A B', cp.spawnSync('/bin/sh', ['-c', 'echo $A $B'], { env }).stdout);
    fs.mkdirSync('d'); fs.symlinkSync('d', 'e'); for (const cwd of ['d', 'e', W + '/d/../d']) say('ls in d', out('ls', [], { cwd }));` },
  { id: 'E14', what: 'requests that ask once, wait, try again, or send many queries', again: { a: 3, 'git --version': 3, 'select 1': 8, 'echo hi': 3 }, quiet: { conf: 'one time in each request, so it is a question', wait: 'it waits and asks again', false: 'it failed', 'select 2': 'only 7 queries' },
    says: [/Does each need to read conf each time\? 12 requests did/, /Does ask need to run echo hi 3 times in one request\?/], not: /checks|poll/, code: `
    const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(':memory:'); db.exec('create table t (v int)'); for (const f of ['a', 'conf', 'wait']) fs.writeFileSync(f, f); const q = t => say(t, JSON.stringify(db.prepare(t).get()));
    await root('ask', async () => { for (let i = 0; i < 3; i++) { say('a', text('a')); say('git --version', out('git', ['--version'])); } for (let i = 0; i < 3; i++) say('echo hi', out('echo', ['hi'])); for (let i = 0; i < 3; i++) say('false', cp.spawnSync('false').status); for (let i = 0; i < 8; i++) q('select 1'); for (let i = 0; i < 7; i++) q('select 2'); });
    for (let i = 0; i < 12; i++) { await root('each', async () => say('conf', text('conf'))); await root('checks', async () => { (await fsp.stat('conf')).size; fs.readdirSync('.'); }); } await root('poll', () => three(() => say('wait', text('wait')), () => sleep(20)));` },
  { id: 'E15', what: 'a command reads what the program writes to a database or an open file', code: `
    const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync('x.db'); db.exec('create table t (v int)'); const n = () => out(process.execPath, ['-e', 'console.log(new (require("node:sqlite").DatabaseSync)("x.db").prepare("select count(*) as n from t").get().n)']);
    await three(() => say('node', n()), i => db.exec('insert into t values (' + i + ')')); const h = await fsp.open('h', 'w'); await three(() => say('cat h', out('cat', ['h'])), i => h.write('x'));` },
  { id: 'E16', what: 'compare: files that the program names by chance, and a command with such a name', runs: ['1', '2'], loose: true, code: `
    const f = 'tmp-' + Math.random().toString(36).slice(2); fs.writeFileSync(f, 'x'); fs.mkdirSync('out/' + f, { recursive: true }); fs.writeFileSync('out/' + f + '/y', 'y'); fs.writeFileSync('steady', 's'); for (let i = 0; i < 3; i++) { say(f, text(f)); say('out/' + f + '/y', text('out/' + f + '/y')); say('steady', text('steady')); } for (let i = 0; i < 3; i++) say('cat ' + f, out('cat', [f]));`, compare: [[0, 1, []]] },
  { id: 'E17', what: 'compare: the file that a request no longer reads', runs: ['1', '2'], again: { conf: 5 }, code: `
    if (V === '1') fs.writeFileSync('conf', 'x'); await root('GET /', async () => { if (V === '1') for (let i = 0; i < 5; i++) say('conf', text('conf')); });`.replace(`if (V === '1') fs.writeFileSync('conf', 'x');`, `cp.execSync('echo x > conf');`), compare: [[0, 1, [/less often/, /conf: 5 times .* not at all now/]]] },
  { id: 'E18', what: 'a worker made from text inserts rows, and one that is stopped writes a file', code: `
    const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync('t.db'); db.exec('create table t (v int)'); const n = db.prepare('select count(*) as n from t'), ran = c => new Promise(r => new Worker(c, { eval: true }).once('exit', r));
    for (let i = 0; i < 9; i++) { say('select count(*) as n from t', n.get().n); await ran('new (require("node:sqlite").DatabaseSync)("t.db").exec("insert into t values (1)")'); }
    fs.writeFileSync('w.mjs', 'import fs from "node:fs"; fs.writeFileSync("k", process.argv[2]); setInterval(() => {}, 1000)'); fs.writeFileSync('k', '-');
    await three(() => say('cat k', out('cat', ['k'])), async i => { const w = new Worker(W + '/w.mjs', { argv: ['v' + i] }); while (text('k') !== 'v' + i) await sleep(5); await w.terminate(); });` },
  { id: 'E19', what: 'the current folder is gone', again: { f: 3 }, code: `fs.writeFileSync('f', 'f'); fs.mkdirSync('gone'); process.chdir('gone'); fs.rmdirSync(W + '/gone'); for (let i = 0; i < 3; i++) say('f', text(W + '/f')); say('r', tried(() => text('f'))); say('c', tried(() => cp.spawnSync('ls').status)); say('w', tried(() => fs.writeFileSync('x', 'x'))); say('s', await new Promise(r => cp.spawn('ls', { cwd: W }).once('exit', r)));` },
  { id: 'E20', what: 'a command that does not read its large input', code: `for (const i of 'abc') await new Promise(r => { const c = cp.spawn('/bin/sh', ['-c', 'head -c 1; exit 0']); let o = ''; c.stdin.on('error', () => {}); c.stdout.on('data', d => o += d); c.once('close', () => { say('head', o); r(); }); c.stdin.write(i.repeat(3e6)); });` },
];

const run = (cmd: string[], cwd: string, V = '') => new Promise<{ code: number | string; out: string; said: [string, string][] | undefined }>(ok => {
  const p = spawn(cmd[0], cmd.slice(1), { cwd, env: { ...process.env, LANG: 'C', LC_ALL: 'C', LC_TIME: 'C', V }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  p.once('close', (c, s) => ok({ code: c ?? s!, out, said: JSON.parse(/^@@(.*)$/m.exec(out)?.[1] ?? 'null') ?? undefined }));
});
const clean = (d: string) => { rmSync(d, { recursive: true, force: true }); mkdirSync(d); };

/** The most answers for one thing, one after the other, that are the same. */
function truth(said: [string, string][]) {
  const last = new Map<string, [string, number]>(), most = new Map<string, number>();
  for (const [thing, a] of said) { const l = last.get(thing), n = l && l[0] === a ? l[1] + 1 : 1; last.set(thing, [a, n]); most.set(thing, Math.max(n, most.get(thing) ?? 0)); }
  return most;
}

async function check(c: Case) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'perfly-again-'))), W = join(base, 'w'), file = join(base, 'p.mjs'), recs: string[] = [];
  try {
    writeFileSync(file, HEAD + c.code);
    for (const [i, V] of (c.runs ?? ['']).entries()) {
      clean(W); const alone = await run(['node', file], W, V); assert.ok(alone.said, alone.out);
      clean(W); recs.push(join(base, `rec${i}`)); const seen = await run(['node', CLI, 'why', '--no-heap', '--all', '--out', recs[i], '--', 'node', file], W, V);
      const plain = (l: [string, string][] | undefined) => l?.map(([a, b]) => c.id === 'E16' ? a.replace(/tmp-\w+/, '') : `${a}: ${b}`);
      assert.deepEqual([seen.code, plain(seen.said)], [alone.code, plain(alone.said)], 'the program does the same with the recorder');
      assert.doesNotMatch(seen.out, /^ +(?! |CPU samples).* is not recorded/m); // a busy machine can miss the clock marker of the samples
      for (const f of readdirSync(recs[i])) assert.ok(!readFileSync(join(recs[i], f), 'latin1').includes('secret-word'), `${f} has a secret`);
      if (i) continue;
      const most = truth(seen.said!), text = seen.out.slice(seen.out.indexOf('Asked again')), json = JSON.parse((await run(['node', CLI, 'explain', recs[i], '--json'], W)).out);
      // `each` is a question about many requests. Another perfly can say names with the full folder.
      const short = (w: string) => w.replaceAll(`${W}/`, '').replace(/^\/.*\/rep-[^/]*\/(?=.$)| in \/.*\/rep-[^/]*$/, '').replace(/^\/bin\/sh -c echo \$A \$B$/, 'printenv A B'), found = json.findings.filter((f: any) => f.kind === 'again' && !/each time\?/.test(f.title)), got: string[] = [...new Set<string>(found.flatMap((f: any) => f.whats.map(short)))];
      const again = c.again ?? {}, quiet = c.quiet ?? {};
      if (seen.said!.length && !c.loose) {
        assert.deepEqual(got.sort(), Object.keys(again).sort(), 'what perfly calls asked again');
        for (const [w, n] of Object.entries(again)) assert.equal(most.get(w), n, `the table says ${n} equal answers of ${w}`);
        for (const [w, n] of most) if (n >= 3 && !(w in again)) assert.ok(w in quiet, `${w} had ${n} equal answers, and the table does not say so`);
        for (const f of found) { assert.ok(f.most <= Math.max(...f.whats.map((w: string) => again[short(w)])), f.title); assert.equal(new Set(f.whats).size, f.whats.length, `${f.title}: one name two times`); }
        for (const [w, n] of Object.entries(again)) assert.ok(found.some((f: any) => f.most >= n && f.whats.some((x: string) => short(x) === w)), `no finding has ${n} calls for ${w}`);
      }
      for (const r of c.says ?? []) assert.match(text, r); if (c.not) assert.doesNotMatch(text, c.not);
    }
    for (const [a, b, lines] of c.compare ?? []) {
      const { out } = await run(['node', CLI, 'compare', recs[a], recs[b]], W), at = out.search(/^(No longer a|A)sked again/m), got = at < 0 ? [] : out.slice(at).split('\n').filter(Boolean);
      assert.equal(got.length, lines.length, `recording ${a} against ${b}:\n${got.join('\n')}`); lines.forEach((r, i) => assert.match(got[i], r));
    }
  } finally { if (!process.env.KEEP) rmSync(base, { recursive: true, force: true }); else console.log(c.id, base); }
}

const only = process.env.ONLY?.split(','), cases: Case[] = process.env.CASES ? (await import(resolve(process.env.CASES))).default : CASES;
for (const c of cases) if (!only || only.includes(c.id)) test(`asked again, ${c.id}: ${c.what}`, () => check(c));
