import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { ToggleComponent } from './toggle.component';

@Component({
  imports: [
    ReactiveFormsModule,
    ToggleComponent,
  ],
  template: '<hw-toggle [formControl]="control">Frost alerts</hw-toggle>',
})
class HostComponent {
  public readonly control = new FormControl(false, { nonNullable: true });
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const button = () => (fixture.nativeElement as HTMLElement).querySelector('button') as HTMLButtonElement;
  return { fixture, control: fixture.componentInstance.control, button };
}

describe('NFR-503 / IR-23 hw-toggle', () => {
  it('is a switch named by its label with aria-checked state', () => {
    const { button } = setup();
    expect(button().getAttribute('role')).toBe('switch');
    expect(button().getAttribute('aria-checked')).toBe('false');
    expect(button().textContent).toContain('Frost alerts');
  });

  it('toggles by click (native button: Enter and Space activate it) and writes to the form control', () => {
    const { fixture, control, button } = setup();
    button().click();
    fixture.detectChanges();
    expect(control.value).toBe(true);
    expect(button().getAttribute('aria-checked')).toBe('true');
    button().click();
    expect(control.value).toBe(false);
  });

  it('shows the state as text as well as position, never colour alone (IR-23)', () => {
    const { fixture, button } = setup();
    expect(button().textContent).toContain('Off');
    button().click();
    fixture.detectChanges();
    expect(button().textContent).toContain('On');
    expect(button().querySelector('hw-icon')).not.toBeNull();
  });

  it('reflects the value written by the form and the disabled state', () => {
    const { fixture, control, button } = setup();
    control.setValue(true);
    fixture.detectChanges();
    expect(button().getAttribute('aria-checked')).toBe('true');
    control.disable();
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
  });
});
