/**
 * Resolves "which disposable Home Assistant am I talking to" for scripts and tests.
 *
 * One instance = one name (HW_E2E_NAME) + one host port (HW_E2E_PORT). Everything else (compose
 * project, container, runtime folder, credentials file) derives from the name, so several
 * instances can run at once from different worktrees.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const DEFAULT_NAME = 'heatwise-e2e-ha';
export const DEFAULT_PORT = 8124;

/** Walks up from the working directory (e2e/ in every mode) to the repository root. */
function findRepoRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, 'dev', 'e2e', 'docker-compose.yml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Run the e2e commands from the e2e/ folder of the Heatwise repository');
    dir = parent;
  }
}

/** Repository root (the repo is mounted at /repo in the runner container). */
export const REPO_ROOT = findRepoRoot();
export const E2E_DIR = join(REPO_ROOT, 'e2e');
export const DEV_E2E_DIR = join(REPO_ROOT, 'dev', 'e2e');

export type Role = 'admin' | 'user' | 'readonly';

export interface Credentials {
  readonly username: string;
  readonly password: string;
}

export interface Instance {
  readonly name: string;
  readonly port: number;
  /** HA container name (== name). */
  readonly container: string;
  /** Compose project name derived from the name (lowercase, [a-z0-9_-]). */
  readonly project: string;
  readonly origin: string;
  /** The app's OAuth client id and redirect uri: `<origin>/heatwise/`. */
  readonly clientId: string;
  readonly runtimeDir: string;
  readonly configDir: string;
  readonly snapshotDir: string;
  /** www/ of the runtime COPY of the integration (never the repo's). */
  readonly wwwDir: string;
  readonly envFile: string;
  readonly inDocker: boolean;
}

export function sanitizeProject(name: string): string {
  const p = name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+/, '');
  if (p.length === 0) {
    throw new Error(`HW_E2E_NAME "${name}" cannot be turned into a compose project name`);
  }
  return p;
}

export function resolveInstance(env: NodeJS.ProcessEnv = process.env): Instance {
  const name = env['HW_E2E_NAME'] || DEFAULT_NAME;
  const port = Number(env['HW_E2E_PORT'] || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`HW_E2E_PORT must be a port between 1024 and 65535, got "${env['HW_E2E_PORT']}"`);
  }
  if (port === 8123) {
    throw new Error('Port 8123 belongs to the dev environment (heatwise-dev-ha); choose another HW_E2E_PORT');
  }
  if (name === 'heatwise-dev-ha') {
    throw new Error('heatwise-dev-ha is the dev container; choose another HW_E2E_NAME');
  }
  const runtimeDir = join(DEV_E2E_DIR, '.runtime', sanitizeProject(name));
  const origin = `http://localhost:${port}`;
  return {
    name,
    port,
    container: name,
    project: sanitizeProject(name),
    origin,
    clientId: `${origin}/heatwise/`,
    runtimeDir,
    configDir: join(runtimeDir, 'config'),
    snapshotDir: join(runtimeDir, 'snapshot'),
    wwwDir: join(runtimeDir, 'config', 'custom_components', 'heatwise', 'www'),
    envFile: join(runtimeDir, 'instance.env'),
    inDocker: env['HW_E2E_IN_DOCKER'] === '1',
  };
}

/** Parses KEY=VALUE lines (no quoting rules beyond trimming; values never contain newlines). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

/**
 * Per-instance credentials written by env:up into the git-ignored instance.env.
 * Never log the result.
 */
export function loadCredentials(inst: Instance): Record<Role, Credentials> {
  if (!existsSync(inst.envFile)) {
    throw new Error(`No credentials for instance "${inst.name}". Run "npm run env:up" first (expected ${inst.envFile}).`);
  }
  const vars = parseEnvFile(readFileSync(inst.envFile, 'utf8'));
  const read = (role: string): Credentials => {
    const username = vars[`HW_E2E_${role}_USER`];
    const password = vars[`HW_E2E_${role}_PASSWORD`];
    if (!username || !password) {
      throw new Error(`instance.env of "${inst.name}" lacks HW_E2E_${role}_USER/PASSWORD; run env:up again`);
    }
    return { username, password };
  };
  return { admin: read('ADMIN'), user: read('USER'), readonly: read('READONLY') };
}
