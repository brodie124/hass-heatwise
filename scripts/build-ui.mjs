#!/usr/bin/env node
/**
 * Assembles the built Angular UI into the integration (docs/04-ha-integration.md § Repository
 * layout and § Static UI serving and panel, docs/05-web-ui.md § Service worker, docs/11 § UI
 * cache updates). Node built-ins only.
 *
 *   node scripts/build-ui.mjs [--root <dir>] [--kill-switch] [--enforce-budget] [--quiet]
 *
 * Input   <root>/frontend/dist/heatwise/browser/    (npm run build)
 *         <root>/frontend/static/                    (sw.js, panel.js, manifest.webmanifest, icons/)
 *         <root>/custom_components/heatwise/manifest.json   (integration version)
 * Output  <root>/custom_components/heatwise/www/     (cleaned first; never committed)
 *           index.html            references rewritten to assets/...
 *           assets/**             every other Angular output file, subpaths preserved
 *           sw.js                 placeholders replaced (cache name + complete precache list)
 *           panel.js, manifest.webmanifest, icons/**
 *
 * --kill-switch  Emit the SW-12 self-unregistering worker instead of the normal sw.js. Use it
 *                for a patch release when a shipped worker is broken: the browser's next update
 *                check installs it, it deletes every heatwise-ui-* cache and unregisters itself,
 *                and the following page load runs without any worker (network only).
 * --enforce-budget  Exit non-zero when the folder exceeds the project budget (5 MiB, 500 files);
 *                the Marketplace hard limits (100 MiB, 50,000 files) always fail.
 */
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const BASE_URL = '/heatwise/';
export const CACHE_NAME_PLACEHOLDER = '__HEATWISE_CACHE_NAME__';
export const PRECACHE_PLACEHOLDER = '__HEATWISE_PRECACHE__';
/** UI_VERSION in frontend/src/app/core/version.ts; replaced by the manifest version in the bundle. */
export const UI_VERSION_PLACEHOLDER = '0.0.0-dev';
export const BUDGET = Object.freeze({
  maxBytes: 5 * 1024 * 1024,
  maxFiles: 500,
  hardMaxBytes: 100 * 1024 * 1024,
  hardMaxFiles: 50000,
});

export class BuildError extends Error {}

// ---------------------------------------------------------------------------------------
// Paths and small helpers
// ---------------------------------------------------------------------------------------

export function resolvePaths(root = REPO_ROOT) {
  const base = resolve(root);
  const integration = join(base, 'custom_components', 'heatwise');
  return {
    root: base,
    angularOut: join(base, 'frontend', 'dist', 'heatwise', 'browser'),
    staticDir: join(base, 'frontend', 'static'),
    integration,
    manifest: join(integration, 'manifest.json'),
    www: join(integration, 'www'),
  };
}

/** All files below `dir` as sorted POSIX-style relative paths. */
export function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(dir, full).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** URL path for a www-relative file, each segment percent-encoded. */
const urlFor = (relativePath) =>
  BASE_URL + relativePath.split('/').map((s) => encodeURIComponent(s)).join('/');

export function readIntegrationVersion(manifestPath) {
  if (!existsSync(manifestPath)) {
    throw new BuildError(`Integration manifest not found: ${manifestPath}`);
  }
  let version;
  try {
    version = JSON.parse(readFileSync(manifestPath, 'utf8')).version;
  } catch (error) {
    throw new BuildError(`Cannot parse ${manifestPath}: ${error.message}`);
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$/.test(version)) {
    throw new BuildError(`${manifestPath} has no valid "version" (found: ${JSON.stringify(version)})`);
  }
  return version;
}

/**
 * Replaces the UI_VERSION placeholder in the bundled JavaScript with the integration version, so
 * the UI and the integration always report the same string (the handshake compares them exactly).
 * Returns the number of replacements. A stamped version with no placeholder in the bundle is an error.
 */
