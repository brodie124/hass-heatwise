// bump-version tests (docs/11 § Integration release steps step 2).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { bumpVersion, promoteChangelog, setJsonVersion, setUiVersion } from '../bump-version.mjs';
import { checkVersions } from '../check-versions.mjs';
import { writeFile } from './helpers.mjs';

const roots = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

const UNRELEASED = '# Changelog\n\nIntro.\n\n## [Unreleased]\n\n### Fixed\n\n- A fix.\n\n## [1.0.0] - 2026-01-01\n\n### Added\n\n- x\n';

function repo({ changelog = UNRELEASED } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'heatwise-bump-'));
  roots.push(root);
  writeFile(
    root,
    'custom_components/heatwise/manifest.json',
    '{\n  "domain": "heatwise",\n  "requirements": [],\n  "version": "1.0.0"\n}\n',
  );
  writeFile(root, 'frontend/package.json', `${JSON.stringify({ name: 'heatwise', version: '1.0.0' }, null, 2)}\n`);
  writeFile(
    root,
    'frontend/package-lock.json',
    `${JSON.stringify(
      {
        name: 'heatwise',
        version: '1.0.0',
        lockfileVersion: 3,
        packages: { '': { name: 'heatwise', version: '1.0.0' }, 'node_modules/x': { version: '1.0.0' } },
      },
      null,
      2,
    )}\n`,
  );
  writeFile(root, 'frontend/src/app/core/version.ts', "export const UI_VERSION = '1.0.0';\n");
  writeFile(root, 'README.md', '# Heatwise\n\n> **Status:** `1.0.0` is a pre-release.\n');
  writeFile(root, 'CHANGELOG.md', changelog);
  return root;
}

const read = (root, path) => readFileSync(join(root, ...path.split('/')), 'utf8');

describe('bump-version', () => {
  it('writes every version source so check-versions passes with the tag', () => {
    const root = repo();
    bumpVersion('1.1.0-beta.1', { root, date: '2026-12-08' });

    const result = checkVersions(root, { tag: '1.1.0-beta.1' });
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.match(read(root, 'CHANGELOG.md'), /^## \[1\.1\.0-beta\.1\] - 2026-12-08\n\n### Fixed\n\n- A fix\.$/m);
    assert.match(read(root, 'README.md'), /\*\*Status:\*\* `1\.1\.0-beta\.1`/);
  });

  it('keeps the manifest formatting and only touches the root package in the lockfile', () => {
    const root = repo();
    bumpVersion('1.1.0', { root, date: '2026-12-08' });

    assert.equal(
      read(root, 'custom_components/heatwise/manifest.json'),
      '{\n  "domain": "heatwise",\n  "requirements": [],\n  "version": "1.1.0"\n}\n',
    );
    const lock = JSON.parse(read(root, 'frontend/package-lock.json'));
    assert.equal(lock.version, '1.1.0');
    assert.equal(lock.packages[''].version, '1.1.0');
    assert.equal(lock.packages['node_modules/x'].version, '1.0.0');
  });

  it('leaves an existing entry for the version alone', () => {
    const text = '# Changelog\n\n## [1.1.0] - 2026-12-01\n\n- y\n';
    assert.equal(promoteChangelog(text, '1.1.0', '2026-12-08'), text);
  });

  it('refuses a changelog with nothing to release, without writing any file', () => {
    const root = repo({ changelog: '# Changelog\n\n## [1.0.0] - 2026-01-01\n' });
    assert.throws(() => bumpVersion('1.1.0', { root, date: '2026-12-08' }), /neither an "## \[Unreleased\]"/);
    assert.match(read(root, 'frontend/package.json'), /"version": "1\.0\.0"/);
  });

  it('refuses an empty Unreleased section', () => {
    assert.throws(
      () => promoteChangelog('## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n', '1.1.0', '2026-12-08'),
      /is empty/,
    );
  });

  it('rejects versions and dates in the wrong format', () => {
    const root = repo();
    assert.throws(() => bumpVersion('v1.1.0', { root }), /not a MAJOR\.MINOR\.PATCH/);
    assert.throws(() => bumpVersion('1.1.0', { root, date: '08/12/2026' }), /not a YYYY-MM-DD/);
  });

  it('setJsonVersion and setUiVersion keep quotes and spacing', () => {
    assert.equal(setJsonVersion('{ "version" : "1.0.0" }', '2.0.0'), '{ "version" : "2.0.0" }');
    assert.equal(setUiVersion('export const UI_VERSION = "1.0.0";', '2.0.0'), 'export const UI_VERSION = "2.0.0";');
  });
});
