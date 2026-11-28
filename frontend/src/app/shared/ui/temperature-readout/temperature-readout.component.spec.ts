import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Tone } from '../ui-types';
import { ReadoutTarget, ReadoutUnit, TemperatureReadoutComponent } from './temperature-readout.component';

@Component({
  imports: [
    TemperatureReadoutComponent,
  ],
  template: `
    <hw-temperature-readout
      [current]="current()"
      [target]="target()"
      [unit]="unit()"
      [tone]="tone()"
      [stale]="stale()"
    />
  `,
})
class HostComponent {
  public readonly current = signal<number | null>(21.4);
  public readonly target = signal<ReadoutTarget | undefined>(24);
  public readonly unit = signal<ReadoutUnit>('°C');
  public readonly tone = signal<Tone | null>(null);
  public readonly stale = signal(false);
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const text = (selector: string): string | undefined =>
    root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
  return {
    fixture,
    host: fixture.componentInstance,
    root,
    visible: () => text('.readout'),
    label: () => text('.hw-visually-hidden'),
    update: () => fixture.detectChanges(),
  };
}

describe('IR-15 / IR-21 hw-temperature-readout (design decision: target inline, smaller and bold)', () => {
  it('shows the current temperature and the target on one line as "21.4° 24°"', () => {
    const { visible, root } = setup();
    expect(visible()).toBe('21.4° 24°');
    expect(root.querySelector('.current')).not.toBeNull();
    expect(root.querySelector('.target')).not.toBeNull();
  });

  it('IR-21: gives the pair one accessible name and hides the visible text from assistive technology', () => {
    const { label, root } = setup();
    expect(label()).toBe('Current 21.4°C, target 24°C');
    expect(root.querySelector('.readout')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('IR-15: uses the unit symbol from the server in the spoken form and rounds °F to whole degrees', () => {
    const { host, update, label, visible } = setup();
    host.unit.set('°F');
    host.current.set(70.52);
    host.target.set(75.2);
    update();
    expect(label()).toBe('Current 70.5°F, target 75°F');
    expect(visible()).toBe('70.5° 75°');
  });

  it('shows a half-degree target without trailing zeros', () => {
    const { host, update, visible } = setup();
    host.target.set(22.5);
    update();
    expect(visible()).toBe('21.4° 22.5°');
  });

  it('shows "Off" for an Off target, in text and in the accessible name', () => {
    const { host, update, visible, label } = setup();
    host.target.set('off');
    update();
    expect(visible()).toBe('21.4° Off');
    expect(label()).toBe('Current 21.4°C, target Off');
  });

  it('shows no target part when there is no target', () => {
    const { host, update, visible, label, root } = setup();
    host.target.set(null);
    update();
    expect(visible()).toBe('21.4°');
    expect(label()).toBe('Current 21.4°C');
    expect(root.querySelector('.target')).toBeNull();
    host.target.set(undefined);
    update();
    expect(root.querySelector('.target')).toBeNull();
  });

  it('shows a dash and "unknown" when the current temperature is unknown, and still shows the target', () => {
    const { host, update, visible, label } = setup();
    host.current.set(null);
    update();
    expect(visible()).toBe('— 24°');
    expect(label()).toBe('Current unknown, target 24°C');
  });

  it('IR-23: exposes the tone on the host so the numeral takes the solid state colour', () => {
    const { host, update, root } = setup();
    expect(root.querySelector('hw-temperature-readout')?.getAttribute('data-tone')).toBeNull();
    host.tone.set('heat');
    update();
    expect(root.querySelector('hw-temperature-readout')?.getAttribute('data-tone')).toBe('heat');
  });

  it('dims a stale current reading but never the target', () => {
    const { host, update, root } = setup();
    host.stale.set(true);
    update();
    expect(root.querySelector('.current')?.classList.contains('stale')).toBe(true);
    expect(root.querySelector('.target')?.classList.contains('stale')).toBe(false);
  });
});