export function stampUiVersion(wwwDir, files, version) {
  let count = 0;
  const literals = [`'${UI_VERSION_PLACEHOLDER}'`, `"${UI_VERSION_PLACEHOLDER}"`];
  for (const file of files.filter((f) => f.endsWith('.js'))) {
    const path = join(wwwDir, ...file.split('/'));
    const source = readFileSync(path, 'utf8');
    let out = source;
    for (const literal of literals) {
      const parts = out.split(literal);
      count += parts.length - 1;
      out = parts.join(JSON.stringify(version));
    }
    if (out !== source) writeFileSync(path, out);
  }
  if (count === 0 && version !== UI_VERSION_PLACEHOLDER) {
    throw new BuildError(
      `The UI bundle has no "${UI_VERSION_PLACEHOLDER}" UI_VERSION placeholder to replace with ${version}`,
    );
  }
  return count;
}

// ---------------------------------------------------------------------------------------
// index.html rewrite
// ---------------------------------------------------------------------------------------

const TAG_RE = /<(script|link)\b[^>]*>/gi;
const ATTR_RE = /(\s(?:src|href)\s*=\s*)(["'])(.*?)\2/gi;

function isRelativeReference(value) {
  return (
    value !== '' &&
    !value.startsWith('/') &&
    !value.startsWith('#') &&
    !/^[a-z][a-z0-9+.-]*:/i.test(value)
  );
}

/**
 * Rewrites relative script/link references that point at an Angular output file so that they
 * resolve under assets/ (relative to the <base href="/heatwise/"> the page declares).
 *
 * @param {string} html index.html as produced by Angular
 * @param {Set<string>} outputFiles POSIX paths (relative to the Angular output) other than index.html
 * @returns {{html: string, rewritten: string[], unresolved: string[]}}
 */
export function rewriteIndexHtml(html, outputFiles) {
  const rewritten = [];
  const unresolved = [];
  const result = html.replace(TAG_RE, (tag) =>
    tag.replace(ATTR_RE, (match, prefix, quote, value) => {
      if (!isRelativeReference(value)) return match;
      const [pathPart, suffix] = splitSuffix(value);
      const normalised = posix.normalize(pathPart.replace(/^\.\//, ''));
      if (outputFiles.has(normalised)) {
        rewritten.push(normalised);
        return `${prefix}${quote}assets/${normalised}${suffix}${quote}`;
      }
      unresolved.push(value);
      return match;
    }),
  );
  return { html: result, rewritten, unresolved };
}

function splitSuffix(value) {
  const index = value.search(/[?#]/);
  return index < 0 ? [value, ''] : [value.slice(0, index), value.slice(index)];
}

/** Relative url(...) targets in a CSS file that do not exist after assembly. */
export function findDanglingCssUrls(cssText, cssRelativePath, existingFiles) {
  const missing = [];
  const re = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;
  let match;
  while ((match = re.exec(cssText)) !== null) {
    const value = match[2].trim();
    if (!isRelativeReference(value) || value.startsWith('data:')) continue;
    const [pathPart] = splitSuffix(value);
    const target = posix.normalize(posix.join(posix.dirname(cssRelativePath), pathPart));
    if (!existingFiles.has(target)) missing.push(value);
  }
  return missing;
}

// ---------------------------------------------------------------------------------------
// Service worker generation
// ---------------------------------------------------------------------------------------

/** The complete precache list (SW-03), sorted: shell, manifest, icons, assets (not source maps). */
export function buildPrecacheList(wwwFiles) {
  const include = wwwFiles.filter(
    (file) =>
      file === 'index.html' ||
      file === 'manifest.webmanifest' ||
      file.startsWith('icons/') ||
      (file.startsWith('assets/') && !file.endsWith('.map')),
  );
  return include.map(urlFor).sort();
}

/** Short content hash of the assembled shell: path + content of every precached file (SW-02). */
export function computeBuildId(wwwDir, wwwFiles) {
  const hash = createHash('sha256');
  const precached = buildPrecacheList(wwwFiles)
    .map((url) => decodeURIComponent(url.slice(BASE_URL.length)))
    .sort();
  for (const file of precached) {
    hash.update(file);
    hash.update('\0');
    hash.update(sha256(readFileSync(join(wwwDir, file))));
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 8);
}

export function cacheNameFor(version, buildId) {
  return `heatwise-ui-${version}-${buildId}`;
}

/** Replaces the two placeholders in the static sw.js. */
export function renderServiceWorker(source, cacheName, precacheUrls) {
  for (const placeholder of [CACHE_NAME_PLACEHOLDER, PRECACHE_PLACEHOLDER]) {
    const count = source.split(`'${placeholder}'`).length - 1;
    if (count !== 1) {
      throw new BuildError(
        `frontend/static/sw.js must contain the '${placeholder}' placeholder exactly once (found ${count})`,
      );
    }
  }
  if (!/^heatwise-ui-[0-9A-Za-z.+-]+$/.test(cacheName)) {
    throw new BuildError(`Unsafe cache name: ${cacheName}`);
  }
  const list = precacheUrls.map((url) => JSON.stringify(url)).join(',\n  ');
  const out = source
    .replace(`'${CACHE_NAME_PLACEHOLDER}'`, JSON.stringify(cacheName))
    .replace(`'${PRECACHE_PLACEHOLDER}'`, `\n  ${list},\n`);
  if (out.includes('__HEATWISE_')) {
    throw new BuildError('sw.js still contains a __HEATWISE_ placeholder after replacement');
  }
  return out;
}

/** The SW-12 worker: deletes every heatwise-ui-* cache, unregisters itself, handles no requests. */
export function renderKillSwitch(version, buildId) {
  return `/*
 * Heatwise service worker KILL SWITCH (SW-12), integration ${version}, build ${buildId}.
 * Replaces a broken sw.js: on activation it deletes every heatwise-ui-* cache and unregisters
 * itself. It has no fetch handler, so every request goes straight to the network. Open pages are
 * not reloaded (no unsaved schedule edits are lost); the next load runs without a worker, and
 * the app registers a fresh worker once a fixed release ships.
 */
'use strict';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(names.filter((name) => name.startsWith('heatwise-ui-')).map((name) => caches.delete(name))),
      )
      .then(() => self.registration.unregister()),
  );
});
`;
}

// ---------------------------------------------------------------------------------------
// Size report
// ---------------------------------------------------------------------------------------

export function measureFolder(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '__pycache__') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && !entry.name.endsWith('.pyc')) {
        bytes += statSync(full).size;
        files += 1;
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { bytes, files };
}

const mib = (bytes) => (bytes / (1024 * 1024)).toFixed(2);

export function evaluateBudget(www, integration) {
  const problems = [];
  const warnings = [];
  if (integration.bytes > BUDGET.hardMaxBytes || integration.files > BUDGET.hardMaxFiles) {
    problems.push(
      `Marketplace hard limit exceeded (${mib(integration.bytes)} MiB, ${integration.files} files; limit 100 MiB / 50,000 files)`,
    );
  }
  if (integration.bytes > BUDGET.maxBytes) {
    warnings.push(`size ${mib(integration.bytes)} MiB is over the 5 MiB budget`);
  }
  if (integration.files > BUDGET.maxFiles) {
    warnings.push(`${integration.files} files is over the 500 file budget`);
  }
  return { problems, warnings, withinBudget: warnings.length === 0 && problems.length === 0 };
}

// ---------------------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------------------

export function buildUi({ root = REPO_ROOT, killSwitch = false, enforceBudget = false, log = () => {} } = {}) {
  const paths = resolvePaths(root);

  if (!existsSync(paths.angularOut) || !statSync(paths.angularOut).isDirectory()) {
    throw new BuildError(
      `Angular build output not found: ${paths.angularOut}\n` +
        'Run "npm ci && npm run build" in frontend/ first.',
    );
  }
  const indexSource = join(paths.angularOut, 'index.html');
  if (!existsSync(indexSource)) {
    throw new BuildError(`Angular build output has no index.html: ${indexSource}`);
  }
  const version = readIntegrationVersion(paths.manifest);
  for (const required of ['sw.js', 'panel.js', 'manifest.webmanifest', 'icons']) {
    if (!existsSync(join(paths.staticDir, required))) {
      throw new BuildError(`Missing static file: ${join(paths.staticDir, required)}`);
    }
  }

  // Clean, then assemble.
  rmSync(paths.www, { recursive: true, force: true });
  mkdirSync(join(paths.www, 'assets'), { recursive: true });

  const angularFiles = listFiles(paths.angularOut);
  const assetFiles = new Set(angularFiles.filter((file) => file !== 'index.html'));
  for (const file of assetFiles) {
    const target = join(paths.www, 'assets', ...file.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(paths.angularOut, ...file.split('/')), target);
  }

  stampUiVersion(join(paths.www, 'assets'), [...assetFiles], version);

  const rewrite = rewriteIndexHtml(readFileSync(indexSource, 'utf8'), assetFiles);
  writeFileSync(join(paths.www, 'index.html'), rewrite.html);

  // Static hand-written files.
  cpSync(join(paths.staticDir, 'panel.js'), join(paths.www, 'panel.js'));
  cpSync(join(paths.staticDir, 'manifest.webmanifest'), join(paths.www, 'manifest.webmanifest'));
  cpSync(join(paths.staticDir, 'icons'), join(paths.www, 'icons'), { recursive: true });

  // Warnings: unresolved index references and CSS urls that no longer resolve.
  const warnings = rewrite.unresolved.map((ref) => `index.html references "${ref}" which is not in the build output`);
  const wwwAssetSet = new Set(angularFiles.filter((f) => f !== 'index.html').map((f) => `assets/${f}`));
  for (const file of wwwAssetSet) {
    if (!file.endsWith('.css')) continue;
    const css = readFileSync(join(paths.www, ...file.split('/')), 'utf8');
    for (const ref of findDanglingCssUrls(css, file, wwwAssetSet)) {
      warnings.push(`${file} references "${ref}" which is not in assets/`);
    }
  }

  // Service worker: needs the shell files in place to hash them.
  const filesBeforeSw = listFiles(paths.www);
  const buildId = computeBuildId(paths.www, filesBeforeSw);
  const cacheName = cacheNameFor(version, buildId);
  const precache = buildPrecacheList(filesBeforeSw);
  const swSource = readFileSync(join(paths.staticDir, 'sw.js'), 'utf8');
  // Always validate the real worker's placeholders, even in kill-switch mode.
  const swOutput = renderServiceWorker(swSource, cacheName, precache);
  writeFileSync(join(paths.www, 'sw.js'), killSwitch ? renderKillSwitch(version, buildId) : swOutput);

  const wwwFiles = listFiles(paths.www);
  const wwwSize = measureFolder(paths.www);
  const integrationSize = measureFolder(paths.integration);
  const budget = evaluateBudget(wwwSize, integrationSize);

  const summary = {
    version,
    buildId,
    cacheName,
    killSwitch,
    wwwFiles: wwwFiles.length,
    wwwBytes: wwwSize.bytes,
    integrationFiles: integrationSize.files,
    integrationBytes: integrationSize.bytes,
    precacheCount: precache.length,
    warnings,
    budget,
  };

  log(`Heatwise UI assembled into ${relative(paths.root, paths.www) || paths.www}`);
  log(`  integration version : ${version}`);
  log(`  build id            : ${buildId}`);
  log(`  service worker      : ${killSwitch ? 'KILL SWITCH (SW-12)' : `cache ${cacheName}, ${precache.length} precached files`}`);
  log(`  www/                : ${wwwFiles.length} files, ${mib(wwwSize.bytes)} MiB`);
  log(`  custom_components/heatwise/ : ${integrationSize.files} files, ${mib(integrationSize.bytes)} MiB (budget < 5 MiB and < 500 files)`);
  for (const warning of warnings) log(`  WARNING: ${warning}`);
  for (const warning of budget.warnings) log(`  BUDGET: ${warning}`);
  for (const problem of budget.problems) log(`  ERROR: ${problem}`);

  if (budget.problems.length > 0) {
    throw new BuildError(budget.problems.join('\n'));
  }
  if (enforceBudget && !budget.withinBudget) {
    throw new BuildError(`Size budget exceeded: ${budget.warnings.join('; ')}`);
  }
  return summary;
}

// ---------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------

export function parseArgs(argv) {
  const options = { root: REPO_ROOT, killSwitch: false, enforceBudget: false, quiet: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      if (!argv[i + 1]) throw new BuildError('--root needs a directory');
      options.root = resolve(argv[(i += 1)]);
    } else if (arg === '--kill-switch') options.killSwitch = true;
    else if (arg === '--enforce-budget') options.enforceBudget = true;
    else if (arg === '--quiet') options.quiet = true;
    else throw new BuildError(`Unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    buildUi({
      root: options.root,
      killSwitch: options.killSwitch,
      enforceBudget: options.enforceBudget,
      log: options.quiet ? () => {} : (line) => console.log(line),
    });
  } catch (error) {
    if (error instanceof BuildError) {
      console.error(`build-ui: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
