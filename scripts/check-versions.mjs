#!/usr/bin/env node
/**
 * Checks that every Heatwise version source agrees (docs/11-updates-and-versioning.md
 * § Integration release steps step 2, § CI validation, § UI cache updates rule 1).
 *
 *   node scripts/check-versions.mjs [--root <dir>] [--tag 1.2.3]
 *
 * Sources (all must be the same MAJOR.MINOR.PATCH string):
 *   custom_components/heatwise/manifest.json   "version"
 *   frontend/package.json                      "version"
 *   frontend/src/app/core/version.ts           export const UI_VERSION = '...';
 *   CHANGELOG.md                               newest "## [X.Y.Z]" heading
 * With --tag the release tag must equal that version exactly: 11 § Repositories defines the
 * integration tag as `X.Y.Z` (the `vX.Y.Z` form belongs to the Android repository).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export const SOURCES = Object.freeze({
  manifest: 'custom_components/heatwise/manifest.json',
  package: 'frontend/package.json',
  uiVersion: 'frontend/src/app/core/version.ts',
  changelog: 'CHANGELOG.md',
});

function readText(root, relativePath, errors) {
  const full = join(root, ...relativePath.split('/'));
  if (!existsSync(full)) {
    errors.push(`${relativePath}: file not found`);
    return null;
  }
  return readFileSync(full, 'utf8');
}

function jsonVersion(text, relativePath, errors) {
  if (text === null) return null;
  try {
    const version = JSON.parse(text).version;
    if (typeof version !== 'string') {
      errors.push(`${relativePath}: no "version" string`);
      return null;
    }
    return version;
  } catch (error) {
    errors.push(`${relativePath}: invalid JSON (${error.message})`);
    return null;
  }
}

export function parseUiVersion(text) {
  const match = /export\s+const\s+UI_VERSION\s*=\s*(['"])([^'"]+)\1\s*;?/.exec(text);
  return match ? match[2] : null;
}

/** Newest changelog entry: the first "## [X.Y.Z]" heading (a bare "[Unreleased]" is skipped). */
export function parseChangelogVersion(text) {
  const re = /^##\s+\[([^\]]+)\]/gm;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match[1].trim().toLowerCase() !== 'unreleased') return match[1].trim();
  }
  return null;
}

/**
 * @param {string} root repository root
 * @param {{tag?: string}} [options]
 * @returns {{ok: boolean, errors: string[], versions: Record<string, string|null>}}
 */
export function checkVersions(root = REPO_ROOT, { tag } = {}) {
  const errors = [];
  const base = resolve(root);
  const versions = {};

  const manifestText = readText(base, SOURCES.manifest, errors);
  versions[SOURCES.manifest] = jsonVersion(manifestText, SOURCES.manifest, errors);

  const packageText = readText(base, SOURCES.package, errors);
  versions[SOURCES.package] = jsonVersion(packageText, SOURCES.package, errors);

  const uiText = readText(base, SOURCES.uiVersion, errors);
  if (uiText !== null) {
    versions[SOURCES.uiVersion] = parseUiVersion(uiText);
    if (versions[SOURCES.uiVersion] === null) {
      errors.push(`${SOURCES.uiVersion}: no \`export const UI_VERSION = '...';\` found`);
    }
  } else {
    versions[SOURCES.uiVersion] = null;
  }

  const changelogText = readText(base, SOURCES.changelog, errors);
  if (changelogText !== null) {
    versions[SOURCES.changelog] = parseChangelogVersion(changelogText);
    if (versions[SOURCES.changelog] === null) {
      errors.push(`${SOURCES.changelog}: no "## [X.Y.Z]" entry found`);
    }
  } else {
    versions[SOURCES.changelog] = null;
  }

  for (const [source, version] of Object.entries(versions)) {
    if (version !== null && !VERSION_RE.test(version)) {
      errors.push(`${source}: "${version}" is not a MAJOR.MINOR.PATCH version`);
    }
  }

  const reference = versions[SOURCES.manifest];
  if (reference !== null) {
    for (const [source, version] of Object.entries(versions)) {
      if (version !== null && version !== reference) {
        errors.push(`${source}: version "${version}" does not match ${SOURCES.manifest} "${reference}"`);
      }
    }
  }

  if (tag !== undefined) {
    if (reference === null) {
      errors.push(`tag "${tag}" cannot be checked: ${SOURCES.manifest} has no usable version`);
    } else if (tag !== reference) {
      const hint = tag === `v${reference}` ? ' (integration tags have no "v" prefix, see 11 § Repositories)' : '';
      errors.push(`tag "${tag}" does not equal ${SOURCES.manifest} version "${reference}"${hint}`);
    }
  }

  return { ok: errors.length === 0, errors, versions };
}

function parseArgs(argv) {
  const options = { root: REPO_ROOT, tag: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) options.root = resolve(argv[(i += 1)]);
    else if (argv[i] === '--tag' && argv[i + 1]) options.tag = argv[(i += 1)];
    else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`check-versions: ${error.message}`);
    process.exit(2);
  }
  const result = checkVersions(options.root, { tag: options.tag });
  for (const [source, version] of Object.entries(result.versions)) {
    console.log(`  ${source.padEnd(46)} ${version ?? '(missing)'}`);
  }
  if (options.tag !== undefined) console.log(`  ${'tag'.padEnd(46)} ${options.tag}`);
  if (result.ok) {
    console.log('check-versions: OK, all version sources agree');
    return;
  }
  for (const error of result.errors) console.error(`check-versions: ${error}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
