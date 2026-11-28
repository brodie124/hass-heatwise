import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FileButtonComponent } from './file-button/file-button.component';
import { LinkButtonComponent } from './link-button/link-button.component';
import { ProgressBarComponent } from './progress-bar/progress-bar.component';
import { StepperComponent } from './stepper/stepper.component';

@Component({
  imports: [
    FileButtonComponent,
    LinkButtonComponent,
    ProgressBarComponent,
    StepperComponent,
  ],
  template: `
    <hw-stepper
      label="Target temperature"
      [valueText]="value()"
      decreaseLabel="Lower"
      increaseLabel="Raise"
      [canDecrease]="canDecrease()"
      [canIncrease]="canIncrease()"
      [disabled]="disabled()"
      (decrease)="events.push('down')"
      (increase)="events.push('up')"
    />
    <hw-link-button to="/room/r1">Open room</hw-link-button>
    <hw-file-button
      accept=".json"
      [disabled]="disabled()"
      (fileChosen)="files.push($event)"
    >
      Choose file
    </hw-file-button>
    <hw-progress-bar label="Loading rooms" />
    <hw-progress-bar />
  `,
})
class HostComponent {
  public readonly value = signal('21 °C');
  public readonly canDecrease = signal(true);
  public readonly canIncrease = signal(true);
  public readonly disabled = signal(false);
  public readonly events: string[] = [];
  public readonly files: (File | null)[] = [];
}

function setup() {
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
  ] });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, host: fixture.componentInstance, root };
}

describe('IR-04 / IR-20 / IR-21 hw-stepper', () => {
  it('is a named group with − and + buttons that carry names and a polite value text', () => {
    const { root } = setup();
    const group = root.querySelector('hw-stepper [role="group"]') as HTMLElement;
    expect(group.getAttribute('aria-label')).toBe('Target temperature');
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('hw-stepper button'));
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([
      'Lower',
      'Raise',
    ]);
    const value = root.querySelector('hw-stepper .target') as HTMLElement;
    expect(value.getAttribute('aria-live')).toBe('polite');
    expect(value.textContent?.trim()).toBe('21 °C');
  });

  it('reports the direction and never goes past what the screen allows', () => {
    const { fixture, host, root } = setup();
    const [
      down,
      up,
    ] = Array.from(root.querySelectorAll<HTMLButtonElement>('hw-stepper button'));
    down.click();
    up.click();
    expect(host.events).toEqual([
      'down',
      'up',
    ]);

    host.canDecrease.set(false);
    fixture.detectChanges();
    expect(down.disabled).toBe(true);
    down.click();
    expect(host.events).toHaveLength(2);

    host.disabled.set(true);
    fixture.detectChanges();
    expect(up.disabled).toBe(true);
  });
});

describe('NAV-01 / NAV-02 / NAV-03 hw-link-button', () => {
  it('renders a real link with the router target as its href', () => {
    const { root } = setup();
    const link = root.querySelector('hw-link-button a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/room/r1');
    expect(link.textContent?.trim()).toBe('Open room');
  });
});

describe('IR-20 / IR-22 hw-file-button', () => {
  it('keeps the native input out of the tab order and out of the accessibility tree', () => {
    const { root } = setup();
    const input = root.querySelector('hw-file-button input[type="file"]') as HTMLInputElement;
    expect(input.getAttribute('tabindex')).toBe('-1');
    expect(input.getAttribute('aria-hidden')).toBe('true');
    expect(input.getAttribute('accept')).toBe('.json');
  });

  it('opens the picker from the kit button', () => {
    const { root } = setup();
    const input = root.querySelector('hw-file-button input[type="file"]') as HTMLInputElement;
    const open = vi.spyOn(input, 'click');
    (root.querySelector('hw-file-button button') as HTMLButtonElement).click();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('emits the chosen file, or null when the picker was cancelled', () => {
    const { host, root } = setup();
    const input = root.querySelector('hw-file-button input[type="file"]') as HTMLInputElement;
    const file = new File([
      '{}',
    ], 'backup.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [
      file,
    ], configurable: true });
    input.dispatchEvent(new Event('change'));
    Object.defineProperty(input, 'files', { value: [], configurable: true });
    input.dispatchEvent(new Event('change'));
    expect(host.files).toEqual([
      file,
      null,
    ]);
  });

  it('is inert while disabled (IR-08)', () => {
    const { fixture, host, root } = setup();
    host.disabled.set(true);
    fixture.detectChanges();
    const input = root.querySelector('hw-file-button input[type="file"]') as HTMLInputElement;
    const open = vi.spyOn(input, 'click');
    (root.querySelector('hw-file-button button') as HTMLButtonElement).click();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('IR-21 / IR-24 hw-progress-bar', () => {
  it('is a named progressbar, with a default name', () => {
    const { root } = setup();
    const bars = Array.from(root.querySelectorAll('hw-progress-bar [role="progressbar"]'));
    expect(bars.map(bar => bar.getAttribute('aria-label'))).toEqual([
      'Loading rooms',
      'Loading',
    ]);
  });
});
