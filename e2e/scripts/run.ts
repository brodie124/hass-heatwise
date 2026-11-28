/**
 * Test launcher: `tsx scripts/run.ts <container|native> <playwright args...>`
 *
 *   npm run test:e2e [-- --project=m360-light]         container (default, reproducible screenshots)
 *   npm run test:e2e:native [-- <playwright args>]     native Chromium (debugging; screenshot assertions skipped)
 *   npm run test:e2e:ui                                native UI mode / trace viewer
 *
 * Container mode runs `docker compose run runner` in the instance's compose project: the runner joins
 * the HA network, publishes HA on localhost:<port> inside itself and gets docker.sock + the repo mounted.
 */
import { spawnSync } from 'node:child_process';
import { compose, composeEnv, run } from '../lib/compose';
import { HaEnv } from '../lib/ha-env';
import { resolveInstance } from '../lib/instance';

async function main(): Promise<number> {
  const [mode, ...args] = process.argv.slice(2);
  // --native-snapshots: compare/update against this machine's own win32/darwin baselines (never the committed linux ones)
  const nativeSnapshots = args.includes('--native-snapshots');
  const rest = args.filter((a) => a !== '--native-snapshots');
  if (mode !== 'container' && mode !== 'native') {
    console.error('usage: run.ts <container|native> <playwright args>');
    return 2;
  }
  const inst = resolveInstance();
  const env = new HaEnv(inst);
  if (!(await env.isHttpUp())) {
    console.error(`[run] Home Assistant "${inst.name}" is not answering on ${inst.origin}. Run: npm run env:up`);
    return 1;
  }

  if (mode === 'native') {
    if (rest.includes('--config=playwright.evidence.config.ts')) {
      console.error('[run] evidence images must be rendered in the container; use npm run evidence');
      return 1;
    }
    const res = spawnSync('npx', ['playwright', ...rest], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        HW_E2E_NAME: inst.name,
        HW_E2E_PORT: String(inst.port),
        ...(nativeSnapshots ? { HW_E2E_NATIVE_SNAPSHOTS: '1' } : {}),
      },
    });
    return res.status ?? 1;
  }

  const ui = rest.some((a) => a === '--ui' || a.startsWith('--ui-'));
  const ports = ui ? ['-p', `${process.env['HW_E2E_UI_PORT'] ?? '8080'}:8080`] : [];
  const probe = run('docker', ['image', 'inspect', `mcr.microsoft.com/playwright:v${composeEnv(inst)['HW_E2E_PW_VERSION']}-noble`], { stdio: 'ignore' });
  if (probe.status !== 0) console.log('[run] pulling the Playwright image (first run only)');
  const res = compose(inst, ['run', '--rm', '--no-deps', ...ports, 'runner', ...(rest[0] === 'test' ? rest : ['test', ...rest])], {
    stdio: 'inherit',
  });
  return res.status;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
