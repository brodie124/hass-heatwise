import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { ValueAccessorBase } from '../forms/value-accessor-base';
import { IconComponent } from '../icon/icon.component';

@Component({
  selector: 'hw-checkbox',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkbox.component.html',
  styleUrl: './checkbox.component.less',
})
export class CheckboxComponent extends ValueAccessorBase<boolean> {
  public readonly checked = model<boolean>(false);
  public readonly disabled = input<boolean>(false);
  public readonly ariaLabel = input<string | null>(null);

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());

  protected handleChange(event: Event): void {
    const next = (event.target as HTMLInputElement).checked;
    this.checked.set(next);
    this.onChange(next);
    this.onTouched();
  }

  protected override applyValue(value: boolean | null): void {
    this.checked.set(value === true);
  }
}
