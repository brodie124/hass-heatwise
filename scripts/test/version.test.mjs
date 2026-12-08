// version tests: git-height versions (docs/11 § Version numbering).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { checkVersions } from '../check-versions.mjs';
import { computeVersion, promoteChangelog, readVersionConfig, stampManifest } from '../version.mjs';
import { REPO_ROOT, writeFile } from './helpers.mjs';

const roots = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

const MANIFEST = '{\n  "domain": "heatwise",\n  "requirements": [],\n  "version": "0.0.0-dev"\n}\n';
const CONFIG = { version: '1.0.0-beta.{height}', heightOffset: 8, heightIgnorePaths: ['CHANGELOG.md'] };

function git(root, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** A temp repo with an initial commit (README) and, unless config is null, a commit adding version.json. */
function repo({ config = CONFIG } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'heatwise-ver-'));
  roots.push(root);
  git(root, 'init', '-q', '-b', 'main');
  writeFile(root, 'README.md', '# x\n');
  writeFile(root, 'custom_components/heatwise/manifest.json', MANIFEST);
  writeFile(root, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n- A fix.\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  if (config !== null) commit(root, 'version.json', JSON.stringify(config));
  return root;
}

function commit(root, path, content, message = `edit ${path}`) {
  writeFile(root, path, content);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', message);
}

const read = (root, path) => readFileSync(join(root, ...path.split('/')), 'utf8');

describe('version', () => {
  it('the commit that sets version.json is height 1, plus the offset', () => {
    const root = repo();
    const sha = git(root, 'rev-parse', '--short=7', 'HEAD');
    assert.deepEqual(computeVersion({ root, public: true }), { version: '1.0.0-beta.9', height: 9, sha });
  });

  it('each later commit adds one; non-public builds carry the commit', () => {
    const root = repo();
    commit(root, 'a.txt', '1');
    commit(root, 'a.txt', '2');
    const sha = git(root, 'rev-parse', '--short=7', 'HEAD');
    assert.equal(computeVersion({ root, public: true }).version, '1.0.0-beta.11');
    assert.equal(computeVersion({ root }).version, `1.0.0-beta.11+g${sha}`);
  });

  it('commits touching only heightIgnorePaths do not count', () => {
    const root = repo();
    commit(root, 'a.txt', '1');
    commit(root, 'CHANGELOG.md', '# Changelog\n\n## [1.0.0-beta.10] - 2026-12-08\n', 'Release 1.0.0-beta.10');
    assert.equal(computeVersion({ root, public: true }).version, '1.0.0-beta.10');
    commit(root, 'a.txt', '2');
    assert.equal(computeVersion({ root, public: true }).version, '1.0.0-beta.11');
  });

  it('changing version.json starts the height again', () => {
    const root = repo();
    commit(root, 'a.txt', '1');
    commit(root, 'version.json', JSON.stringify({ version: '1.0.0-rc.{height}' }));
    assert.equal(computeVersion({ root, public: true }).version, '1.0.0-rc.1');
  });

  it('counts a merged branch as one first-parent commit', () => {
    const root = repo();
    git(root, 'switch', '-q', '-c', 'feature');
    commit(root, 'a.txt', '1');
    commit(root, 'a.txt', '2');
    git(root, 'switch', '-q', 'main');
    git(root, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
    assert.equal(computeVersion({ root, public: true }).version, '1.0.0-beta.10');
  });

  it('refuses a shallow clone', () => {
    const root = repo();
    commit(root, 'a.txt', '1');
    const clone = mkdtempSync(join(tmpdir(), 'heatwise-ver-shallow-'));
    roots.push(clone);
    git(clone, 'clone', '-q', '--depth', '1', `file://${root.replaceAll('\\', '/')}`, '.');
    assert.throws(() => computeVersion({ root: clone }), /shallow/);
  });

  it('validates version.json', () => {
    assert.throws(() => readVersionConfig(repo({ config: null })), /version\.json not found/);
    assert.throws(() => computeVersion({ root: repo({ config: { version: '1.0.0' } }) }), /\{height\}/);
    assert.throws(
      () => computeVersion({ root: repo({ config: { version: '1.0.{height}', heightOffset: -1 } }) }),
      /heightOffset/,
    );
    assert.throws(() => computeVersion({ root: repo({ config: { version: 'v1.{height}' } }) }), /not a valid version/);
  });

  it('stampManifest only changes the version value', () => {
    const root = repo();
    stampManifest(root, '1.0.0-beta.9');
    assert.equal(read(root, 'custom_components/heatwise/manifest.json'), MANIFEST.replace('0.0.0-dev', '1.0.0-beta.9'));
  });

  describe('promoteChangelog', () => {
    const UNRELEASED = '# Changelog\n\nIntro.\n\n## [Unreleased]\n\n### Fixed\n\n- A fix.\n\n## [1.0.0] - 2026-01-01\n\n- x\n';

    it('turns [Unreleased] into the dated version entry', () => {
      assert.equal(
        promoteChangelog(UNRELEASED, '1.1.0', '2026-12-08'),
        UNRELEASED.replace('## [Unreleased]', '## [1.1.0] - 2026-12-08'),
      );
    });
    it('leaves an existing entry for the version alone', () => {
      const text = '# Changelog\n\n## [1.1.0] - 2026-12-01\n\n- y\n';
      assert.equal(promoteChangelog(text, '1.1.0', '2026-12-08'), text);
    });
    it('refuses a changelog with nothing to release', () => {
      assert.throws(() => promoteChangelog('## [1.0.0] - 2026-01-01\n', '1.1.0', '2026-12-08'), /neither/);
      assert.throws(() => promoteChangelog('## [Unreleased]\n\n## [1.0.0]\n', '1.1.0', '2026-12-08'), /is empty/);
    });
  });

  describe('CLI', () => {
    const script = join(REPO_ROOT, 'scripts', 'version.mjs');
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

    it('get prints the version', () => {
      const root = repo();
      const result = run('get', '--public', '--root', root);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), '1.0.0-beta.9');
    });

    it('changelog then stamp leaves a release that check-versions accepts, without changing the version', () => {
      const root = repo();
      commit(root, 'a.txt', '1');
      writeFile(root, 'frontend/package.json', JSON.stringify({ version: '0.0.0-dev' }));
      writeFile(root, 'frontend/src/app/core/version.ts', "export const UI_VERSION = '0.0.0-dev';\n");
      git(root, 'add', '.');
      git(root, 'commit', '-q', '-m', 'frontend');

      const promoted = run('changelog', '--date', '2026-12-08', '--root', root);
      assert.equal(promoted.status, 0, promoted.stderr);
      assert.equal(promoted.stdout.trim(), '1.0.0-beta.11');
      git(root, 'commit', '-q', '-am', 'Release 1.0.0-beta.11');

      assert.equal(run('stamp', '--public', '--root', root).stdout.trim(), '1.0.0-beta.11');
      const result = checkVersions(root, { tag: '1.0.0-beta.11' });
      assert.equal(result.ok, true, result.errors.join('\n'));
    });

    it('exits 1 on bad arguments', () => {
      assert.equal(run('bogus').status, 1);
      assert.equal(run('get', '--date', '08/12/2026').status, 1);
    });
  });
});
