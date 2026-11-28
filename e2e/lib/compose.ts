/** docker compose + docker CLI wrappers for the scripts (host side only; tests use lib/docker.ts). */
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_E2E_DIR, E2E_DIR, REPO_ROOT, type Instance } from './instance';

export const COMPOSE_FILE = join(DEV_E2E_DIR, 'docker-compose.yml');
export const HA_IMAGE = 'ghcr.io/home-assistant/home-assistant:2026.11.2';

/** The exact @playwright/test version pinned in e2e/package.json (the runner image tag follows it). */
export function playwrightVersion(): string {
  const pkg = JSON.parse(readFileSync(join(E2E_DIR, 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  };
  const v = pkg.devDependencies['@playwright/test'];
  if (!v || !/^\d+\.\d+\.\d+$/.test(v)) throw new Error('@playwright/test must be pinned to an exact version');
  return v;
}

export function composeEnv(inst: Instance): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HW_E2E_NAME: inst.name,
    HW_E2E_PORT: String(inst.port),
    HW_E2E_RUNTIME: inst.runtimeDir,
    HW_E2E_REPO: REPO_ROOT,
    HW_E2E_PW_VERSION: playwrightVersion(),
    // The Windows Docker CLI would otherwise translate the /var/run/docker.sock mount source.
    MSYS_NO_PATHCONV: '1',
    COMPOSE_CONVERT_WINDOWS_PATHS: '0',
  };
}

export interface RunResult {
  status: number;
  stdout: string;
}

export function run(cmd: string, args: string[], opts: SpawnSyncOptions = {}): RunResult {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (res.error) throw res.error;
  return { status: res.status ?? 1, stdout: typeof res.stdout === 'string' ? res.stdout : '' };
}

export function compose(inst: Instance, args: string[], opts: SpawnSyncOptions = {}): RunResult {
  return run('docker', ['compose', '-p', inst.project, '-f', COMPOSE_FILE, '--profile', 'runner', ...args], {
    env: composeEnv(inst),
    ...opts,
  });
}

/**
 * Runs a shell command as root inside a throwaway container of the HA image, with the instance's
 * runtime folder mounted at /rt. Used for copies/deletes of files that HA (root) created, so the
 * same code works on Windows, macOS and Linux.
 */
export function inRuntimeContainer(inst: Instance, script: string): void {
  const res = run(
    'docker',
    [
      'run', '--rm', '--entrypoint', 'sh',
      '-v', `${inst.runtimeDir}:/rt`,
      HA_IMAGE, '-c', script,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
  );
  if (res.status !== 0) throw new Error(`runtime helper container failed (exit ${res.status}): ${script}`);
}
