import { readFileSync } from 'node:fs';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SegmentedControlComponent } from './segmented-control/segmented-control.component';

const read = (name: string): string => readFileSync(`src/app/shared/ui/${name}`, 'utf8');

@Component({
  imports: [
    SegmentedControlComponent,
  ],
  template: `
    <hw-segmented-control
      label="Mode"
      [options]="options"
      [value]="'home'"
    />
  `,
})
class HostComponent {
  protected readonly options = [
    { value: 'home', label: 'Home' },
    { value: 'off', label: 'Off' },
  ];
}

// jsdom has no layout, so the rules that need it are asserted on the style sources; the browser behaviour at 200 % text
// is measured by the e2e journeys (e2e/tests/a11y and the layout probes of the wave-2 groups).
describe('IR-20 / IR-25 segmented control (home-room KIT-BUG-01, KIT-BUG-02)', () => {
  const css = read('segmented-control/segmented-control.component.less');

  it('gives every segment the full 48 px target', () => {
    expect(css).toMatch(/\.segment\s*\{[^}]*min-height: var\(--hw-tap\)/);
    expect(css).not.toContain('calc(var(--hw-tap) - 4px)');
  });

  it('wraps the segments onto rows instead of breaking a label inside its word', () => {
    expect(css).toMatch(/\.group\s*\{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.segment\s*\{[^}]*min-width: min-content/);
    expect(css).not.toContain('overflow-wrap: anywhere');
  });

  it('still renders a radiogroup with a checked radio for the value', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const radios = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('hw-segmented-control [role="radio"]'),
    );
    expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ]);
  });
});

describe('IR-25 list row at 200 % text (settings KIT-BUG-1)', () => {
  const css = read('list-row/list-row.component.less');

  it('wraps its parts instead of squeezing the text, and keeps a minimum width for the text column', () => {
    expect(css).toMatch(/\.row\s*\{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.texts\s*\{[^}]*flex: 1 1 5rem/);
    expect(css).toMatch(/\.value\s*\{[^}]*max-width: 100%/);
  });

  it('is not a size container: inline-size containment would collapse a row that is sized by its content', () => {
    expect(css).not.toContain('container-type');
  });
});

describe('IR-25 toggle at 200 % text (settings KIT-BUG-1)', () => {
  it('keeps the label at least 6rem wide and lets the state and the switch wrap under it', () => {
    const css = read('toggle/toggle.component.less');
    expect(css).toMatch(/\.toggle\s*\{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.text\s*\{[^}]*flex: 1 1 6rem/);
  });
});

describe('IR-25 select (settings KIT-BUG-2)', () => {
  it('keeps the listbox inside the viewport: flexible dimensions, push, a margin, and a capped list height', () => {
    const html = read('select/select.component.html');
    expect(html).toContain('[cdkConnectedOverlayFlexibleDimensions]="true"');
    expect(html).toContain('[cdkConnectedOverlayPush]="true"');
    expect(html).toContain('[cdkConnectedOverlayViewportMargin]');
    expect(read('select/select.component.less')).toMatch(/\.listbox\s*\{[^}]*max-height: min\(18rem, calc\(100dvh/);
  });
});

describe('IR-25 / IR-20 confirm dialog at 200 % text (auth KIT-02)', () => {
  it('pins the action row to the bottom of the scrolling dialog and uses the kit action bar', () => {
    expect(read('dialog/confirm-dialog.component.less')).toMatch(/\.actions\s*\{[^}]*position: sticky[^}]*bottom: 0/);
    expect(read('dialog/confirm-dialog.component.html')).toContain('<hw-sheet-action-bar>');
  });
});
