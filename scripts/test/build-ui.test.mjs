// build-ui tests: layout, index.html rewrite, placeholders, precache, kill switch, budget.
// Traceability: SW-02, SW-03, SW-12 (docs/05 § Service worker), 04 § Repository layout,
// 11 § Integration release steps (size budget, built UI never committed).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';

import {
  BuildError,
  buildPrecacheList,
  buildUi,
  computeBuildId,
  findDanglingCssUrls,
  listFiles,
  rewriteIndexHtml,
  stampUiVersion,
} from '../build-ui.mjs';
import { REPO_ROOT, createFixture, loadWorker, writeFile } from './helpers.mjs';

const fixtures = [];
function fixture(options) {
  const f = createFixture(options);
  fixtures.push(f);
  return f;
}
afterEach(() => {
  while (fixtures.length) fixtures.pop().cleanup();
});

const read = (f, rel) => readFileSync(join(f.www, ...rel.split('/')), 'utf8');

describe('build-ui layout (04 § Repository layout)', () => {
  it('writes index.html at the root and every other Angular file under assets/', () => {
    const f = fixture();
    buildUi({ root: f.root });
    assert.ok(existsSync(join(f.www, 'index.html')));
    for (const file of [
      'main-JKL012.js',
      'polyfills-GHI789.js',
      'chunk-DEF456.js',
      'styles-ABC123.css',
      'media/font-XYZ.woff2',
      '3rdpartylicenses.txt',
    ]) {
      assert.ok(existsSync(join(f.www, 'assets', ...file.split('/'))), `assets/${file}`);
      assert.equal(existsSync(join(f.www, ...file.split('/'))), false, `${file} must not stay at the root`);
    }
  });

  it('copies sw.js, panel.js, manifest.webmanifest and icons/ from frontend/static', () => {
    const f = fixture();
    buildUi({ root: f.root });
    for (const file of ['sw.js', 'panel.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png']) {
      assert.ok(existsSync(join(f.www, ...file.split('/'))), file);
    }
    assert.equal(read(f, 'panel.js'), readFileSync(join(REPO_ROOT, 'frontend/static/panel.js'), 'utf8'));
    assert.equal(
      read(f, 'manifest.webmanifest'),
      readFileSync(join(REPO_ROOT, 'frontend/static/manifest.webmanifest'), 'utf8'),
    );
  });

  it('cleans stale files from a previous www/ first', () => {
    const f = fixture();
    writeFile(f.root, 'custom_components/heatwise/www/assets/old-DEAD.js', 'old');
    writeFile(f.root, 'custom_components/heatwise/www/leftover.txt', 'old');
    buildUi({ root: f.root });
    assert.equal(existsSync(join(f.www, 'assets', 'old-DEAD.js')), false);
    assert.equal(existsSync(join(f.www, 'leftover.txt')), false);
  });

  it('does not touch other files in the integration folder', () => {
    const f = fixture();
    writeFile(f.root, 'custom_components/heatwise/__init__.py', '# keep');
    buildUi({ root: f.root });
    assert.equal(readFileSync(join(f.root, 'custom_components/heatwise/__init__.py'), 'utf8'), '# keep');
  });

  it('is deterministic: two builds of the same input give identical output', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const first = listFiles(f.www).map((file) => [file, read(f, file)]);
    buildUi({ root: f.root });
    const second = listFiles(f.www).map((file) => [file, read(f, file)]);
    assert.deepEqual(second, first);
  });
});

describe('UI version stamping', () => {
  it('copies the manifest version into the bundle in place of the 0.0.0-dev placeholder', () => {
    const f = fixture({ version: '1.0.0-beta.12+gabc1234' });
    buildUi({ root: f.root });
    const main = readFileSync(join(f.www, 'assets', 'main-JKL012.js'), 'utf8');
    assert.match(main, /UI_VERSION="1\.0\.0-beta\.12\+gabc1234"/);
    assert.doesNotMatch(main, /0\.0\.0-dev/);
  });

  it('replaces single- and double-quoted literals and reports the count', () => {
    const f = fixture();
    const dir = join(f.root, 'stamp');
    writeFile(dir, 'a.js', "x='0.0.0-dev';y=\"0.0.0-dev\"");
    writeFile(dir, 'b.css', "'0.0.0-dev'");
    assert.equal(stampUiVersion(dir, ['a.js', 'b.css'], '2.0.0'), 2);
    assert.equal(readFileSync(join(dir, 'a.js'), 'utf8'), 'x="2.0.0";y="2.0.0"');
    assert.equal(readFileSync(join(dir, 'b.css'), 'utf8'), "'0.0.0-dev'");
  });

  it('fails when a stamped version has no placeholder to replace', () => {
    const f = fixture();
    const dir = join(f.root, 'stamp');
    writeFile(dir, 'a.js', 'console.log(1)');
    assert.throws(() => stampUiVersion(dir, ['a.js'], '2.0.0'), BuildError);
    assert.equal(stampUiVersion(dir, ['a.js'], '0.0.0-dev'), 0);
  });
});

