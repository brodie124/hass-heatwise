import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { ValueAccessorBase } from '../forms/value-accessor-base';
import { IconComponent } from '../icon/icon.component';

// Switch (role="switch"). The label is the projected content; the knob also shows a check mark when on, and the
// state is spelled out as text, so the state is never colour alone (IR-23).
@Component({
  selector: 'hw-toggle',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './toggle.component.html',
  styleUrl: './toggle.component.less',
})
export class ToggleComponent extends ValueAccessorBase<boolean> {
  protected readonly strings = inject(STRINGS).kit;

  public readonly checked = model<boolean>(false);
  public readonly disabled = input<boolean>(false);
  // Use when there is no projected label.
  public readonly ariaLabel = input<string | null>(null);
  public readonly showState = input<boolean>(true);

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());

  protected toggle(): void {
    const next = !this.checked();
    this.checked.set(next);
    this.onChange(next);
    this.onTouched();
  }

  protected override applyValue(value: boolean | null): void {
    this.checked.set(value === true);
  }
}
