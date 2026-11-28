/**
 * Fixtures of the PWA / service-worker group (e2e/tests/pwa). Extends the core fixtures; the core is never edited.
 *
 *   sw          (page) => ServiceWorkerProbe, see pages/pwa/service-worker.page.ts
 *   guard       RuntimeGuard: remembers the runtime files a test edits and restores them on teardown
 *               (the integration manifest needs an HA restart to take effect, so it restarts after restoring)
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test as base, type HaContainer } from './index';
import { engine } from '../lib/docker';
import type { HaEnv } from '../lib/ha-env';
import { REPO_ROOT } from '../lib/instance';
import type { RuntimeFiles } from '../lib/runtime-files';
import { ServiceWorkerProbe } from '../pages/pwa/service-worker.page';

/** Edits files of the runtime COPY of the integration and puts everything back on teardown. */
export class RuntimeGuard {
  private readonly _www = new Map<string, string | null>();
  private _manifestOriginal: string | null = null;

  constructor(
    private readonly _env: HaEnv,
    private readonly _runtime: RuntimeFiles,
    private readonly _container: HaContainer,
  ) {}

  /** The integration's manifest.json in the runtime copy (HA reads `version` at start). */
  private get manifestPath(): string {
    return join(this._env.inst.configDir, 'custom_components', 'heatwise', 'manifest.json');
  }

  /** Reads a file below www/. */
  readWww(rel: string): string {
    return this._runtime.read(rel);
  }

  /** Writes a file below www/ and remembers its original content. */
  writeWww(rel: string, content: string): void {
    this.remember(rel);
    this._runtime.write(rel, content);
  }

  /** Remembers www/<rel> (or its absence) so teardown can restore it. */
  remember(rel: string): void {
    if (!this._www.has(rel)) {
      this._www.set(rel, this._runtime.exists(rel) ? this._runtime.read(rel) : null);
    }
  }

  /** Sets the integration `version` in the runtime manifest. Takes effect after the next HA restart. */
  setIntegrationVersion(version: string): void {
    const raw = readFileSync(this.manifestPath, 'utf8');
    this._manifestOriginal ??= raw;
    const manifest = JSON.parse(raw) as Record<string, unknown>;
    manifest['version'] = version;
    writeFileSync(this.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  /** Puts everything back; restarts HA when the manifest was changed. Called by the fixture teardown. */
  async restore(): Promise<void> {
    for (const [rel, content] of this._www) {
      if (content === null) this._runtime.remove(rel);
      else this._runtime.write(rel, content);
    }
    this._www.clear();
    if (this._manifestOriginal !== null) {
      writeFileSync(this.manifestPath, this._manifestOriginal);
      this._manifestOriginal = null;
      await this._container.restart();
    }
  }
}

/**
 * The SW-12 kill-switch worker as the release tooling builds it: `node scripts/build-ui.mjs --kill-switch --root <root>`
 * run on a throw-away root that holds the repo's Angular output, the static files and a manifest.json with `version`.
 * (The runtime copy of the integration has no Angular output, so it cannot be the root itself.)
 */
export function buildKillSwitchWorker(version: string): string {
  const root = mkdtempSync(join(tmpdir(), 'hw-kill-switch-'));
  try {
    cpSync(join(REPO_ROOT, 'frontend', 'dist', 'heatwise', 'browser'), join(root, 'frontend', 'dist', 'heatwise', 'browser'), {
      recursive: true,
    });
    cpSync(join(REPO_ROOT, 'frontend', 'static'), join(root, 'frontend', 'static'), { recursive: true });
    const integration = join(root, 'custom_components', 'heatwise');
    mkdirSync(integration, { recursive: true });
    writeFileSync(join(integration, 'manifest.json'), JSON.stringify({ version }));
    const res = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'build-ui.mjs'), '--root', root, '--kill-switch', '--quiet'], {
      encoding: 'utf8',
    });
    if (res.status !== 0) throw new Error(`build-ui --kill-switch failed: ${res.stderr || res.stdout}`);
    return readFileSync(join(integration, 'www', 'sw.js'), 'utf8');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Freezes / thaws the HA container: sockets stay open but nothing answers (a silent connection). */
export class HaFreezer {
  constructor(private readonly _env: HaEnv) {}

  private act(action: 'pause' | 'unpause'): Promise<unknown> {
    return engine('POST', `/containers/${encodeURIComponent(this._env.inst.container)}/${action}`);
  }

  pause(): Promise<unknown> {
    return this.act('pause');
  }

  unpause(): Promise<unknown> {
    return this.act('unpause');
  }
}

export const test = base.extend<{
  sw: (page: Page) => ServiceWorkerProbe;
  guard: RuntimeGuard;
  freezer: HaFreezer;
  haSafetyNet: void;
}>({
  freezer: async ({ env }, use) => {
    const freezer = new HaFreezer(env);
    try {
      await use(freezer);
    } finally {
      await freezer.unpause();
    }
  },
  // Whatever a test did to the container, the next one starts with HA running and loaded.
  haSafetyNet: [
    async ({ env }, use) => {
      await use();
      await engine('POST', `/containers/${encodeURIComponent(env.inst.container)}/unpause`);
      if (!(await env.container.isRunning())) await env.start();
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern
  sw: async ({}, use) => {
    await use((page: Page) => new ServiceWorkerProbe(page));
  },
  guard: async ({ env, runtime, container }, use) => {
    const guard = new RuntimeGuard(env, runtime, container);
    try {
      await use(guard);
    } finally {
      await guard.restore();
    }
  },
});

export { expect } from './index';
