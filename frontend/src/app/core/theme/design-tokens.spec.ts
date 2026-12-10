import { readFileSync } from 'node:fs';

// The redesign tokens (docs/design/redesign/tokens.json v1.1) must be in `_tokens.less` exactly, in both themes, and the
// text pairs the README names must hold 4.5:1. Values not in tokens.json (light chipNeutral, light accent.pending) are
// ours and are checked for contrast only.
interface TokenValue {
  value: string;
}
interface TokensFile {
  color: Record<string, Record<string, TokenValue | string>>;
  themes: { light: Record<string, Record<string, string>> };
}

const tokensJson = JSON.parse(readFileSync('../docs/design/redesign/tokens.json', 'utf8')) as TokensFile;
const source = readFileSync('src/styles/_tokens.less', 'utf8');

// tokens.json path (group.name) -> CSS custom property.
const MAP: Record<string, string> = {
  'background.canvas': 'bg',
  'background.surface': 'surface',
  'background.sheet': 'sheet',
  'background.raised': 'raised',
  'background.selected': 'selected',
  'background.inverse': 'inverse',
  'background.heating': 'heating',
  'background.manual': 'manual-bg',
  'background.scrim': 'scrim',
  'background.scrimLight': 'scrim-light',
  'background.chipNeutral': 'chip-neutral',
  'separator.onSurface': 'sep-surface',
  'separator.onRaised': 'sep-raised',
  'separator.heating': 'sep-heating',
  'text.primary': 'text-primary',
  'text.secondary': 'text-secondary',
  'text.tertiary': 'text-tertiary',
  'text.caption': 'text-caption',
  'text.disabled': 'text-disabled',
  'text.onInverse': 'on-inverse',
  'accent.action': 'action',
  'accent.heatingText': 'heating-text',
  'accent.manual': 'manual',
  'accent.destructive': 'destructive',
  'accent.humidity': 'humidity',
  'accent.pending': 'pending-dot',
  'control.switchOff': 'switch-off',
  'control.switchOn': 'switch-on',
  'control.switchKnob': 'switch-knob',
};

function block(mixin: '.dark-tokens' | '.light-tokens'): Record<string, string> {
  const start = source.indexOf(`${mixin}() {`);
  const body = source.slice(start, source.indexOf('\n}', start));
  const out: Record<string, string> = {};
  for (const match of body.matchAll(/--hw-([a-z0-9-]+):\s*([^;]+);/g))
    out[match[1]] = match[2].trim().toLowerCase();

  return out;
}

// rgba(0,0,0,0.5) -> rgb(0 0 0 / 50%)
function normalise(value: string): string {
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
  if (rgba)
    return `rgb(${rgba[1]} ${rgba[2]} ${rgba[3]} / ${Math.round(Number(rgba[4]) * 100)}%)`;

  return value.toLowerCase();
}

function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [
    hi,
    lo,
  ] = [
    luminance(a),
    luminance(b),
  ].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function jsonValue(theme: 'dark' | 'light', path: string): string | undefined {
  const [
    group,
    name,
  ] = path.split('.') as [string, string];
  if (theme === 'light') {
    const own = tokensJson.themes.light[group]?.[name];
    if (own !== undefined)
      return own;
  }
  const entry = tokensJson.color[group]?.[name];
  return typeof entry === 'object' ? entry.value : undefined;
}

