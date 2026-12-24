// The parent starts a Node process that sleeps N ms, and waits for its exit.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { job } from './lib.mjs';
if (process.argv[3] === 'child') setTimeout(() => process.exit(), +process.argv[2]);
else await job('build', async () => { await once(spawn(process.execPath, [import.meta.filename, process.argv[2], 'child'], { stdio: 'inherit' }), 'exit'); });
