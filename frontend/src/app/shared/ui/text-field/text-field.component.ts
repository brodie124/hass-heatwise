import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { FormControlDirective } from '../form-field/form-control.directive';
import { FormFieldComponent } from '../form-field/form-field.component';
import { ValueAccessorBase } from '../forms/value-accessor-base';

export type TextFieldKind = 'text' | 'number';

// Labelled text / number input for Reactive Forms (formControlName / [formControl]) or [(value)].
// Numbers are emitted as `number | null` (null for an empty or unparsable input).
@Component({
  selector: 'hw-text-field',
  imports: [
    FormFieldComponent,
    FormControlDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './text-field.component.html',
  styleUrl: './text-field.component.less',
})
export class TextFieldComponent extends ValueAccessorBase<string | number | null> {
  public readonly label = input.required<string>();
  public readonly hint = input<string | null>(null);
  public readonly kind = input<TextFieldKind>('text');
  public readonly placeholder = input<string>('');
  public readonly required = input<boolean>(false);
  public readonly disabled = input<boolean>(false);
  public readonly readonly = input<boolean>(false);
  // Fixed text before / after the value, for example a unit ("°C", "min").
  public readonly prefix = input<string | null>(null);
  public readonly suffix = input<string | null>(null);
  public readonly min = input<number | null>(null);
  public readonly max = input<number | null>(null);
  public readonly step = input<number | null>(null);
  public readonly maxLength = input<number | null>(null);
  public readonly inputMode = input<'text' | 'decimal' | 'numeric' | 'email' | 'search' | null>(null);
  public readonly autocomplete = input<string>('off');
  public readonly errors = input<Record<string, string>>({});
  public readonly serverError = input<string | null>(null);

  public readonly value = model<string | number | null>(null);

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());
  protected readonly control = computed(() => this.ngControl?.control ?? null);
  protected readonly effectiveInputMode = computed(
    () => this.inputMode() ?? (this.kind() === 'number' ? 'decimal' : null),
  );

  protected handleInput(event: Event): void {
    const element = event.target as HTMLInputElement;
    let next: string | number | null = element.value;
    if (this.kind() === 'number') {
      const parsed = element.value === '' ? Number.NaN : element.valueAsNumber;
      next = Number.isNaN(parsed) ? null : parsed;
    }

    this.value.set(next);
    this.onChange(next);
  }

  protected handleBlur(): void {
    this.onTouched();
  }

  protected override applyValue(value: string | number | null): void {
    this.value.set(value);
  }
}
