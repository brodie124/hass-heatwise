import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { ValueAccessorBase } from '../forms/value-accessor-base';

// iOS-style switch (role="switch", 51x31). The whole button is the control: the projected label, an optional state word
// and the track. With `row` it is drawn as a list row (50 px, inset 16, divider above when not first) for hw-list-group.
// The knob moves and the track changes colour; set `showState` to also spell out On/Off (IR-23).
@Component({
  selector: 'hw-toggle',
  host: {
    '[class.row]': 'row()',
  },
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
  public readonly showState = input<boolean>(false);
  public readonly row = input<boolean>(false);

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
