import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, ValidationErrors } from '@angular/forms';
import { of, startWith, switchMap } from 'rxjs';
import { STRINGS } from '../../../core/strings/strings';
import { IconComponent } from '../icon/icon.component';

let nextFieldId = 0;

// Label + projected control + hint + error slot. A control inside it (marked with `hwFormControl`)
// gets the id, aria-describedby, aria-invalid and aria-required wiring (IR-21, NFR-503).
@Component({
  selector: 'hw-form-field',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './form-field.component.html',
  styleUrl: './form-field.component.less',
})
export class FormFieldComponent {
  private readonly _strings = inject(STRINGS);
  private readonly _uid = nextFieldId++;

  public readonly label = input.required<string>();
  public readonly hint = input<string | null>(null);
  public readonly required = input<boolean>(false);
  // The control whose errors are shown once it is touched or dirty.
  public readonly control = input<AbstractControl | null>(null);
  // Error key (Validators.required -> 'required', ...) to message; falls back to the kit's default texts.
  public readonly errors = input<Record<string, string>>({});
  // Message from a server rejection (for example one `invalid_schedule` violation) for this field.
  public readonly serverError = input<string | null>(null);

  public readonly controlId = `hw-field-${this._uid}`;
  public readonly labelId = `${this.controlId}-label`;
  public readonly hintId = `${this.controlId}-hint`;
  public readonly errorId = `${this.controlId}-error`;

  private readonly _controlEvents = toSignal(
    toObservable(this.control).pipe(
      switchMap(control => (control ? control.events.pipe(startWith(null)) : of(null))),
    ),
    { initialValue: null },
  );

  protected readonly errorMessage = computed<string | null>(() => {
    this._controlEvents();
    const control = this.control();
    if (control?.invalid && (control.touched || control.dirty)) {
      const local = this.localMessage(control.errors);
      if (local)
        return local;
    }

    return this.serverError();
  });

  public readonly invalid = computed(() => this.errorMessage() !== null);

  public readonly describedBy = computed<string | null>(() => {
    const ids: string[] = [];
    if (this.hint())
      ids.push(this.hintId);

    if (this.invalid())
      ids.push(this.errorId);

    return ids.length > 0 ? ids.join(' ') : null;
  });

  private localMessage(errors: ValidationErrors | null): string | null {
    const key = errors ? Object.keys(errors)[0] : undefined;
    if (!errors || key === undefined)
      return null;

    const custom = this.errors()[key];
    if (custom)
      return custom;

    const kit = this._strings.kit;
    const detail: unknown = errors[key];
    switch (key) {
      case 'required':
        return kit.required;
      case 'min':
        return kit.minValue(this.detailValue(detail, 'min'));
      case 'max':
        return kit.maxValue(this.detailValue(detail, 'max'));
      case 'minlength':
        return kit.minLength(this.detailValue(detail, 'requiredLength'));
      case 'maxlength':
        return kit.maxLength(this.detailValue(detail, 'requiredLength'));
      default:
        return kit.invalidValue;
    }
  }

  private detailValue(detail: unknown, name: string): string {
    if (typeof detail !== 'object' || detail === null)
      return '';

    const value = (detail as Record<string, unknown>)[name];
    return typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  }
}
