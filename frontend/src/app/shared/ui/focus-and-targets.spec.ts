import { readFileSync } from 'node:fs';
import { Component, signal } from '@angular/core';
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
      [disabled]="disabled()"
      [(value)]="value"
    />
  `,
})
class HostComponent {
  public readonly disabled = signal(false);
  public readonly value = signal<string | null>('home');
  protected readonly options = [
    { value: 'home', label: 'Home' },
    { value: 'off', label: 'Off' },
  ];
}

function radios(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
}

describe('IR-22 segmented control while disabled (Home | Off while a command is sent)', () => {
  it('keeps focus on its segment: aria-disabled, not the disabled attribute', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const [
      first,
    ] = radios(fixture.nativeElement as HTMLElement);
    first.focus();
    fixture.componentInstance.disabled.set(true);
    fixture.detectChanges();
    expect(first.getAttribute('aria-disabled')).toBe('true');
    expect(first.disabled).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it('ignores a click and an arrow key while disabled', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.disabled.set(true);
    fixture.detectChanges();
    const [
      first,
      second,
    ] = radios(fixture.nativeElement as HTMLElement);
    second.click();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe('home');
  });
});

describe('IR-20 / IR-22 hw-text-field', () => {
  const css = read('text-field/text-field.component.less');

  it('is a 48 px target: the input reaches over the 2 px border of its box', () => {
    expect(css).toMatch(/\.input\s*\{[^}]*min-height: var\(--hw-tap\)[^}]*margin-block: -2px/);
  });

  it('shows the 3 px focus ring around the whole box', () => {
    expect(css).toMatch(/\.control:focus-within\s*\{[^}]*outline: 3px solid var\(--hw-focus\)/);
  });
});

describe('IR-25 hw-button side padding at 200 % text (settings KIT-BUG-1)', () => {
  it('stops growing with the text size, so a long label keeps the width of a phone', () => {
    const css = read('button/button.component.less');
    expect(css).toMatch(/\.button\s*\{[^}]*padding: var\(--hw-space-2\) min\(var\(--hw-space-5\), 24px\)/);
  });
});