describe('index.html rewrite', () => {
  it('rewrites script, stylesheet, modulepreload and preload references to assets/', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const html = read(f, 'index.html');
    assert.match(html, /<link rel="stylesheet" href="assets\/styles-ABC123\.css">/);
    assert.match(html, /<link rel="modulepreload" href="assets\/chunk-DEF456\.js">/);
    assert.match(html, /<link rel="preload" as="font" href="assets\/media\/font-XYZ\.woff2" crossorigin>/);
    assert.match(html, /<script src="assets\/polyfills-GHI789\.js" type="module">/);
    assert.match(html, /<script src="assets\/main-JKL012\.js" type="module">/);
    assert.equal(/(?:src|href)="(?:\.\/)?(?:main|polyfills|chunk|styles|media)/.test(html), false);
  });

  it('leaves base href, absolute links and meta tags untouched', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const html = read(f, 'index.html');
    assert.match(html, /<base href="\/heatwise\/">/);
    assert.match(html, /href="\/heatwise\/manifest\.webmanifest"/);
    assert.match(html, /href="\/heatwise\/icons\/icon\.svg"/);
    assert.equal((html.match(/name="theme-color"/g) || []).length, 2);
  });

  it('every rewritten reference resolves to a file when read relative to the base href', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const html = read(f, 'index.html');
    const refs = [...html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    for (const ref of refs.filter((r) => !r.startsWith('/'))) {
      assert.ok(existsSync(join(f.www, ...ref.split('/'))), ref);
    }
  });

  it('keeps CSS-relative media/ URLs resolving under assets/', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const css = read(f, 'assets/styles-ABC123.css');
    const url = /url\(([^)]+)\)/.exec(css)[1];
    assert.ok(existsSync(join(f.www, 'assets', 'media', 'font-XYZ.woff2')));
    assert.equal(posix.join('assets', url), 'assets/media/font-XYZ.woff2');
    assert.deepEqual(findDanglingCssUrls(css, 'assets/styles-ABC123.css', new Set(listFiles(f.www))), []);
  });

  it('rewriteIndexHtml reports references it cannot resolve and ignores external ones', () => {
    const html =
      '<link rel="stylesheet" href="https://cdn.example.com/x.css"><script src="missing.js"></script><script src="./main.js?v=1"></script>';
    const result = rewriteIndexHtml(html, new Set(['main.js']));
    assert.deepEqual(result.unresolved, ['missing.js']);
    assert.deepEqual(result.rewritten, ['main.js']);
    assert.match(result.html, /src="assets\/main\.js\?v=1"/);
    assert.match(result.html, /href="https:\/\/cdn\.example\.com\/x\.css"/);
  });

  it('warns about dangling CSS urls without failing the build', () => {
    const f = fixture({ extraAngular: { 'extra-ZZZ.css': 'a{background:url(media/missing.png)}' } });
    const summary = buildUi({ root: f.root });
    assert.ok(summary.warnings.some((w) => w.includes('media/missing.png')));
  });
});

describe('service worker generation (SW-02, SW-03)', () => {
  it('replaces both placeholders with heatwise-ui-<version>-<build_id> and the full list', () => {
    const f = fixture({ version: '1.4.0' });
    const summary = buildUi({ root: f.root });
    const sw = read(f, 'sw.js');
    assert.equal(sw.includes('__HEATWISE_'), false);
    assert.match(summary.cacheName, /^heatwise-ui-1\.4\.0-[0-9a-f]{8}$/);
    const worker = loadWorker(sw);
    assert.equal(worker.exports.CACHE_NAME, summary.cacheName);
    assert.equal(summary.buildId, summary.cacheName.split('-').pop());
  });

  it('precaches the shell, manifest, icons and every asset, and nothing else', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const worker = loadWorker(read(f, 'sw.js'));
    const expected = listFiles(f.www)
      .filter((file) => file !== 'sw.js' && file !== 'panel.js')
      .map((file) => `/heatwise/${file}`)
      .sort();
    assert.deepEqual([...worker.exports.PRECACHE_URLS].sort(), expected);
    assert.ok(worker.exports.PRECACHE_URLS.includes('/heatwise/index.html'));
    assert.ok(worker.exports.PRECACHE_URLS.includes('/heatwise/assets/media/font-XYZ.woff2'));
    assert.ok(worker.exports.PRECACHE_URLS.includes('/heatwise/icons/icon-512.png'));
    assert.ok(worker.exports.PRECACHE_URLS.includes('/heatwise/manifest.webmanifest'));
    assert.equal(worker.exports.PRECACHE_URLS.includes('/heatwise/sw.js'), false);
  });

  it('excludes source maps from the precache list', () => {
    const list = buildPrecacheList(['index.html', 'assets/main.js', 'assets/main.js.map', 'panel.js', 'sw.js']);
    assert.deepEqual(list, ['/heatwise/assets/main.js', '/heatwise/index.html']);
  });

  it('build id is stable for identical content and changes when any shell file changes', () => {
    const a = fixture({ version: '1.0.0' });
    const b = fixture({ version: '1.0.0' });
    const idA = buildUi({ root: a.root }).buildId;
    assert.equal(buildUi({ root: b.root }).buildId, idA);
    writeFile(b.root, 'frontend/dist/heatwise/browser/main-JKL012.js', 'const UI_VERSION="0.0.0-dev";console.log("changed");');
    assert.notEqual(buildUi({ root: b.root }).buildId, idA);
  });

  it('same integration version with a rebuilt UI gets a new cache name (SW-02)', () => {
    const f = fixture({ version: '1.0.0' });
    const first = buildUi({ root: f.root }).cacheName;
    writeFile(f.root, 'frontend/dist/heatwise/browser/styles-ABC123.css', 'body{color:red}');
    const second = buildUi({ root: f.root }).cacheName;
    assert.notEqual(second, first);
    assert.equal(second.startsWith('heatwise-ui-1.0.0-'), true);
  });

  it('a different integration version changes the cache name even for identical content', () => {
    const a = fixture({ version: '1.0.0' });
    const b = fixture({ version: '1.0.1' });
    const nameA = buildUi({ root: a.root }).cacheName;
    const nameB = buildUi({ root: b.root }).cacheName;
    assert.notEqual(nameA, nameB);
    assert.equal(nameA.startsWith('heatwise-ui-1.0.0-'), true);
    assert.equal(nameB.startsWith('heatwise-ui-1.0.1-'), true);
  });

  it('computeBuildId ignores sw.js and panel.js so it is not circular', () => {
    const f = fixture();
    buildUi({ root: f.root });
    const files = listFiles(f.www);
    const before = computeBuildId(f.www, files);
    writeFileSync(join(f.www, 'sw.js'), 'changed');
    writeFileSync(join(f.www, 'panel.js'), 'changed');
    assert.equal(computeBuildId(f.www, files), before);
  });

  it('fails when the static sw.js lacks a placeholder', () => {
    const f = fixture();
    writeFile(f.root, 'frontend/static/sw.js', "const CACHE_NAME = 'x';\n");
    assert.throws(() => buildUi({ root: f.root }), /placeholder/);
  });
});

