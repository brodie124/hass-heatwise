import { Directive, inject } from '@angular/core';
import { FormFieldComponent } from './form-field.component';

// Put on the focusable element of a control that sits inside <hw-form-field>.
@Directive({
  selector: '[hwFormControl]',
  host: {
    '[attr.id]': 'field?.controlId ?? null',
    '[attr.aria-describedby]': 'field?.describedBy() ?? null',
    '[attr.aria-invalid]': 'field?.invalid() ? "true" : null',
    '[attr.aria-required]': 'field?.required() ? "true" : null',
  },
})
export class FormControlDirective {
  protected readonly field = inject(FormFieldComponent, { optional: true });
}
