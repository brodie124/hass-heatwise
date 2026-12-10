import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ButtonComponent, ButtonVariant } from './button.component';
import { IconButtonComponent } from './icon-button.component';

@Component({
  imports: [
    ButtonComponent,
    IconButtonComponent,
  ],
  template: `
    <hw-button
      [variant]="variant()"
      [disabled]="disabled()"
      [loading]="loading()"
      [type]="type()"
      icon="plus"
      (click)="clicks.set(clicks() + 1)"
    >
      Save
    </hw-button>
    <hw-icon-button
      icon="close"
      label="Close"
      [pressed]="pressed()"
      [disabled]="disabled()"
      (click)="iconClicks.set(iconClicks() + 1)"
    />
  `,
})
class HostComponent {
  public readonly variant = signal<ButtonVariant>('primary');
  public readonly disabled = signal(false);
  public readonly loading = signal(false);
  public readonly type = signal<'button' | 'submit'>('button');
  public readonly pressed = signal<boolean | null>(null);
  public readonly clicks = signal(0);
  public readonly iconClicks = signal(0);
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return {
    fixture,
    host: fixture.componentInstance,
    button: () => root.querySelector('hw-button button') as HTMLButtonElement,
    hostEl: () => root.querySelector('hw-button') as HTMLElement,
    iconButton: () => root.querySelector('hw-icon-button button') as HTMLButtonElement,
    iconHostEl: () => root.querySelector('hw-icon-button') as HTMLElement,
  };
}

describe('NFR-502 / FR-517 hw-button', () => {
  it('is a native button of type button by default and takes its name from the content', () => {
    const { button } = setup();
    expect(button().type).toBe('button');
    expect(button().textContent).toContain('Save');
  });

  it('supports submit type for forms', () => {
    const { fixture, host, button } = setup();
    host.type.set('submit');
    fixture.detectChanges();
    expect(button().type).toBe('submit');
  });

  it('renders the variant (primary, secondary, text, danger)', () => {
    const { fixture, host, button } = setup();
    for (const variant of [
      'primary',
      'secondary',
      'text',
      'danger',
    ] as ButtonVariant[]) {
      host.variant.set(variant);
      fixture.detectChanges();
      expect(button().classList.contains(`variant-${variant}`)).toBe(true);
    }
  });

  it('forwards a click on the host when enabled', () => {
    const { host, button } = setup();
    button().click();
    expect(host.clicks()).toBe(1);
  });

  it('FR-526: does not fire click when disabled, neither from the button nor from the host', () => {
    const { fixture, host, button, hostEl } = setup();
    host.disabled.set(true);
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
    button().click();
    hostEl().click();
    expect(host.clicks()).toBe(0);
  });

  it('is busy and inactive while loading', () => {
    const { fixture, host, button, hostEl } = setup();
    host.loading.set(true);
    fixture.detectChanges();
    expect(button().getAttribute('aria-busy')).toBe('true');
    // IR-22: aria-disabled, not the disabled attribute, so a focused button keeps focus while its command is sent
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().disabled).toBe(false);
    hostEl().click();
    expect(host.clicks()).toBe(0);
  });

  it('IR-22: a focused button keeps focus when it starts loading', () => {
    const { fixture, host, button } = setup();
    button().focus();
    host.loading.set(true);
    fixture.detectChanges();
    expect(document.activeElement).toBe(button());
  });
});

describe('IR-21 / NFR-502 hw-icon-button', () => {
  it('has the required label as its accessible name', () => {
    const { iconButton } = setup();
    expect(iconButton().getAttribute('aria-label')).toBe('Close');
    expect(iconButton().getAttribute('title')).toBe('Close');
  });

  it('exposes aria-pressed only when a pressed state is given', () => {
    const { fixture, host, iconButton } = setup();
    expect(iconButton().getAttribute('aria-pressed')).toBeNull();
    host.pressed.set(true);
    fixture.detectChanges();
    expect(iconButton().getAttribute('aria-pressed')).toBe('true');
  });

  it('does not click through while disabled', () => {
    const { fixture, host, iconButton, iconHostEl } = setup();
    iconButton().click();
    expect(host.iconClicks()).toBe(1);
    host.disabled.set(true);
    fixture.detectChanges();
    iconButton().click();
    iconHostEl().click();
    expect(host.iconClicks()).toBe(1);
  });
});

describe('hw-button disclosure attributes', () => {
  @Component({
    imports: [
      ButtonComponent,
    ],
    template: `
      <hw-button
        [ariaExpanded]="expanded()"
        ariaControls="panel"
      >
        More
      </hw-button>
      <hw-button>Plain</hw-button>
    `,
  })
  class DisclosureHost {
    public readonly expanded = signal(false);
  }

  it('sets aria-expanded and aria-controls on the inner button, and leaves them off when not given', () => {
    const fixture = TestBed.createComponent(DisclosureHost);
    fixture.detectChanges();
    const [
      disclosure,
      plain,
    ] = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.getAttribute('aria-controls')).toBe('panel');

    fixture.componentInstance.expanded.set(true);
    fixture.detectChanges();
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(plain.hasAttribute('aria-expanded')).toBe(false);
    expect(plain.hasAttribute('aria-controls')).toBe(false);
  });
});