describe('kill switch (SW-12)', () => {
  it('emits a worker that deletes heatwise-ui-* caches, unregisters and handles no fetches', async () => {
    const f = fixture({ version: '1.2.3' });
    const summary = buildUi({ root: f.root, killSwitch: true });
    assert.equal(summary.killSwitch, true);
    const sw = read(f, 'sw.js');
    assert.match(sw, /KILL SWITCH/);
    assert.match(sw, /1\.2\.3/);
    assert.equal(/addEventListener\('fetch'/.test(sw), false);
    assert.equal(/clients\s*\.\s*claim/.test(sw.replace(/\/\*[\s\S]*?\*\//g, '')), false);

    const worker = loadWorker(sw);
    await worker.dispatch('install');
    assert.equal(worker.calls.skipWaiting, 1);
    for (const name of ['heatwise-ui-1.2.2-old', 'heatwise-ui-1.2.3-new', 'ha-frontend']) await worker.openCache(name);
    await worker.dispatch('activate');
    assert.deepEqual([...worker.cacheMap.keys()], ['ha-frontend']);
    assert.equal(worker.calls.unregister, 1);
    assert.equal(worker.listeners.fetch, undefined);
  });

  it('still assembles the rest of www/ and still validates the normal worker', () => {
    const f = fixture();
    buildUi({ root: f.root, killSwitch: true });
    assert.ok(existsSync(join(f.www, 'index.html')));
    assert.ok(existsSync(join(f.www, 'assets', 'main-JKL012.js')));
    const g = fixture();
    writeFile(g.root, 'frontend/static/sw.js', '// no placeholders\n');
    assert.throws(() => buildUi({ root: g.root, killSwitch: true }), BuildError);
  });

  it('kill-switch bytes differ between releases', () => {
    const a = fixture({ version: '1.0.0' });
    const b = fixture({ version: '1.0.1' });
    buildUi({ root: a.root, killSwitch: true });
    buildUi({ root: b.root, killSwitch: true });
    assert.notEqual(read(a, 'sw.js'), read(b, 'sw.js'));
  });
});

describe('failure modes', () => {
  it('fails clearly when the Angular output is missing', () => {
    const f = fixture({ angular: false });
    assert.throws(() => buildUi({ root: f.root }), /Angular build output not found.*npm run build/s);
  });

  it('fails when the Angular output has no index.html', () => {
    const f = fixture({ angular: false });
    mkdirSync(join(f.root, 'frontend/dist/heatwise/browser'), { recursive: true });
    assert.throws(() => buildUi({ root: f.root }), /no index\.html/);
  });

  it('fails when manifest.json has no valid version', () => {
    const f = fixture();
    writeFile(f.root, 'custom_components/heatwise/manifest.json', '{"domain":"heatwise"}');
    assert.throws(() => buildUi({ root: f.root }), /no valid "version"/);
  });

  it('fails when a static file is missing', () => {
    const f = fixture();
    rmSync(join(f.root, 'frontend/static/icons'), { recursive: true });
    assert.throws(() => buildUi({ root: f.root }), /Missing static file.*icons/s);
  });
});


