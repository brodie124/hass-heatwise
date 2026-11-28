import { existsSync, readFileSync } from 'node:fs';

// FR-501 / FR-502 / PWA-01..PWA-05 / TC-07: what the UI build ships as its identity. `static/` is owned by the
// integration package (p9) and only read here; `src/index.html` is part of the Angular build.

interface Manifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  icons: { src: string; purpose: string }[];
  [key: string]: unknown;
}

const manifest = JSON.parse(readFileSync('static/manifest.webmanifest', 'utf8')) as Manifest;
const indexHtml = readFileSync('src/index.html', 'utf8');

describe('FR-502 / PWA-01 / PWA-02 manifest identity', () => {
  it('has id, start_url and scope /heatwise/ and display standalone', () => {
    expect(manifest.id).toBe('/heatwise/');
    expect(manifest.start_url).toBe('/heatwise/');
    expect(manifest.scope).toBe('/heatwise/');
    expect(manifest.display).toBe('standalone');
  });

  it('is named Heatwise and never Home Assistant', () => {
    expect(manifest.name).toBe('Heatwise');
    expect(manifest.short_name).toBe('Heatwise');
    expect(`${manifest.name} ${manifest.short_name}`).not.toMatch(/home assistant/i);
  });

  it('points every icon at a file that exists under static/icons', () => {
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('/heatwise/icons/'), icon.src).toBe(true);
      expect(existsSync(`static/icons/${icon.src.slice('/heatwise/icons/'.length)}`), icon.src).toBe(true);
    }

    expect(manifest.icons.some(icon => icon.purpose === 'maskable')).toBe(true);
  });
});

describe('PWA-05: the manifest is unauthenticated and holds no secrets or user data', () => {
  it('has only relative /heatwise/ URLs, no origin, no token-like or user-specific member', () => {
    const text = JSON.stringify(manifest);
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toMatch(/token|secret|password|key|user|email/i);
  });
});

describe('PWA-03 / PWA-04 / FR-532 / TC-07 index.html', () => {
  it('serves under /heatwise/ with a base href and links the manifest without credentials', () => {
    expect(indexHtml).toContain('<base href="/heatwise/" />');
    expect(indexHtml).toMatch(/rel="manifest"\s+href="\/heatwise\/manifest\.webmanifest"/);
    expect(indexHtml).not.toMatch(/use-credentials/);
  });

  it('sets theme-color twice, light and dark, and the manifest carries the light value', () => {
    const metas = Array.from(
      indexHtml.matchAll(
        /<meta\s+name="theme-color"\s+media="\(prefers-color-scheme: (light|dark)\)"\s+content="(#[0-9A-Fa-f]{6})"/g,
      ),
    );
    expect(metas.map(match => match[1])).toEqual([
      'light',
      'dark',
    ]);
    expect(metas[0][2].toLowerCase()).toBe(manifest.theme_color.toLowerCase());
    // The light value is the same colour as the light page background token.
    expect(readFileSync('src/styles/_tokens.less', 'utf8').toLowerCase()).toContain(
      `--hw-bg: ${manifest.theme_color.toLowerCase()};`,
    );
  });

  it('carries no iOS home-screen tags (iOS is not supported, OQ-047)', () => {
    expect(indexHtml).not.toMatch(/apple-mobile-web-app|apple-touch-icon|apple-touch-startup/);
  });

  it('is one document for both hosts: a single root element, no inline script or handler (CSP)', () => {
    expect(indexHtml.match(/<hw-root>/g)).toHaveLength(1);
    expect(indexHtml).not.toMatch(/<script|\son[a-z]+=/i);
  });
});

describe('TC-07 / NFR-511 / ADR-020: one Angular project builds one browser bundle', () => {
  const angular = JSON.parse(readFileSync('angular.json', 'utf8')) as {
    projects: Record<string, { architect: { build: { builder: string; options: Record<string, unknown> } } }>;
  };

  it('has a single application project built by the Angular application builder, client-side only', () => {
    const names = Object.keys(angular.projects);
    expect(names).toEqual([
      'heatwise',
    ]);
    const build = angular.projects['heatwise'].architect.build;
    expect(build.builder).toBe('@angular/build:application');
    expect(build.options['ssr']).toBeUndefined();
    expect(build.options['prerender']).toBeUndefined();
    expect(build.options['serviceWorker']).toBeUndefined();
  });
});
