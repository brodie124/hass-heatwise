#!/usr/bin/env node
/**
 * Writes a new Heatwise version into every version source and turns the changelog's
 * "## [Unreleased]" section into the release entry (docs/11-updates-and-versioning.md
 * § Integration release steps step 2). The result passes `check-versions.mjs --tag <version>`.
 *
 *   node scripts/bump-version.mjs <version> [--date YYYY-MM-DD] [--root <dir>]
 *
 * Files written:
 *   custom_components/heatwise/manifest.json   "version"
 *   frontend/package.json                      "version"
 *   frontend/package-lock.json                 "version" and packages[""].version
 *   frontend/src/app/core/version.ts           UI_VERSION
 *   README.md                                  the "**Status:** `X.Y.Z` is ..." line, if present
 *   CHANGELOG.md                               "## [Unreleased]" -> "## [<version>] - <date>"
 * The changelog must already describe the release: either an "## [Unreleased]" section with
 * content, or an existing "## [<version>]" entry (then it is left as it is).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SOURCES } from './check-versions.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCKFILE = 'frontend/package-lock.json';
const README = 'README.md';

function read(root, relativePath) {
  return readFileSync(join(root, ...relativePath.split('/')), 'utf8');
}

function write(root, relativePath, text) {
  writeFileSync(join(root, ...relativePath.split('/')), text);
}

/** Replaces the first `"version": "..."` value, keeping the file's own formatting. */
export function setJsonVersion(text, version) {
  const re = /("version"\s*:\s*")[^"]*(")/;
  if (!re.test(text)) throw new Error('no "version" key found');
  return text.replace(re, `$1${version}$2`);
}

/** Sets the lockfile's top-level version and the root package's version. */
export function setLockfileVersion(text, version) {
  const lock = JSON.parse(text);
  lock.version = version;
  if (lock.packages && lock.packages['']) lock.packages[''].version = version;
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export function setUiVersion(text, version) {
  const re = /(export\s+const\s+UI_VERSION\s*=\s*)(['"])[^'"]*\2/;
  if (!re.test(text)) throw new Error('no `export const UI_VERSION = ...` found');
  return text.replace(re, `$1$2${version}$2`);
}

export function setReadmeStatus(text, version) {
  return text.replace(/(\*\*Status:\*\*\s*`)[^`]+(`)/, `$1${version}$2`);
}

/**
 * Promotes "## [Unreleased]" to "## [<version>] - <date>". Returns the text unchanged when an
 * entry for <version> already exists. Throws when there is nothing to release.
 */
export function promoteChangelog(text, version, date) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^##\\s+\\[${escaped}\\]`, 'm').test(text)) return text;

  const heading = /^##\s+\[unreleased\][^\n]*$/im.exec(text);
  if (!heading) {
    throw new Error(`CHANGELOG.md has neither an "## [Unreleased]" section nor an "## [${version}]" entry`);
  }
  const bodyStart = heading.index + heading[0].length;
  const next = /^##\s+\[/m.exec(text.slice(bodyStart));
  const body = text.slice(bodyStart, next ? bodyStart + next.index : text.length);
  if (body.trim() === '') throw new Error('the "## [Unreleased]" section of CHANGELOG.md is empty');

  return `${text.slice(0, heading.index)}## [${version}] - ${date}${text.slice(bodyStart)}`;
}

/**
 * @param {string} version
 * @param {{root?: string, date?: string}} [options]
 * @returns {string[]} the files written
 */
export function bumpVersion(version, { root = REPO_ROOT, date = new Date().toISOString().slice(0, 10) } = {}) {
  if (!VERSION_RE.test(version)) throw new Error(`"${version}" is not a MAJOR.MINOR.PATCH[-suffix] version`);
  if (!DATE_RE.test(date)) throw new Error(`"${date}" is not a YYYY-MM-DD date`);
  const base = resolve(root);

  // Compute every change before writing anything, so a failure leaves the tree untouched.
  const changes = [
    [SOURCES.changelog, promoteChangelog(read(base, SOURCES.changelog), version, date)],
    [SOURCES.manifest, setJsonVersion(read(base, SOURCES.manifest), version)],
    [SOURCES.package, setJsonVersion(read(base, SOURCES.package), version)],
    [SOURCES.uiVersion, setUiVersion(read(base, SOURCES.uiVersion), version)],
  ];
  if (existsSync(join(base, ...LOCKFILE.split('/'))))
    changes.push([LOCKFILE, setLockfileVersion(read(base, LOCKFILE), version)]);
  if (existsSync(join(base, README)))
    changes.push([README, setReadmeStatus(read(base, README), version)]);

  for (const [path, text] of changes) write(base, path, text);
  return changes.map(([path]) => path);
}

function parseArgs(argv) {
  const options = { root: REPO_ROOT, date: undefined, version: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) options.root = resolve(argv[(i += 1)]);
    else if (argv[i] === '--date' && argv[i + 1]) options.date = argv[(i += 1)];
    else if (!argv[i].startsWith('--') && options.version === undefined) options.version = argv[i];
    else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  if (options.version === undefined) throw new Error('Usage: bump-version.mjs <version> [--date YYYY-MM-DD]');
  return options;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { version, ...options } = parseArgs(process.argv.slice(2));
    if (options.date === undefined) delete options.date;
    for (const path of bumpVersion(version, options)) console.log(`bump-version: wrote ${path}`);
  } catch (error) {
    console.error(`bump-version: ${error.message}`);
    process.exit(1);
  }
}
