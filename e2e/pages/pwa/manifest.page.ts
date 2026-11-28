/** The manifest, the icons and the head of index.html as a browser sees them (docs/05 § PWA manifest). */
import { type Page } from '@playwright/test';

export interface ShellHead {
  manifestHref: string | null;
  manifestCrossorigin: string | null;
  themeColors: { media: string | null; content: string | null }[];
  appleTags: string[];
  base: string | null;
}

export class ManifestView {
  constructor(readonly page: Page) {}

  /** GET /heatwise/manifest.webmanifest (no cookies, like the browser's manifest fetch). */
  async fetch(): Promise<{ status: number; text: string; json: Record<string, unknown>; headers: Record<string, string> }> {
    const res = await this.page.request.get('/heatwise/manifest.webmanifest');
    const text = await res.text();
    return { status: res.status(), text, json: JSON.parse(text) as Record<string, unknown>, headers: res.headers() };
  }

  /** Loads an icon in the page (so the browser decodes it) and reports status, type and natural size. */
  async loadIcon(src: string): Promise<{ status: number; contentType: string; width: number; height: number }> {
    const res = await this.page.request.get(src);
    const contentType = (res.headers()['content-type'] ?? '').split(';')[0] ?? '';
    const bytes = (await res.body()).toString('base64');
    const size = await this.page.evaluate(
      ({ type, data }) =>
        new Promise<{ width: number; height: number }>((resolve) => {
          const img = new Image();
          img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
          img.onerror = () => resolve({ width: 0, height: 0 });
          img.src = `data:${type};base64,${data}`;
        }),
      { type: contentType, data: bytes },
    );
    return { status: res.status(), contentType, ...size };
  }

  /** Parses the head of the SERVED index.html (not the DOM of a running app). */
  async readShellHead(): Promise<ShellHead> {
    const html = await (await this.page.request.get('/heatwise/')).text();
    return this.page.evaluate((source) => {
      const doc = new DOMParser().parseFromString(source, 'text/html');
      const manifest = doc.querySelector('link[rel="manifest"]');
      return {
        manifestHref: manifest?.getAttribute('href') ?? null,
        manifestCrossorigin: manifest?.getAttribute('crossorigin') ?? null,
        themeColors: [...doc.querySelectorAll('meta[name="theme-color"]')].map((m) => ({
          media: m.getAttribute('media'),
          content: m.getAttribute('content'),
        })),
        appleTags: [...doc.querySelectorAll('link, meta')]
          .map((el) => `${el.getAttribute('rel') ?? ''} ${el.getAttribute('name') ?? ''}`.trim())
          .filter((v) => /apple/i.test(v)),
        base: doc.querySelector('base')?.getAttribute('href') ?? null,
      };
    }, html);
  }
}
