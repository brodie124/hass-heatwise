// check-versions tests (docs/11 § Integration release steps step 2, § CI validation).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';

import {
  PLACEHOLDER_VERSION,
  checkVersions,
  hasChangelogEntry,
  parseChangelogVersion,
  parseUiVersion,
} from '../check-versions.mjs';
import { REPO_ROOT, writeFile } from './helpers.mjs';

const P = PLACEHOLDER_VERSION;
const roots = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

function repo({ manifest = P, pkg = P, ui = P, changelog = '1.0.0' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'heatwise-cv-'));
  roots.push(root);
  writeFile(root, 'custom_components/heatwise/manifest.json', JSON.stringify({ domain: 'heatwise', version: manifest }));
  writeFile(root, 'frontend/package.json', JSON.stringify({ name: 'heatwise', version: pkg }));
  writeFile(root, 'frontend/src/app/core/version.ts', `export const UI_VERSION = '${ui}';\n`);
  writeFile(root, 'CHANGELOG.md', `# Changelog\n\n## [Unreleased]\n\n## [${changelog}] - 2026-02-01\n\n### Added\n- x\n\n## [0.9.0] - 2026-01-01\n`);
  return root;
}

describe('check-versions', () => {
  it('passes with the committed placeholders', () => {
    const result = checkVersions(repo());
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('passes with a stamped manifest, including build metadata', () => {
    assert.equal(checkVersions(repo({ manifest: '1.0.0-beta.9+gabc1234' })).ok, true);
    assert.equal(checkVersions(repo({ manifest: '1.0.0' })).ok, true);
  });

  for (const [field, label] of [
    ['pkg', 'frontend/package.json'],
    ['ui', 'frontend/src/app/core/version.ts'],
  ]) {
    it(`fails when ${label} is not the placeholder`, () => {
      const result = checkVersions(repo({ [field]: '1.0.0' }));
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.startsWith(`${label}: version "1.0.0" must be the placeholder`)), result.errors.join('\n'));
    });
  }

  it('fails with a clear message for each missing file', () => {
    for (const file of [
      'custom_components/heatwise/manifest.json',
      'frontend/package.json',
      'frontend/src/app/core/version.ts',
      'CHANGELOG.md',
    ]) {
      const root = repo();
      unlinkSync(join(root, ...file.split('/')));
      const result = checkVersions(root);
      assert.equal(result.ok, false, file);
      assert.ok(result.errors.some((e) => e.startsWith(`${file}: file not found`)), result.errors.join('\n'));
    }
  });

  it('fails on invalid JSON and a missing UI_VERSION', () => {
    const root = repo();
    writeFile(root, 'frontend/package.json', '{ not json');
    writeFile(root, 'frontend/src/app/core/version.ts', 'export const OTHER = 1;\n');
    const { errors } = checkVersions(root);
    assert.ok(errors.some((e) => /package\.json: invalid JSON/.test(e)));
    assert.ok(errors.some((e) => /UI_VERSION/.test(e)));
  });

  it('rejects a non-SemVer manifest version', () => {
    const result = checkVersions(repo({ manifest: '1.0' }));
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => /not a MAJOR\.MINOR\.PATCH/.test(e)));
  });

  it('uses the newest (first) changelog entry and skips a bare [Unreleased] heading', () => {
    assert.equal(parseChangelogVersion('## [Unreleased]\n\n## [1.2.0] - 2026-02-01\n\n## [1.1.0]\n'), '1.2.0');
    assert.equal(parseChangelogVersion('## [1.0.0] - Unreleased\n## [0.9.0]\n'), '1.0.0');
  });

  it('finds a changelog entry by exact version', () => {
    const text = '## [1.0.0-beta.10] - 2026-02-01\n## [1.0.0-beta.1]\n';
    assert.equal(hasChangelogEntry(text, '1.0.0-beta.1'), true);
    assert.equal(hasChangelogEntry(text, '1.0.0-beta.10'), true);
    assert.equal(hasChangelogEntry(text, '1.0.0-beta.2'), false);
    assert.equal(hasChangelogEntry('## [1x0x0]\n', '1.0.0'), false);
  });

  it('parses UI_VERSION with single or double quotes', () => {
    assert.equal(parseUiVersion("export const UI_VERSION = '1.0.0';"), '1.0.0');
    assert.equal(parseUiVersion('export const UI_VERSION = "2.3.4"'), '2.3.4');
    assert.equal(parseUiVersion('const UI_VERSION = 1'), null);
  });

  describe('--tag (11 § Repositories: integration tag is X.Y.Z)', () => {
    it('passes when the stamped manifest equals the tag and the changelog has its entry', () => {
      assert.equal(checkVersions(repo({ manifest: '1.0.0' }), { tag: '1.0.0' }).ok, true);
    });
    it('fails when the manifest was not stamped', () => {
      const result = checkVersions(repo(), { tag: '1.0.0' });
      assert.ok(result.errors.some((e) => /tag "1\.0\.0" does not equal .* "0\.0\.0-dev"/.test(e)), result.errors.join('\n'));
    });
    it('fails when the tag differs', () => {
      const result = checkVersions(repo({ manifest: '1.0.0' }), { tag: '1.0.1' });
      assert.ok(result.errors.some((e) => /tag "1\.0\.1" does not equal/.test(e)));
    });
    it('fails when the changelog has no entry for the tag', () => {
      const result = checkVersions(repo({ manifest: '1.1.0', changelog: '1.0.0' }), { tag: '1.1.0' });
      assert.deepEqual(result.errors, ['CHANGELOG.md: no "## [1.1.0]" entry for the release']);
    });
    it('fails with a hint for a v-prefixed tag', () => {
      const result = checkVersions(repo({ manifest: '1.0.0' }), { tag: 'v1.0.0' });
      assert.ok(result.errors.some((e) => /no "v" prefix/.test(e)));
    });
  });

  describe('CLI', () => {
    const script = join(REPO_ROOT, 'scripts', 'check-versions.mjs');
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

    it('exits 0 and prints OK when consistent', () => {
      const result = run('--root', repo());
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /OK/);
    });
    it('exits 1 when a placeholder was replaced', () => {
      const result = run('--root', repo({ ui: '9.9.9' }));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /version\.ts: version "9\.9\.9" must be the placeholder/);
    });
    it('exits 1 when --tag differs', () => {
      const result = run('--root', repo(), '--tag', '2.0.0');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /tag "2\.0\.0"/);
    });
    it('exits 2 on bad arguments', () => {
      assert.equal(run('--bogus').status, 2);
    });
  });
});
