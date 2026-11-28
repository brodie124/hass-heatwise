import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { FormControlDirective } from '../form-field/form-control.directive';
import { FormFieldComponent } from '../form-field/form-field.component';
import { TextFieldComponent } from './text-field.component';

@Component({
  imports: [
    ReactiveFormsModule,
    TextFieldComponent,
    FormFieldComponent,
    FormControlDirective,
  ],
  template: `
    <form [formGroup]="form">
      <hw-text-field
        label="Room name"
        hint="Up to 50 characters"
        formControlName="name"
        [required]="true"
        [serverError]="serverError()"
        [errors]="messages()"
      />
      <hw-text-field
        label="Boost target"
        kind="number"
        suffix="°C"
        [min]="5"
        [max]="30"
        [step]="0.5"
        formControlName="boost"
      />
    </form>
    <hw-form-field
      label="Custom"
      [control]="form.controls.name"
    >
      <input
        hwFormControl
        type="text"
      />
    </hw-form-field>
  `,
})
class HostComponent {
  public readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(5),
      ],
    }),
    boost: new FormControl<number | null>(25),
  });

  public readonly serverError = signal<string | null>(null);
  public readonly messages = signal<Record<string, string>>({});
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const fields = () => Array.from(root.querySelectorAll('hw-text-field'));
  const nameInput = () => fields()[0].querySelector('input') as HTMLInputElement;
  const boostInput = () => fields()[1].querySelector('input') as HTMLInputElement;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };
  const blur = (input: HTMLInputElement) => {
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  };
  return { fixture, host: fixture.componentInstance, root, fields, nameInput, boostInput, type, blur };
}

describe('NFR-503 / IR-21 hw-text-field label, hint and error wiring', () => {
  it('associates the label with the input and marks it required', () => {
    const { fields, nameInput } = setup();
    const label = fields()[0].querySelector('label') as HTMLLabelElement;
    expect(nameInput().id).not.toBe('');
    expect(label.getAttribute('for')).toBe(nameInput().id);
    expect(label.textContent).toContain('Room name');
    expect(nameInput().getAttribute('aria-required')).toBe('true');
  });

  it('describes the input with its hint', () => {
    const { fields, nameInput } = setup();
    const hint = fields()[0].querySelector('.hint') as HTMLElement;
    expect(nameInput().getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('shows no error until the control is touched or dirty', () => {
    const { fields, nameInput } = setup();
    expect(nameInput().getAttribute('aria-invalid')).toBeNull();
    expect(fields()[0].querySelector('.error')).toBeNull();
  });

  it('shows the first error with an icon once touched, flags aria-invalid and links it by aria-describedby', () => {
    const { fields, nameInput, blur } = setup();
    blur(nameInput());
    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
    const error = fields()[0].querySelector('.error') as HTMLElement;
    expect(error.textContent).toContain('This field is required.');
    expect(error.querySelector('hw-icon')).not.toBeNull();
    expect(nameInput().getAttribute('aria-describedby')).toContain(error.id);
    expect(fields()[0].querySelector('.error-slot')?.getAttribute('aria-live')).toBe('polite');
  });

  it('uses a custom message for an error key before the default text', () => {
    const { host, fixture, fields, nameInput, type } = setup();
    host.messages.set({ maxlength: 'Use a shorter name.' });
    type(nameInput(), 'far too long');
    fixture.detectChanges();
    expect(fields()[0].querySelector('.error')?.textContent).toContain('Use a shorter name.');
  });

  it('shows a server error (for example one invalid_schedule violation) when the control is valid', () => {
    const { fixture, host, fields, type, nameInput } = setup();
    type(nameInput(), 'Den');
    host.serverError.set('Name already used');
    fixture.detectChanges();
    expect(fields()[0].querySelector('.error')?.textContent).toContain('Name already used');
    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('wires any control marked hwFormControl inside hw-form-field', () => {
    const { root } = setup();
    const field = root.querySelector(':scope > hw-form-field') as HTMLElement;
    const custom = field.querySelector('input') as HTMLInputElement;
    const label = field.querySelector('label') as HTMLLabelElement;
    expect(label.getAttribute('for')).toBe(custom.id);
  });
});

describe('FR-530 hw-text-field values', () => {
  it('writes text to the form control', () => {
    const { host, nameInput, type } = setup();
    type(nameInput(), 'Den');
    expect(host.form.controls.name.value).toBe('Den');
  });

  it('emits numbers (or null for an empty input) for the number kind and exposes min, max and step', () => {
    const { host, boostInput, type } = setup();
    expect(boostInput().value).toBe('25');
    expect(boostInput().getAttribute('min')).toBe('5');
    expect(boostInput().getAttribute('max')).toBe('30');
    expect(boostInput().getAttribute('step')).toBe('0.5');
    expect(boostInput().getAttribute('inputmode')).toBe('decimal');
    type(boostInput(), '21.5');
    expect(host.form.controls.boost.value).toBe(21.5);
    type(boostInput(), '');
    expect(host.form.controls.boost.value).toBeNull();
  });

  it('shows the unit suffix as text', () => {
    const { fields } = setup();
    expect(fields()[1].querySelector('.affix')?.textContent).toContain('°C');
  });

  it('follows writeValue and the disabled state of the control', () => {
    const { fixture, host, nameInput } = setup();
    host.form.controls.name.setValue('Hall');
    fixture.detectChanges();
    expect(nameInput().value).toBe('Hall');
    host.form.controls.name.disable();
    fixture.detectChanges();
    expect(nameInput().disabled).toBe(true);
  });
});
