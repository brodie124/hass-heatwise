import { readFileSync } from 'node:fs';

// Design decision "B Tint" + IR-19: every tile tint and every pending style keeps body text at 4.5:1 and the large
// temperature numeral (solid state colour, or its dulled pending colour) at 3:1, in both themes. The values are read from the
// real token file, so a palette or tint change that breaks contrast fails here.
const tokensSource = readFileSync('src/styles/_tokens.less', 'utf8');
const tileSource = readFileSync('src/app/shared/ui/tile/tile.component.less', 'utf8');

type Rgb = [number, number, number];

const TONES = [
  'heat',
  'cool',
  'comfort',
  'off',
  'manual',
  'alert',
  'stale',
];

function toRgb(hex: string): Rgb {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

// `color-mix(in srgb, a p%, b)`: straight per-channel interpolation, as the browser does it.
function mix(a: string, percent: number, b: string): string {
  const [
    ra,
    ga,
    ba,
  ] = toRgb(a);
  const [
    rb,
    gb,
    bb,
  ] = toRgb(b);
  const p = percent / 100;
  return toHex([
    ra * p + rb * (1 - p),
    ga * p + gb * (1 - p),
    ba * p + bb * (1 - p),
  ]);
}

function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [
    light,
    dark,
  ] = [
    luminance(a),
    luminance(b),
  ].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function readTokens(mixin: '.light-tokens' | '.dark-tokens'): Record<string, string> {
  const start = tokensSource.indexOf(`${mixin}() {`);
  const body = tokensSource.slice(start, tokensSource.indexOf('\n}', start));
  const tokens: Record<string, string> = {};
  for (const match of body.matchAll(/--hw-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g))
    tokens[match[1]] = match[2];

  return tokens;
}

// `--hw-tint-heat: color-mix(in srgb, var(--hw-heat) 13%, var(--hw-surface));` -> 13
function readTintPercentages(): Record<string, number> {
  const result: Record<string, number> = {};
  for (const match of tokensSource.matchAll(
    /--hw-tint-([a-z]+):\s*color-mix\(in srgb, var\(--hw-\1\) (\d+)%, var\(--hw-surface\)\)/g,
  ))
    result[match[1]] = Number(match[2]);

  return result;
}

// `--hw-pending-heat: color-mix(in srgb, var(--hw-heat) 60%, var(--hw-stale));` -> 60; `var(--hw-stale)` -> 100
function readPendingPercentages(): Record<string, number> {
  const result: Record<string, number> = {};
  for (const match of tokensSource.matchAll(
    /--hw-pending-([a-z]+):\s*color-mix\(in srgb, var\(--hw-\1\) (\d+)%, var\(--hw-stale\)\)/g,
  ))
    result[match[1]] = Number(match[2]);

  return result;
}

function readNumber(name: string): number {
  const match = new RegExp(`--hw-${name}:\\s*(\\d+)%;`).exec(tokensSource);
  expect(match, name).not.toBeNull();
  return Number(match![1]);
}

describe('B Tint: tile treatment (design decision, IR-23)', () => {
  it('has no coloured border accent on the tile any more', () => {
    expect(tileSource).not.toMatch(/border-inline-start/);
    expect(tileSource).not.toMatch(/border-(left|inline-start)-color/);
  });

  it('tints the whole card from a token per tone and keeps the solid colour for the numeral and glyph', () => {
    for (const tone of TONES) {
      expect(tokensSource).toContain(`--hw-tint-${tone}:`);
      expect(tileSource).toContain("--hw-tile-bg: ~'var(--hw-tint-@{value})'");
    }
    expect(tokensSource).toContain('--hw-tint-neutral: var(--hw-surface);');
    expect(tileSource).toContain("--hw-tone: ~'var(--hw-@{value})'");
  });
});

describe.each([
  [
    'light',
    '.light-tokens' as const,
  ],
  [
    'dark',
    '.dark-tokens' as const,
  ],
])('NFR-501 / IR-19 %s theme: tile tints', (_name, mixin) => {
  const t = readTokens(mixin);
  const tints = readTintPercentages();
  const tintOf = (tone: string): string => mix(t[tone], tints[tone], t['surface']);

  it('defines a tint of about 13 % for every state tone', () => {
    expect(Object.keys(tints).sort()).toEqual([
      ...TONES,
    ].sort());
    for (const tone of TONES) {
      expect(tints[tone], tone).toBeGreaterThanOrEqual(10);
      expect(tints[tone], tone).toBeLessThanOrEqual(16);
    }
  });

  it('keeps body and muted text at 4.5:1 on every tint, neutral included', () => {
    for (const tone of [
      ...TONES,
      'neutral',
    ]) {
      const background = tone === 'neutral' ? t['surface'] : tintOf(tone);
      expect(contrast(t['text'], background), `text on ${tone}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['text-muted'], background), `text-muted on ${tone}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps text at 4.5:1 on a hovered tint (6 % of the text colour mixed in)', () => {
    for (const tone of [
      ...TONES,
      'neutral',
    ]) {
      const background = tone === 'neutral' ? t['surface'] : tintOf(tone);
      const hovered = mix(t['text'], 6, background);
      expect(contrast(t['text'], hovered), `hover text on ${tone}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['text-muted'], hovered), `hover text-muted on ${tone}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the large numeral and the glyph (solid state colour) at 3:1 on its own tint', () => {
    for (const tone of TONES)
      expect(contrast(t[tone], tintOf(tone)), `${tone} numeral on its tint`).toBeGreaterThanOrEqual(3);
  });

  it('keeps the solid state colour at 4.5:1 on its own tint too, so smaller state text stays legible', () => {
    for (const tone of TONES)
      expect(contrast(t[tone], tintOf(tone)), `${tone} on its tint`).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the tile border (--hw-border-soft) a quiet edge: the card is not told apart by it alone', () => {
    expect(contrast(t['border-soft'], t['bg'])).toBeLessThan(3);
  });
});

describe.each([
  [
    'light',
    '.light-tokens' as const,
  ],
  [
    'dark',
    '.dark-tokens' as const,
  ],
])('IR-06 / IR-19 %s theme: pending (dulled, pulsing) styles', (_name, mixin) => {
  const t = readTokens(mixin);
  const dulling = readPendingPercentages();
  const low = readNumber('pending-mix-low');
  const high = readNumber('pending-mix-high');
  const reduced = 14; // `--hw-pending-mix` under reduced motion, _pending.less

  const colourOf = (tone: string): string =>
    tone === 'neutral' || tone === 'stale' ? t['stale'] : mix(t[tone], dulling[tone], t['stale']);

  it('defines a dulled colour for every tone and a pulse range of mixes', () => {
    expect(Object.keys(dulling).sort()).toEqual(TONES.filter(tone => tone !== 'stale').sort());
    expect(low).toBeLessThan(high);
  });

  it.each([
    [
      'low',
      low,
    ],
    [
      'static (reduced motion)',
      reduced,
    ],
    [
      'high',
      high,
    ],
  ])('keeps text at 4.5:1 and the dulled numeral at 3:1 on the pending tint at the %s end', (_label, percent) => {
    for (const tone of [
      ...TONES,
      'neutral',
    ]) {
      const colour = colourOf(tone);
      const background = mix(colour, percent, t['surface']);
      expect(contrast(t['text'], background), `text on pending ${tone}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['text-muted'], background), `text-muted on pending ${tone}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour, background), `numeral on pending ${tone}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the dashed reduced-motion outline (the dulled colour) at 3:1 on the page and the surface', () => {
    for (const tone of [
      ...TONES,
      'neutral',
    ]) {
      expect(contrast(colourOf(tone), t['surface']), `outline ${tone} on surface`).toBeGreaterThanOrEqual(3);
      expect(contrast(colourOf(tone), t['bg']), `outline ${tone} on bg`).toBeGreaterThanOrEqual(3);
    }
  });
});
