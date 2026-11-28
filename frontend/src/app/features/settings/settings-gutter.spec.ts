import { readFileSync } from 'node:fs';

// IR-25: Settings rows are full-bleed (`.hw-bleed` undoes --hw-gutter). The screen must pad by exactly that gutter, or the rows
// overflow the viewport when the gutter is wider than the padding (200 % text on a wide window: the page scrolled sideways).
describe('IR-25 settings screens pad by the page gutter', () => {
  it.each([
    'settings-page/settings-page.component.less',
    'settings-general-page/settings-general-page.component.less',
  ])('%s: .screen uses --hw-gutter, like .hw-page', file => {
    const css = readFileSync(`src/app/features/settings/${file}`, 'utf8');
    expect(css).toMatch(/\.screen\s*\{[^}]*padding: var\(--hw-space-2\) var\(--hw-gutter\)/);
  });
});
