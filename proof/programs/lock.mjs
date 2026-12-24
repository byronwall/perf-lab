// 4 jobs take one lock. Each holds it for N ms.
import { resource } from '../../sdk/js/index.js';
import { job, sleep } from './lib.mjs';
const lock = resource('ledger');
await Promise.all(Array.from({ length: 4 }, () => job('transfer', () => lock.hold(() => sleep(+process.argv[2])))));
