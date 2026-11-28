/**
 * npm run env:reset
 *
 * Restores the pristine post-bootstrap state: stop HA, replace config/ with the snapshot taken by
 * env:up (HA storage, database, the runtime copy of the integration incl. www/), start HA and wait
 * until Heatwise is loaded. Takes about the time of one HA restart (20-40 s). Credentials stay valid
 * (users live in the snapshot); refresh tokens issued after env:up are gone, so fixtures sign in anew.
 */
import { HaEnv } from '../lib/ha-env';
import { resolveInstance } from '../lib/instance';
import { restoreSnapshot } from '../lib/runtime';

export async function resetInstance(log: (m: string) => void = (m) => console.log(`[env:reset] ${m}`)): Promise<void> {
  const inst = resolveInstance();
  const env = new HaEnv(inst);
  log(`resetting "${inst.name}"`);
  await env.stop();
  restoreSnapshot(inst);
  await env.start();
  log('ready');
}

if (process.argv[1]?.includes('env-reset')) {
  resetInstance().catch((e: unknown) => {
    console.error(`[env:reset] FAILED: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
