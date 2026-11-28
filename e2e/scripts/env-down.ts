/**
 * npm run env:down [-- --keep-runtime]
 *
 * Removes everything env:up and the runner created for this instance: the HA container, the compose
 * network, the node_modules volume and (unless --keep-runtime) the runtime folder with its snapshot
 * and credentials. Safe to run any number of times, also after a failed run.
 */
import { composeDown, wipeRuntime } from '../lib/runtime';
import { resolveInstance } from '../lib/instance';

const inst = resolveInstance();
console.log(`[env:down] removing "${inst.name}" (project ${inst.project})`);
composeDown(inst);
if (!process.argv.includes('--keep-runtime')) wipeRuntime(inst);
console.log('[env:down] done');
