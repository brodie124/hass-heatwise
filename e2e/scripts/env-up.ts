/**
 * npm run env:up [-- --skip-build] [--keep-on-fail]
 *
 * Builds the UI (unless --skip-build), prepares the runtime folder, starts the disposable HA,
 * bootstraps it (onboarding, users, areas, Heatwise entry), snapshots the pristine state and leaves
 * it running. Instance: HW_E2E_NAME (default heatwise-e2e-ha), HW_E2E_PORT (default 8124).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { bootstrapHa } from '../lib/bootstrap';
import { compose } from '../lib/compose';
import { HaEnv } from '../lib/ha-env';
import { REPO_ROOT, resolveInstance } from '../lib/instance';
import { composeDown, prepareRuntime, takeSnapshot, wipeRuntime, writeCredentials } from '../lib/runtime';

const log = (m: string) => console.log(`[env:up] ${m}`);
const win = process.platform === 'win32';

function step(cmd: string, args: string[], cwd: string): void {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: win });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${res.status}) in ${cwd}`);
}

function buildUi(): void {
  const frontend = join(REPO_ROOT, 'frontend');
  if (!existsSync(join(frontend, 'node_modules'))) {
    log('frontend: npm ci');
    step('npm', ['ci'], frontend);
  }
  log('frontend: npm run build');
  step('npm', ['run', 'build'], frontend);
  log('node scripts/build-ui.mjs');
  step('node', ['scripts/build-ui.mjs'], REPO_ROOT);
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const inst = resolveInstance();
  log(`instance "${inst.name}" on port ${inst.port} (project ${inst.project})`);

  if (!args.has('--skip-build')) buildUi();

  // Clean slate: previous containers/volumes of this instance and its runtime folder.
  composeDown(inst);
  wipeRuntime(inst);
  prepareRuntime(inst);
  writeCredentials(inst);

  try {
    log('starting Home Assistant');
    const up = compose(inst, ['up', '-d', '--wait-timeout', '120', 'ha'], { stdio: 'inherit' });
    if (up.status !== 0) throw new Error('docker compose up failed');
    await bootstrapHa(inst, log);

    log('snapshotting the pristine state (clean stop, copy, start)');
    const env = new HaEnv(inst);
    await env.stop();
    takeSnapshot(inst);
    await env.start();
    log(`ready: ${inst.origin}/heatwise/ (credentials in ${inst.envFile}, not printed)`);
  } catch (e) {
    console.error(`[env:up] FAILED: ${e instanceof Error ? e.message : String(e)}`);
    if (args.has('--keep-on-fail')) {
      console.error('[env:up] --keep-on-fail: environment left running; remove it with npm run env:down');
    } else {
      console.error('[env:up] tearing the half-built environment down');
      composeDown(inst);
    }
    process.exitCode = 1;
  }
}

void main();
