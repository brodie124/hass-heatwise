import { readFileSync } from 'node:fs';

const read = (path: string): string => readFileSync(path, 'utf8');

describe('IR-25 / IR-20 schedule page layout (redesign v1.1)', () => {
  it('lays the seven day chips out as one equal-width row (no overflow, no squeezed label)', () => {
    const css = read('src/app/features/schedule/schedule-page/schedule-page.component.less');
    expect(css).toMatch(/\.day-picker\s*\{[^}]*grid-template-columns: repeat\(7, minmax\(0, 1fr\)\)/);
  });

  it('gives the bar handles a 44 px hit area (design 32, raised for NFR-502) around the 8 px pill and keeps the bar unclipped so they can overhang', () => {
    const css = read('src/app/features/schedule/day-bar/day-bar.component.less');
    expect(css).toMatch(/\.handle\s*\{[^}]*width: 44px/);
    expect(css).toMatch(/\.grip\s*\{[^}]*width: 0.5rem/);
    expect(css).not.toMatch(/\.track\s*\{[^}]*overflow: hidden/);
  });

  it('makes the week rows and the periods rows at least a touch target tall', () => {
    expect(read('src/app/features/schedule/week-overview/week-overview.component.less')).toMatch(
      /\.row\s*\{[^}]*min-height: var\(--hw-tap\)/,
    );
    expect(read('src/app/features/schedule/period-list/period-list.component.less')).toMatch(
      /\.row\s*\{[^}]*min-height: var\(--hw-size-row-two-line\)/,
    );
  });
});
