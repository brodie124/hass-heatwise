import { TestBed } from '@angular/core/testing';
import { IconComponent } from './icon.component';
import { ICON_NAMES, ICON_PATHS, IconName } from './icons';

function render(name: IconName, label: string | null = null) {
  const fixture = TestBed.createComponent(IconComponent);
  fixture.componentRef.setInput('name', name);
  fixture.componentRef.setInput('label', label);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('FR-531 / NFR-509 hw-icon (bundled icon set, no icon fonts or CDN)', () => {
  it('ships the status glyphs the home screen needs (FR-510)', () => {
    const required: IconName[] = [
      'plug-off',
      'window-open',
      'hand-dial',
      'chevron-up-double',
      'hand',
      'clock-flame',
      'flame',
      'settings',
      'back',
    ];
    for (const name of required)
      expect(ICON_NAMES).toContain(name);
  });

  it('ships every icon of the redesign (design-spec.md "Icons")', () => {
    const required: IconName[] = [
      'chevron-left',
      'chevron-right',
      'chevron-up-down',
      'settings',
      'plus',
      'minus',
      'close',
      'house',
      'hand',
      'flame',
      'droplet',
      'clock',
      'chevron-up-double',
      'undo',
      'warning',
      'check',
      'copy',
      'alert-circle',
    ];
    for (const name of required)
      expect(ICON_NAMES).toContain(name);
  });

  it('draws the flame filled and every other icon as a 2px line', () => {
    const flame = render('flame').querySelector('svg')!;
    expect(flame.getAttribute('fill')).toBe('currentColor');
    const clock = render('clock').querySelector('svg')!;
    expect(clock.getAttribute('fill')).toBe('none');
    expect(clock.getAttribute('stroke-width')).toBe('2');
    expect(clock.getAttribute('stroke-linecap')).toBe('round');
  });

  it('renders every icon from its path data as DOM elements, not markup', () => {
    for (const name of ICON_NAMES) {
      const host = render(name);
      expect(host.querySelectorAll('svg path').length).toBe(ICON_PATHS[name].length);
    }
  });
});

describe('NFR-503 / IR-23 hw-icon accessibility', () => {
  it('is decorative (aria-hidden) when it has no label', () => {
    const svg = render('flame').querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('role')).toBeNull();
  });

  it('becomes an image with an accessible name when a label is given', () => {
    const svg = render('flame', 'Heating').querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('Heating');
    expect(svg?.getAttribute('aria-hidden')).toBeNull();
  });
});
