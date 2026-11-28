import { TestBed } from '@angular/core/testing';
import { THEME_COLORS, THEME_STORAGE_KEY, ThemeService } from './theme.service';
import { temperatureScaleColor } from './temperature-scale';

function addMetas(): HTMLMetaElement[] {
  document.head.querySelectorAll('meta[name="theme-color"]').forEach(meta => meta.remove());
  return [
    [
      '(prefers-color-scheme: light)',
      THEME_COLORS.light,
    ],
    [
      '(prefers-color-scheme: dark)',
      THEME_COLORS.dark,
    ],
  ].map(([
    media,
    content,
  ]) => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.setAttribute('media', media);
    meta.content = content!;
    document.head.appendChild(meta);
    return meta;
  });
}

describe('FR-532 theme preference', () => {
  let service: ThemeService;
  let metas: HTMLMetaElement[];

  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset['theme'];
    metas = addMetas();
    service = TestBed.inject(ThemeService);
  });

  it('follows the system by default: no data-theme attribute', () => {
    service.init();
    expect(service.preference()).toBe('system');
    expect(document.documentElement.dataset['theme']).toBeUndefined();
  });

  it('stores a per-device override and sets data-theme', () => {
    service.setPreference('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });

  it('PWA-03: updates both theme-color metas for an override and restores them for System', () => {
    service.setPreference('dark');
    expect(metas.map(meta => meta.content)).toEqual([
      THEME_COLORS.dark,
      THEME_COLORS.dark,
    ]);

    service.setPreference('light');
    expect(metas.map(meta => meta.content)).toEqual([
      THEME_COLORS.light,
      THEME_COLORS.light,
    ]);

    service.setPreference('system');
    expect(metas.map(meta => meta.content)).toEqual([
      THEME_COLORS.light,
      THEME_COLORS.dark,
    ]);
    expect(document.documentElement.dataset['theme']).toBeUndefined();
  });

  it('restores a stored preference on init and ignores an invalid value', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    service.init();
    expect(service.preference()).toBe('light');

    localStorage.setItem(THEME_STORAGE_KEY, 'purple');
    service.init();
    expect(service.preference()).toBe('system');
  });
});

describe('05 Visual direction temperature scale', () => {
  it('uses the off token for Off and a cool-to-comfort mix otherwise', () => {
    expect(temperatureScaleColor('off', 5, 25)).toBe('var(--hw-off)');
    expect(temperatureScaleColor(5, 5, 25)).toContain('var(--hw-comfort) 0%');
    expect(temperatureScaleColor(25, 5, 25)).toContain('var(--hw-comfort) 100%');
    expect(temperatureScaleColor(15, 5, 25)).toContain('var(--hw-comfort) 50%');
  });
});
