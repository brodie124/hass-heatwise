/**
 * npm run test:matrix -- [--projects a,b] [--folders x,y] [--reset] [--log <file>]
 *
 * Runs the container suite folder by folder and project by project (the way the full suite is run: one folder x one project per
 * Playwright call, so every call fits a tool timeout and a failure names its folder), optionally with an `env:reset` before each
 * call, and prints one line per call: passed / skipped / failed / flaky and the runtime. A JSON line per call is appended to
 * `--log` (default test-results/matrix-<instance>.jsonl) for the coverage README.
 *
 * Defaults: every project, every folder under tests/ (`visual` last), `tests/ha` only in its two projects and `tests/harness`
 * only in desktop-light (their specs skip elsewhere by annotation; running them there only costs a start-up).
 * The instance comes from HW_E2E_NAME / HW_E2E_PORT like every other command.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { E2E_DIR, resolveInstance } from '../lib/instance';

const ALL_PROJECTS = ['desktop-light', 'desktop-dark', 'm360-light', 'm360-dark', 'm390-light', 'm390-dark', 'm412-light', 'm412-dark', 'text200'];
const LIMITED: Record<string, string[]> = { ha: ['desktop-light', 'm360-light'], harness: ['desktop-light'] };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const inst = resolveInstance();
const projects = arg('projects')?.split(',') ?? ALL_PROJECTS;
const allFolders = readdirSync(join(E2E_DIR, 'tests'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== '__screenshots__')
  .map((d) => d.name)
  .sort((a, b) => (a === 'visual' ? 1 : b === 'visual' ? -1 : a.localeCompare(b)));
const folders = arg('folders')?.split(',') ?? allFolders;
const reset = process.argv.includes('--reset');
const log = arg('log') ?? join(E2E_DIR, 'test-results', `matrix-${inst.name}.jsonl`);
mkdirSync(dirname(log), { recursive: true });

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const shell = process.platform === 'win32';

function count(out: string, word: string): number {
  const m = new RegExp(`^\\s+(\\d+) ${word}\\b`, 'm').exec(out);
  return m ? Number(m[1]) : 0;
}

let failed = 0;
for (const project of projects) {
  for (const folder of folders) {
    if (LIMITED[folder] && !LIMITED[folder]?.includes(project)) continue;
    if (reset) spawnSync(npm, ['run', 'env:reset'], { stdio: 'ignore', shell });
    const started = Date.now();
    const res = spawnSync(npm, ['run', 'test:e2e', '--', `--project=${project}`, `tests/${folder}`], {
      encoding: 'utf8',
      shell,
      maxBuffer: 256 * 1024 * 1024,
    });
    const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    const seconds = Math.round((Date.now() - started) / 1000);
    const row = {
      instance: inst.name,
      project,
      folder,
      passed: count(out, 'passed'),
      skipped: count(out, 'skipped'),
      failed: count(out, 'failed'),
      flaky: count(out, 'flaky'),
      seconds,
      exit: res.status,
    };
    appendFileSync(log, `${JSON.stringify(row)}\n`);
    appendFileSync(log.replace(/\.jsonl$/, `-${project}-${folder}.txt`), out);
    if (row.failed > 0 || res.status !== 0) failed += 1;
    console.log(
      `[matrix] ${project.padEnd(13)} ${folder.padEnd(22)} ${String(row.passed).padStart(4)} passed ${String(row.skipped).padStart(3)} skipped ` +
        `${String(row.failed).padStart(3)} failed ${row.flaky} flaky ${String(seconds).padStart(5)} s (exit ${res.status})`,
    );
  }
}
process.exit(failed > 0 ? 1 : 0);
