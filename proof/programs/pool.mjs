// 8 jobs of 40 ms share a pool of N.
import { resource } from '../../sdk/js/index.js';
import { job, sleep } from './lib.mjs';
const pool = resource('connections', +process.argv[2]);
await Promise.all(Array.from({ length: 8 }, () => job('query', () => pool.hold(() => sleep(40)))));
