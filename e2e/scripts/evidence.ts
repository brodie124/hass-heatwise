/**
 * npm run evidence [-- <playwright args>]         "before" set (captured before the UI fixes of this run; kept in git)
 * npm run evidence:after [-- <playwright args>]   "after" set: the same screens plus the focused states of the six UX issues
 *
 * Resets the instance to the pristine seed (so every picture shows the same state), then runs
 * playwright.evidence.config.ts in the container. Output: e2e/evidence/<set>/<project>/*.png.
 */
import { spawnSync } from 'node:child_process';
import { resetInstance } from './env-reset';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const after = args.includes('--after');
  process.env['HW_EVIDENCE_SET'] = after ? 'after' : 'before';
  const rest = args.filter((a) => a !== '--after');
  await resetInstance((m) => console.log(`[evidence] ${m}`));
  const res = spawnSync(
    'npx',
    ['tsx', 'scripts/run.ts', 'container', 'test', '--config=playwright.evidence.config.ts', ...rest],
    { stdio: 'inherit', shell: process.platform === 'win32' },
  );
  return res.status ?? 1;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
