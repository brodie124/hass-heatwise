import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { SegmentOption } from '../ui-types';
import { SegmentedControlComponent } from './segmented-control.component';

@Component({
  imports: [
    ReactiveFormsModule,
    SegmentedControlComponent,
  ],
  template: '<hw-segmented-control label="Heating mode" [options]="options" [formControl]="control" />',
})
class HostComponent {
  public options: SegmentOption[] = [
    { value: 'home', label: 'Home' },
    { value: 'away', label: 'Away', disabled: true },
    { value: 'off', label: 'Off' },
  ];

  public readonly control = new FormControl<string | null>('home');
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const segments = () => Array.from(root.querySelectorAll<HTMLButtonElement>('button[role="radio"]'));
  const press = (index: number, key: string) => {
    segments()[index].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  };
  return { fixture, root, control: fixture.componentInstance.control, segments, press };
}

describe('FR-510 / NFR-503 hw-segmented-control', () => {
  it('is a radio group with a name and aria-checked segments showing text', () => {
    const { root, segments } = setup();
    expect(root.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Heating mode');
    expect(segments().map(segment => segment.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    expect(segments().map(segment => segment.textContent?.trim())).toEqual([
      'Home',
      'Away',
      'Off',
    ]);
  });

  it('has a single tab stop on the selected segment (roving tabindex)', () => {
    const { segments } = setup();
    expect(segments().map(segment => segment.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
      '-1',
    ]);
  });

  it('moves and selects with the arrow keys, skipping disabled segments, and wraps', () => {
    const { control, press, segments } = setup();
    press(0, 'ArrowRight');
    expect(control.value).toBe('off');
    expect(document.activeElement).toBe(segments()[2]);
    press(2, 'ArrowRight');
    expect(control.value).toBe('home');
    press(0, 'ArrowLeft');
    expect(control.value).toBe('off');
  });

  it('jumps with Home and End', () => {
    const { control, press } = setup();
    press(0, 'End');
    expect(control.value).toBe('off');
    press(2, 'Home');
    expect(control.value).toBe('home');
  });

  it('selects by click, never selects a disabled segment, and follows the control', () => {
    const { fixture, control, segments } = setup();
    segments()[1].click();
    expect(control.value).toBe('home');
    segments()[2].click();
    expect(control.value).toBe('off');
    control.setValue('home');
    fixture.detectChanges();
    expect(segments()[0].getAttribute('aria-checked')).toBe('true');
  });

  it('marks the selected segment with the thumb fill and aria-checked, and every segment shows its text (IR-23)', () => {
    const { segments } = setup();
    expect(segments()[0].classList.contains('selected')).toBe(true);
    expect(segments()[2].classList.contains('selected')).toBe(false);
    expect(segments()[0].getAttribute('aria-checked')).toBe('true');
  });
});
