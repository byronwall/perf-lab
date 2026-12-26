/** node site/record.ts: records the demo shop and writes site/demo/shop.txt, the packed recording that the live demo shows. Takes about 20 s.
 *  Run it again when the page needs data that this recording does not have. The text on the site reads its numbers from the same file. */
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '..'), out = join(root, 'tmp/site-shop');
rmSync(out, { recursive: true, force: true });
execFileSync(process.execPath, ['src/cli.ts', 'why', '--page', '--out', out, '--title', 'Shop demo', '--port', '4886', '--drive', 'node demo/visit.mjs', '--', 'node', 'demo/shop.mjs'], { cwd: root, stdio: 'inherit', env: { ...process.env, PORT: '4886' } });
const packed = /<script id="recording" type="text\/plain">([^<]+)<\/script>/.exec(readFileSync(join(out, 'page.html'), 'utf8'))?.[1];
if (!packed) throw new Error('the page holds no recording');
// The recording names files on this Mac. The site shows them as they are in the repository.
const text = gunzipSync(Buffer.from(packed, 'base64')).toString().replaceAll(root, '/perfly').replaceAll(homedir(), '/home');
if (/\/Users\/|\/var\/folders/.test(text)) throw new Error(`a local path is left: ${/.{40}(\/Users\/|\/var\/folders).{60}/.exec(text)?.[0]}`);
const file = join(root, 'site/demo/shop.txt'); writeFileSync(file, gzipSync(text, { level: 9 }).toString('base64'));
console.log(`${file}: ${(readFileSync(file).length / 1e6).toFixed(2)} MB`);
