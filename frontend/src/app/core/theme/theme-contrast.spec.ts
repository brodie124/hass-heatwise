import { readFileSync } from 'node:fs';

const tokensSource = readFileSync('src/styles/_tokens.less', 'utf8');

// NFR-501 / IR-19: 4.5:1 for text, 3:1 for icons and control boundaries, in both themes. The values are read
// from the real token file, so a palette change that breaks contrast fails here.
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
  for (const match of body.matchAll(/--hw-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g)) {
    tokens[match[1]] = match[2]!;
  }
  return tokens;
}

const STATE_COLOURS = [
  'heat',
  'cool',
  'comfort',
  'off',
  'manual',
  'alert',
  'stale',
];

describe.each([
  [
    'light',
    '.light-tokens' as const,
  ],
  [
    'dark',
    '.dark-tokens' as const,
  ],
])('NFR-501 / IR-19 %s theme contrast', (_name, mixin) => {
  const t = readTokens(mixin);

  it('defines the seven state colours and the neutrals', () => {
    for (const name of [
      ...STATE_COLOURS,
      'bg',
      'surface',
      'surface-2',
      'text',
      'text-muted',
      'border',
      'focus',
      'on-solid',
    ]) {
      expect(t[name], name).toBeDefined();
    }
  });

  it('keeps body and muted text at 4.5:1 on every background', () => {
    for (const background of [
      'bg',
      'surface',
      'surface-2',
    ]) {
      expect(contrast(t['text'], t[background])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['text-muted'], t[background])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps every state colour at 4.5:1 as text on bg and surface', () => {
    for (const colour of STATE_COLOURS) {
      expect(contrast(t[colour], t['bg']), `${colour} on bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t[colour], t['surface']), `${colour} on surface`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps text on solid state fills at 4.5:1', () => {
    for (const colour of STATE_COLOURS.filter(name => name !== 'stale')) {
      expect(contrast(t['on-solid'], t[colour]), `on-solid on ${colour}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps control borders and the focus ring at 3:1', () => {
    expect(contrast(t['border'], t['bg'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['border'], t['surface'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['focus'], t['bg'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['focus'], t['surface'])).toBeGreaterThanOrEqual(3);
  });
});

// --- p17 additions: the soft tints, dimmed (stale) values, schedule blocks and graphics --------------------------

type Rgb = [number, number, number];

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

// The `-soft` tints are defined once on :root as `color-mix(in srgb, var(--hw-x) N%, var(--hw-surface))`.
function readSoftPercentages(): Record<string, number> {
  const result: Record<string, number> = {};
  for (const match of tokensSource.matchAll(/--hw-([a-z]+)-soft:\s*color-mix\(in srgb, var\(--hw-\1\) (\d+)%, var\(--hw-surface\)\)/g))
    result[match[1]] = Number(match[2]);

  return result;
}

function readStaleOpacity(): number {
  const match = /--hw-stale-opacity:\s*([0-9.]+);/.exec(tokensSource);
  return match === null ? 1 : Number(match[1]);
}

describe.each([
  [
    'light',
    '.light-tokens' as const,
  ],
  [
    'dark',
    '.dark-tokens' as const,
  ],
])('NFR-501 / IR-19 %s theme: tints, dimmed values, blocks and graphics', (_name, mixin) => {
  const t = readTokens(mixin);
  const soft = readSoftPercentages();

  it('defines a soft tint for every state colour', () => {
    expect(Object.keys(soft).sort()).toEqual([
      ...STATE_COLOURS,
    ].sort());
  });

  it('keeps text and muted text at 4.5:1 on every soft tint (banners, chips, tiles, toggles)', () => {
    for (const colour of STATE_COLOURS) {
      const tint = mix(t[colour], soft[colour], t['surface']);
      expect(contrast(t['text'], tint), `text on ${colour}-soft`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['text-muted'], tint), `text-muted on ${colour}-soft`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps state icons, glyphs and chip borders at 3:1 on their own soft tint and on every neutral background', () => {
    for (const colour of STATE_COLOURS) {
      const tint = mix(t[colour], soft[colour], t['surface']);
      expect(contrast(t[colour], tint), `${colour} on ${colour}-soft`).toBeGreaterThanOrEqual(3);
      for (const background of [
        'bg',
        'surface',
        'surface-2',
      ])
        expect(contrast(t[colour], t[background]), `${colour} on ${background}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps control borders and the focus ring at 3:1 on the chip and well background too', () => {
    expect(contrast(t['border'], t['surface-2'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['focus'], t['surface-2'])).toBeGreaterThanOrEqual(3);
  });

  it('keeps dimmed (stale / not live) text at 4.5:1: the design has no fade, and any fade must stay above 4.5:1', () => {
    const opacity = readStaleOpacity();
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThanOrEqual(1);
    for (const background of [
      'bg',
      'surface',
    ]) {
      const dimmedBackground = mix(t[background], opacity * 100, t['bg']);
      for (const foreground of [
        'text',
        'text-muted',
      ]) {
        const dimmedText = mix(t[foreground], opacity * 100, t['bg']);
        expect(contrast(dimmedText, dimmedBackground), `dimmed ${foreground} on ${background}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
  });

  it('keeps the block label (on-solid) at 4.5:1 on every step of the cool-to-comfort scale and on Off', () => {
    for (let percent = 0; percent <= 100; percent += 5) {
      const block = mix(t['comfort'], percent, t['cool']);
      expect(contrast(t['on-solid'], block), `scale ${percent}%`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(t['on-solid'], t['off'])).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps solid graphics (the alert dot, the toggle thumb track, the dial arc) at 3:1 on the page', () => {
    expect(contrast(t['alert'], t['bg'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['manual'], t['bg'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['heat'], t['surface'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['off'], t['surface'])).toBeGreaterThanOrEqual(3);
  });

  it('uses a primary button of --hw-text on --hw-bg text at 4.5:1 and a destructive one with on-solid on alert', () => {
    expect(contrast(t['bg'], t['text'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['on-solid'], t['alert'])).toBeGreaterThanOrEqual(4.5);
  });
});
