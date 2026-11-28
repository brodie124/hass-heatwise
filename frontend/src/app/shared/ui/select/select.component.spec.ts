import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { SelectOption } from '../ui-types';
import { SelectComponent } from './select.component';

@Component({
  imports: [
    ReactiveFormsModule,
    SelectComponent,
  ],
  template: '<hw-select label="Override policy" [options]="options" [formControl]="control" />',
})
class HostComponent {
  public options: SelectOption[] = [
    { value: 'next_block', label: 'Until next schedule change' },
    { value: 'fixed', label: 'For a set time', disabled: true },
    { value: 'until_resumed', label: 'Until I resume', hint: 'Stays on until you resume' },
  ];

  public readonly control = new FormControl<string | null>('next_block');
}

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  await new Promise(resolve => setTimeout(resolve, 0));
  fixture.detectChanges();
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const trigger = () =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[role="combobox"]') as HTMLButtonElement;
  const list = () => document.querySelector<HTMLElement>('[role="listbox"]');
  const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const key = async (target: HTMLElement, name: string) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    await settle(fixture);
  };
  return { fixture, control: fixture.componentInstance.control, trigger, list, options, key };
}

describe('NFR-503 / IR-22 hw-select', () => {
  it('is a labelled combobox button showing the selected option', () => {
    const { fixture, trigger } = setup();
    const label = (fixture.nativeElement as HTMLElement).querySelector('label') as HTMLLabelElement;
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(label.getAttribute('for')).toBe(trigger().id);
    expect(trigger().textContent).toContain('Until next schedule change');
  });

  it('opens a listbox on click with aria-selected options, and focuses it', async () => {
    const { fixture, trigger, list, options } = setup();
    trigger().click();
    await settle(fixture);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(list()).not.toBeNull();
    expect(options().map(option => option.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    expect(options()[1].getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(list());
    expect(list()?.getAttribute('aria-activedescendant')).toBe(options()[0].id);
  });

  it('IR-21 / axe region: the open list sits in a labelled region, because the overlay lives outside <main>', async () => {
    const { fixture, trigger } = setup();
    trigger().click();
    await settle(fixture);
    const region = document.querySelector('[role="region"] > [role="listbox"]')?.parentElement;
    expect(region?.getAttribute('aria-label')).toContain('options');
  });

  it('opens with the arrow key from the trigger', async () => {
    const { trigger, list, key } = setup();
    await key(trigger(), 'ArrowDown');
    expect(list()).not.toBeNull();
  });

  it('moves the active option with the arrow keys (skipping disabled ones) and selects with Enter', async () => {
    const { fixture, control, trigger, list, options, key } = setup();
    trigger().click();
    await settle(fixture);
    await key(list() as HTMLElement, 'ArrowDown');
    expect(list()?.getAttribute('aria-activedescendant')).toBe(options()[2].id);
    await key(list() as HTMLElement, 'Enter');
    expect(control.value).toBe('until_resumed');
    expect(list()).toBeNull();
    expect(trigger().textContent).toContain('Until I resume');
  });

  it('closes with Escape without changing the value and returns focus to the trigger', async () => {
    const { fixture, control, trigger, list, key } = setup();
    trigger().click();
    await settle(fixture);
    await key(list() as HTMLElement, 'Escape');
    expect(list()).toBeNull();
    expect(control.value).toBe('next_block');
    expect(document.activeElement).toBe(trigger());
  });

  it('selects by clicking an option but ignores a disabled one', async () => {
    const { fixture, control, trigger, options } = setup();
    trigger().click();
    await settle(fixture);
    options()[1].click();
    await settle(fixture);
    expect(control.value).toBe('next_block');
    options()[2].click();
    await settle(fixture);
    expect(control.value).toBe('until_resumed');
  });

  it('shows the option hint as text and a check mark on the selected option (IR-23)', async () => {
    const { fixture, trigger, options } = setup();
    trigger().click();
    await settle(fixture);
    expect(options()[2].textContent).toContain('Stays on until you resume');
    expect(options()[0].querySelector('hw-icon')).not.toBeNull();
  });

  it('follows the disabled state of the control', () => {
    const { fixture, control, trigger } = setup();
    control.disable();
    fixture.detectChanges();
    expect(trigger().disabled).toBe(true);
  });
});
