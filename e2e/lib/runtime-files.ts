/**
 * Read/write access to the runtime COPY of the integration's UI (`www/`), so service-worker update
 * tests can change what HA serves without touching the repository.
 *
 * HA serves www/ from disk on every request except the static `assets/` and `icons/` paths, which it
 * registers at startup (docs/04 § Static UI serving): changes to index.html, sw.js and manifest take
 * effect immediately; new files below assets/ need a container restart (`container.restart()`).
 * `env:reset` restores the pristine www/ from the snapshot.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Instance } from './instance';

export class RuntimeFiles {
  constructor(private readonly _inst: Instance) {}

  /** Absolute path of www/ in the runtime copy. */
  get wwwDir(): string {
    return this._inst.wwwDir;
  }

  private resolveInside(rel: string): string {
    const abs = resolve(this.wwwDir, rel);
    if (abs !== this.wwwDir && !abs.startsWith(this.wwwDir + sep)) {
      throw new Error(`"${rel}" escapes the runtime www/ folder`);
    }
    return abs;
  }

  read(rel: string): string {
    return readFileSync(this.resolveInside(rel), 'utf8');
  }

  write(rel: string, content: string | Buffer): void {
    const abs = this.resolveInside(rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }

  remove(rel: string): void {
    rmSync(this.resolveInside(rel), { force: true, recursive: true });
  }

  exists(rel: string): boolean {
    return existsSync(this.resolveInside(rel));
  }

  /** Posix-style relative paths of every file below www/. */
  list(): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else out.push(relative(this.wwwDir, abs).split(sep).join('/'));
      }
    };
    walk(this.wwwDir);
    return out.sort();
  }

  /** Rewrites the cache name inside sw.js, producing a "new UI version" for SW update journeys. */
  bumpServiceWorker(suffix: string): void {
    const sw = this.read('sw.js');
    this.write('sw.js', sw.replace(/heatwise-ui-([\w.-]+)/, `heatwise-ui-$1-${suffix}`));
  }
}
