import { DOCUMENT } from '@angular/common';
import { Injectable, inject, signal } from '@angular/core';
import { localStore, readItem, writeItem } from '../platform/safe-storage';

export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'heatwise.theme';
export const THEME_PREFERENCES: readonly ThemePreference[] = [
  'system',
  'light',
  'dark',
];

// Same values as the `--hw-bg` (canvas) token and the two theme-color metas in index.html (PWA-03).
export const THEME_COLORS = { light: '#F4F1EC', dark: '#14120F' } as const;

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

// FR-532 / 05 S-05a: System / Light / Dark, stored per device. The tokens switch through `data-theme` on
// <html>; the theme-color metas follow (PWA-03).
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly _document = inject(DOCUMENT);
  private readonly _preference = signal<ThemePreference>('system');

  public readonly preference = this._preference.asReadonly();

  public init(): void {
    const stored = readItem(localStore(), THEME_STORAGE_KEY);
    this.apply(isThemePreference(stored) ? stored : 'system');
  }

  public setPreference(preference: ThemePreference): void {
    writeItem(localStore(), THEME_STORAGE_KEY, preference);
    this.apply(preference);
  }

  private apply(preference: ThemePreference): void {
    this._preference.set(preference);
    const root = this._document.documentElement;
    if (preference === 'system') {
      delete root.dataset['theme'];
    } else {
      root.dataset['theme'] = preference;
    }
    this.updateThemeColorMetas(preference);
  }

  // With an override both metas get the chosen colour; with "system" the media-query pair of index.html is
  // restored (light meta = light colour, dark meta = dark colour).
  private updateThemeColorMetas(preference: ThemePreference): void {
    const metas = Array.from(this._document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
    for (const meta of metas) {
      const media = meta.getAttribute('media') ?? '';
      const systemColor = media.includes('dark') ? THEME_COLORS.dark : THEME_COLORS.light;
      meta.setAttribute('content', preference === 'system' ? systemColor : THEME_COLORS[preference]);
    }
  }
}
