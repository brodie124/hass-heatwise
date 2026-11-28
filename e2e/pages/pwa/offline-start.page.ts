/**
 * Measures how long the app takes to show its cached shell and last-known values with Home Assistant gone
 * (docs/05 SW-11, NFR-510). The timestamps are taken IN the browser (`performance.now()` is relative to the
 * start of the navigation), so test-runner latency is not part of the measurement.
 */
import { expect, type Page } from '@playwright/test';
import { AppShell } from '../app-shell';

export interface OfflineStartTimes {
  /** ms from navigation start until the "Home Assistant unreachable" banner was in the DOM. */
  bannerMs: number | null;
  /** ms from navigation start until at least one cached room tile was in the DOM. */
  tilesMs: number | null;
  /** performance.now() when the times were read (sanity: must be larger than both). */
  readAtMs: number;
}

export class OfflineStart {
  readonly shell: AppShell;

  constructor(readonly page: Page) {
    this.shell = new AppShell(page);
  }

  /** Must run before the navigation that is measured; it stays installed for later loads of the page. */
  async installProbe(): Promise<void> {
    await this.page.addInitScript(() => {
      const w = window as unknown as { __hwOffline: { bannerMs: number | null; tilesMs: number | null } };
      w.__hwOffline = { bannerMs: null, tilesMs: null };
      const check = (): void => {
        const text = document.body?.innerText ?? '';
        if (w.__hwOffline.bannerMs === null && text.includes('Home Assistant unreachable')) w.__hwOffline.bannerMs = performance.now();
        if (w.__hwOffline.tilesMs === null && document.querySelector('[aria-label="Rooms"] a')) w.__hwOffline.tilesMs = performance.now();
      };
      new MutationObserver(check).observe(document, { childList: true, subtree: true, characterData: true });
    });
  }

  async times(timeoutMs = 10_000): Promise<OfflineStartTimes> {
    await expect
      .poll(() => this.page.evaluate(() => (window as unknown as { __hwOffline: OfflineStartTimes }).__hwOffline.bannerMs), {
        timeout: timeoutMs,
      })
      .not.toBeNull();
    return this.page.evaluate(() => ({
      ...(window as unknown as { __hwOffline: Omit<OfflineStartTimes, 'readAtMs'> }).__hwOffline,
      readAtMs: performance.now(),
    }));
  }
}
