// The truth is in the source of each program: how often each function is called, and with what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '../bin.js');
const PROGRAM = `
import { appendFileSync } from 'node:fs';
const busy = ms => { const t = performance.now(); let x = 0; while (performance.now() - t < ms) x++; return x; };
class Box { #n = 0; add() { this.#n++; return busy(8); } }
let reads = 0; const trap = { get value() { reads++; return 1; } };
function plain(o, list) { busy(8); return o.a + list.length; }
const arrow = ({ a, b }, n = 2) => { busy(8); return a + b + n; };
function order(m) { busy(8); return m.size; }
function looped(n) { for (const x of [1, 2, 3]) busy(3); return n; }
function getter(o) { busy(8); return 0; }
const bytes = new Uint8Array(24), key = () => { reads++; return 'a'; };
function view(b) { busy(8); return b.byteOffset; }
const computed = ({ [key()]: a }) => { busy(8); return a; };
function scan(n) { for (;;) { busy(2); if (++n % 4 === 0) return n; } }
for (let i = 0; i < 12; i++) {
  view(bytes.subarray(i, i + 1)); scan(4 * i); computed({ a: 1 }); // the same bytes at another place, a new number each time, and a name that only code can tell: none
  plain({ a: i % 3 }, [1, 2]);              // 3 inputs: 9 repeats
  arrow({ a: 1, b: i % 4 });                // 4 inputs: 8 repeats
  order(new Map([[i % 2 ? 1 : '1', 0]]));   // 1 and '1' are not the same: 10 repeats
  new Box().add();                          // a new object each time, with a part that nobody can see: none
  looped(1); getter(trap);                  // getter: 11 repeats
}
appendFileSync(process.argv[2], reads + ' ');
`;

test('repeats: counts the calls with the same arguments, runs no code of the program for it, and says what it cannot compare', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfly-repeats-test-'));
  try {
    const file = join(dir, 'program.mjs'), rec = join(dir, 'rec'), log = join(dir, 'log'), run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(file, PROGRAM); run('why', '--out', rec, '--no-heap', '--', process.execPath, file, log);
    const r = JSON.parse(run('repeats', rec, '--json')) as { functions: { name: string; calls: number; again: number; repeatUs: number }[]; total: number; not: { name: string; why: string }[] };
    assert.deepEqual(Object.fromEntries(r.functions.filter(f => f.name !== 'busy').map(f => [f.name, [f.again, f.calls]]).sort()), { arrow: [8, 12], getter: [11, 12], order: [10, 12], plain: [9, 12] });
    assert.match(r.not.find(f => f.name === 'scan')!.why, /begins with a loop/); assert.match(r.not.find(f => f.name === 'computed')!.why, /is computed/);
    assert.ok(!r.functions.some(f => f.name === 'add'), 'a new object each time'); assert.notEqual(r.functions.find(f => f.name === 'getter')!.repeatUs, 0);
    // `busy` gets the same time again in nearly every call. Most of that is the repeats of its callers, so it does not have it too.
    assert.ok(r.functions.reduce((s, f) => s + f.repeatUs, 0) <= r.total, 'no time is counted twice');
    assert.match(r.not.find(f => f.name === 'looped')!.why, /begins with a loop/);
    assert.equal(readFileSync(log, 'utf8'), '12 12 ', 'both runs did all the work, and nobody read the getter or asked for the key again');
    // After an edit, another function can be at the line of the recorded one.
    writeFileSync(file, PROGRAM.replace('function plain', 'function other() {}\nfunction plain'));
    assert.throws(() => run('repeats', rec), /program\.mjs changed after the recorded program began/); assert.equal(readFileSync(log, 'utf8'), '12 12 ', 'it did not run');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
