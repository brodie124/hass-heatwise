import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { CheckboxComponent } from './checkbox.component';

@Component({
  imports: [
    ReactiveFormsModule,
    CheckboxComponent,
  ],
  template: '<hw-checkbox [formControl]="control">Lost or stolen</hw-checkbox>',
})
class HostComponent {
  public readonly control = new FormControl(false, { nonNullable: true });
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const input = () => (fixture.nativeElement as HTMLElement).querySelector('input') as HTMLInputElement;
  return { fixture, control: fixture.componentInstance.control, input };
}

describe('NFR-502 / NFR-503 hw-checkbox', () => {
  it('is a native checkbox labelled by its content', () => {
    const { fixture, input } = setup();
    expect(input().type).toBe('checkbox');
    expect(input().closest('label')?.textContent).toContain('Lost or stolen');
    expect((fixture.nativeElement as HTMLElement).querySelector('hw-icon')).toBeNull();
  });

  it('writes the checked state to the form control and draws a check mark (IR-23)', () => {
    const { fixture, control, input } = setup();
    input().click();
    fixture.detectChanges();
    expect(control.value).toBe(true);
    expect((fixture.nativeElement as HTMLElement).querySelector('hw-icon')).not.toBeNull();
  });

  it('follows writeValue and the disabled state of the control', () => {
    const { fixture, control, input } = setup();
    control.setValue(true);
    fixture.detectChanges();
    expect(input().checked).toBe(true);
    control.disable();
    fixture.detectChanges();
    expect(input().disabled).toBe(true);
  });
});