describe.each([
  [
    'dark',
    '.dark-tokens' as const,
  ],
  [
    'light',
    '.light-tokens' as const,
  ],
])('design tokens v1.1, %s theme', (theme, mixin) => {
  const t = block(mixin);
  const mode = theme as 'dark' | 'light';

  it('carries every colour of tokens.json (light: its own value, else the dark one; ours where it has none)', () => {
    for (const [
      path,
      cssName,
    ] of Object.entries(MAP)) {
      const expected = jsonValue(mode, path);
      expect(t[cssName], `--hw-${cssName}`).toBeDefined();
      // Light has no chipNeutral / pending of its own: our own value, checked below. Everything else must match.
      const ours = mode === 'light' && (path === 'background.chipNeutral' || path === 'accent.pending');
      if (!ours)
        expect(t[cssName], `--hw-${cssName}`).toBe(normalise(expected!));
    }
  });

  it('keeps README text pairs at 4.5:1 (caption only on canvas, sheet and surface)', () => {
    for (const background of [
      'bg',
      'surface',
      'sheet',
      'raised',
    ]) {
      for (const text of [
        'text-primary',
        'text-secondary',
        'text-tertiary',
      ])
        expect(contrast(t[text], t[background]), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const background of [
      'bg',
      'surface',
      'sheet',
    ])
      expect(contrast(t['text-caption'], t[background]), `caption on ${background}`).toBeGreaterThanOrEqual(4.5);

    for (const accent of [
      'action',
      'destructive',
      'heating-text',
      'humidity',
      'manual',
    ]) {
      for (const background of [
        'bg',
        'surface',
        'sheet',
        'raised',
      ])
        expect(contrast(t[accent], t[background]), `${accent} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps text on the special surfaces at 4.5:1', () => {
    expect(contrast(t['heating-text'], t['heating']), 'heating-text on heating').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['text-tertiary'], t['heating']), 'tertiary on heating').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['text-primary'], t['heating']), 'primary on heating').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['manual'], t['manual-bg']), 'manual chip').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['text-secondary'], t['chip-neutral']), 'neutral chip').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['on-inverse'], t['inverse']), 'inverse thumb').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['text-primary'], t['selected']), 'selected thumb').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['pending-dot'], t['bg']), 'pending dot').toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['pending-dot'], t['heating']), 'pending dot on heating').toBeGreaterThanOrEqual(3);
  });

  it('keeps the switch track visible (3:1 on surface for on, on raised for off is a fill, knob white)', () => {
    expect(contrast(t['switch-on'], t['surface'])).toBeGreaterThanOrEqual(3);
    expect(contrast(t['switch-off'], t['raised'])).toBeGreaterThanOrEqual(1.2);
    expect(t['switch-knob']).toBe('#ffffff');
  });

  it('keeps the legacy aliases in step with the redesign values', () => {
    expect(t['text']).toBe(t['text-primary']);
    expect(t['text-muted']).toBe(t['text-secondary']);
    expect(t['alert']).toBe(t['destructive']);
    expect(t['comfort']).toBe(t['action']);
  });
});

describe('design tokens v1.1, shared values', () => {
  const root = source;

  it('has the temperature bands', () => {
    for (const [
      name,
      expected,
    ] of Object.entries({ frost: '#7fb3e0', eco: '#ebc46a', comfort: '#e8896c', warm: '#ee6b5c' })) {
      expect(root.toLowerCase()).toContain(`--hw-band-${name}: ${expected};`);
    }
  });

  it('has every type style, tabular numerals and the system font stack', () => {
    for (const style of [
      'large-title',
      'display',
      'display-card',
      'headline',
      'body',
      'callout',
      'callout-strong',
      'footnote',
      'section-header',
      'chip',
      'axis',
    ])
      expect(root).toContain(`--hw-type-${style}:`);

    expect(readFileSync('src/styles/_base.less', 'utf8')).toContain('font-variant-numeric: tabular-nums');
    expect(root).toContain('--hw-font: -apple-system');
  });

  it('has the spacing, sizes, radii and elevation of the design', () => {
    for (const token of [
      '--hw-inset-screen: 1rem',
      '--hw-inset-title: 1.25rem',
      '--hw-inset-section: 2rem',
      '--hw-gap-cards: 0.75rem',
      '--hw-gap-sections: 1.25rem',
      '--hw-tap: 44px',
      '--hw-size-row: 50px',
      '--hw-size-row-sheet: 52px',
      '--hw-size-row-two-line: 56px',
      '--hw-size-round-button: 56px',
      '--hw-size-day-chip: 48px',
      '--hw-radius-md: 12px',
      '--hw-radius-lg: 16px',
      '--hw-radius-menu: 14px',
      '--hw-radius-segmented: 10px',
      '--hw-elev-menu: 0 12px 40px rgb(0 0 0 / 50%)',
      '--hw-elev-menu: 0 12px 40px rgb(0 0 0 / 18%)',
      '--hw-elev-knob: 0 2px 4px rgb(0 0 0 / 30%)',
    ])
      expect(root, token).toContain(token);
  });
});
