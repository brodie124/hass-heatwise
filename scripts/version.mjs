#!/usr/bin/env node
/**
 * Deterministic Heatwise versions from git, in the style of Nerdbank.GitVersioning
 * (docs/11-updates-and-versioning.md § Version numbering).
 *
 * version.json (repository root) holds the template, e.g.
 *   { "version": "1.0.0-beta.{height}", "heightOffset": 8, "heightIgnorePaths": ["CHANGELOG.md"] }
 * {height} = the number of first-parent commits since (and including) the commit that last changed
 * version.json, plus heightOffset. Commits that only touch heightIgnorePaths do not count, so the
 * "Release X.Y.Z" commit (which only promotes the changelog) keeps the version it releases.
 * Public builds (releases) get the plain version; every other build appends "+g<short sha>".
 *
 *   node scripts/version.mjs get [--public]        print the version of HEAD
 *   node scripts/version.mjs stamp [--public]      write it into custom_components/heatwise/manifest.json
 *   node scripts/version.mjs changelog [--date D]  turn "## [Unreleased]" into "## [<public version>] - D"
 *
 * Committed sources carry the placeholder 0.0.0-dev; scripts/build-ui.mjs copies the manifest's
 * version into the UI bundle, so the UI and the integration always report the same string.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PLACEHOLDER_VERSION } from './check-versions.mjs';

export { PLACEHOLDER_VERSION };
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION_FILE = 'version.json';
export const MANIFEST = 'custom_components/heatwise/manifest.json';
export const CHANGELOG = 'CHANGELOG.md';
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class VersionError extends Error {}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    throw new VersionError(`git ${args.join(' ')} failed: ${(error.stderr || error.message).toString().trim()}`);
  }
}

export function readVersionConfig(root = REPO_ROOT) {
  const path = join(root, VERSION_FILE);
  if (!existsSync(path)) throw new VersionError(`${VERSION_FILE} not found in ${root}`);
  const config = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof config.version !== 'string' || !config.version.includes('{height}'))
    throw new VersionError(`${VERSION_FILE} "version" must be a template containing {height}`);
  const offset = config.heightOffset ?? 0;
  if (!Number.isInteger(offset) || offset < 0)
    throw new VersionError(`${VERSION_FILE} "heightOffset" must be a non-negative integer`);
  const ignore = config.heightIgnorePaths ?? [];
  if (!Array.isArray(ignore) || ignore.some((p) => typeof p !== 'string'))
    throw new VersionError(`${VERSION_FILE} "heightIgnorePaths" must be a list of paths`);
  return { template: config.version, offset, ignore };
}

/** Git height of HEAD: commits since version.json last changed, ignoring heightIgnorePaths-only commits. */
export function gitHeight(root, ignore) {
  if (git(root, ['rev-parse', '--is-shallow-repository']) === 'true')
    throw new VersionError('the clone is shallow; the version needs full history (actions/checkout fetch-depth: 0)');
  const base = git(root, ['log', '-1', '--first-parent', '--format=%H', '--', VERSION_FILE]);
  if (base === '') return 0; // version.json not committed yet
  const pathspec = ['--', '.', ...ignore.map((path) => `:(exclude)${path}`)];
  const since = Number(git(root, ['rev-list', '--count', '--first-parent', `${base}..HEAD`, ...pathspec]));
  return since + 1; // the commit that set version.json is height 1
}

/**
 * @param {{root?: string, public?: boolean}} [options]
 * @returns {{version: string, height: number, sha: string}}
 */
export function computeVersion({ root = REPO_ROOT, public: isPublic = false } = {}) {
  const { template, offset, ignore } = readVersionConfig(root);
  const height = gitHeight(root, ignore) + offset;
  const version = template.replaceAll('{height}', String(height));
  if (!VERSION_RE.test(version)) throw new VersionError(`"${version}" (from ${VERSION_FILE}) is not a valid version`);
  const sha = git(root, ['rev-parse', '--short=7', 'HEAD']);
  return { version: isPublic ? version : `${version}+g${sha}`, height, sha };
}

/** Writes the version into manifest.json, keeping the file's formatting. */
export function stampManifest(root, version) {
  const path = join(root, ...MANIFEST.split('/'));
  const text = readFileSync(path, 'utf8');
  const re = /("version"\s*:\s*")[^"]*(")/;
  if (!re.test(text)) throw new VersionError(`${MANIFEST} has no "version" key`);
  writeFileSync(path, text.replace(re, `$1${version}$2`));
}

/**
 * Promotes "## [Unreleased]" to "## [<version>] - <date>". Returns the text unchanged when an entry
 * for <version> already exists. Throws when there is nothing to release.
 */
export function promoteChangelog(text, version, date) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^##\\s+\\[${escaped}\\]`, 'm').test(text)) return text;

  const heading = /^##\s+\[unreleased\][^\n]*$/im.exec(text);
  if (!heading) throw new VersionError(`${CHANGELOG} has neither an "## [Unreleased]" section nor an "## [${version}]" entry`);
  const bodyStart = heading.index + heading[0].length;
  const next = /^##\s+\[/m.exec(text.slice(bodyStart));
  const body = text.slice(bodyStart, next ? bodyStart + next.index : text.length);
  if (body.trim() === '') throw new VersionError(`the "## [Unreleased]" section of ${CHANGELOG} is empty`);

  return `${text.slice(0, heading.index)}## [${version}] - ${date}${text.slice(bodyStart)}`;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, root: REPO_ROOT, public: false, date: new Date().toISOString().slice(0, 10) };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--public') options.public = true;
    else if (rest[i] === '--root' && rest[i + 1]) options.root = resolve(rest[(i += 1)]);
    else if (rest[i] === '--date' && rest[i + 1]) options.date = rest[(i += 1)];
    else throw new VersionError(`Unknown or incomplete argument: ${rest[i]}`);
  }
  if (!['get', 'stamp', 'changelog'].includes(command))
    throw new VersionError('Usage: version.mjs get|stamp|changelog [--public] [--date YYYY-MM-DD] [--root <dir>]');
  if (!DATE_RE.test(options.date)) throw new VersionError(`"${options.date}" is not a YYYY-MM-DD date`);
  return options;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.command === 'changelog') {
      const { version } = computeVersion({ root: options.root, public: true });
      const path = join(options.root, CHANGELOG);
      writeFileSync(path, promoteChangelog(readFileSync(path, 'utf8'), version, options.date));
      console.log(version);
    } else {
      const { version } = computeVersion(options);
      if (options.command === 'stamp') stampManifest(options.root, version);
      console.log(version);
    }
  } catch (error) {
    console.error(`version: ${error.message}`);
    process.exit(1);
  }
}
