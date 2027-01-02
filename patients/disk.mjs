/* Takes disk in known amounts, as disk.py does: `node disk.mjs SHELF WORK`. The truth is in test/disk.test.ts. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, readdir, mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const MB = 1 << 20, [, me, shelf, work, n] = process.argv;

async function copyShelf(to) {
  await mkdir(to);
  for (const f of await readdir(shelf)) await copyFile(join(shelf, f), join(to, f));
}
async function writeDraft(path) {
  const f = await open(path, 'w');
  for (let i = 0; i < 6; i++) await f.write(randomBytes(MB));
  await f.close();
}
async function child() {
  await copyShelf(join(work, `child-${n}`));
  const draft = join(work, `draft-${n}`);
  await writeDraft(draft);
  await sleep(150);
  unlinkSync(draft);
}
async function main() {
  for (const k of [0, 1]) execFileSync(process.execPath, [me, shelf, work, `${k}`]);
  cpSync(shelf, join(work, 'whole'), { recursive: true });
  execFileSync('cp', [process.platform === 'darwin' ? '-cR' : '-R', shelf, join(work, 'clone')]);
  writeFileSync(join(work, 'list'), randomBytes(MB));
  await sleep(150);
  rmSync(join(work, 'child-0'), { recursive: true });
  await sleep(150);
}
await (n === undefined ? main() : child());
