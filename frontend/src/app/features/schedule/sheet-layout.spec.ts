import { readFileSync } from 'node:fs';

const read = (path: string): string => readFileSync(path, 'utf8');

describe('IR-25 / IR-23 strips: labels hide by container width, the day picker wraps (issue 1)', () => {
  it('hides a block label with a container query instead of clipping it (strip and week strip)', () => {
    for (const file of [
      'src/app/features/schedule/boundary-strip/boundary-strip.component.less',
      'src/app/features/schedule/day-strip/day-strip.component.less',
    ]) {
      const css = read(file);
      expect(css).toContain('container-type: inline-size');
      expect(css).toMatch(/@container \(max-width: [\d.]+rem\)\s*\{\s*\.value\s*\{\s*display: none/);
    }
  });

  it('lays the seven day chips out at natural width and wraps them onto rows: no overflow, no squeezed label ("Mo/n" at 360 px)', () => {
    const css = read('src/app/features/schedule/schedule-page/schedule-page.component.less');
    expect(css).toMatch(/\.day-picker\s*\{[^}]*display: flex[^}]*flex-wrap: wrap/);
    expect(css).not.toMatch(/\.day-picker\s*\{[^}]*grid-template-columns/);
  });

  it('shifts the time flag by its own percentage and caps its width, so it cannot clip at the strip ends', () => {
    const css = read('src/app/features/schedule/boundary-strip/boundary-strip.component.less');
    expect(css).toMatch(/\.readout\s*\{[^}]*max-width: 100%/);
    expect(css).not.toMatch(/\.readout\s*\{[^}]*transform: translateX\(-50%\)/);
    expect(read('src/app/features/schedule/boundary-strip/boundary-strip.component.html')).toContain(
      "'translateX(-' + readout.percent + '%)'",
    );
  });
});
