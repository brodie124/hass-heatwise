import { ChangeDetectionStrategy, Component, ElementRef, computed, input, model, output, viewChildren } from '@angular/core';
import { ValueAccessorBase } from '../forms/value-accessor-base';
import { IconComponent } from '../icon/icon.component';
import { OptionValue, SegmentOption } from '../ui-types';

// Radio-group semantics: one tab stop, arrow keys move the selection (Home/End jump), each segment shows text.
@Component({
  selector: 'hw-segmented-control',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './segmented-control.component.html',
  styleUrl: './segmented-control.component.less',
})
export class SegmentedControlComponent extends ValueAccessorBase<OptionValue> {
  private readonly _segments = viewChildren<ElementRef<HTMLButtonElement>>('segment');

  public readonly options = input.required<SegmentOption[]>();
  // Accessible name of the group (or reference one with `labelledBy`).
  public readonly label = input<string | null>(null);
  public readonly labelledBy = input<string | null>(null);
  public readonly disabled = input<boolean>(false);
  // primary: a global state (Home / Away / Off), selected thumb is the inverse colour.
  // secondary: a filter or choice (Weekdays / Weekend), selected thumb is `selected` with primary text.
  public readonly variant = input<'primary' | 'secondary'>('primary');
  // 13 pt caption under the control saying where the state came from ("Set manually"), with an optional text action.
  public readonly caption = input<string | null>(null);
  public readonly captionAction = input<string | null>(null);
  public readonly captionActionClick = output<void>();

  public readonly value = model<OptionValue>(null);

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());
  protected readonly tabbableIndex = computed(() => {
    const options = this.options();
    const selected = options.findIndex(option => option.value === this.value() && !option.disabled);
    return selected >= 0 ? selected : options.findIndex(option => !option.disabled);
  });

  protected select(option: SegmentOption): void {
    if (option.disabled || this.isDisabled() || option.value === this.value())
      return;

    this.value.set(option.value);
    this.onChange(option.value);
    this.onTouched();
  }

  protected handleKeydown(event: KeyboardEvent, index: number): void {
    if (this.isDisabled())
      return;

    const target = this.targetIndex(event.key, index);
    if (target === null)
      return;

    event.preventDefault();
    this.select(this.options()[target]);
    this._segments()[target]?.nativeElement.focus();
  }

  protected override applyValue(value: OptionValue): void {
    this.value.set(value);
  }

  private targetIndex(key: string, from: number): number | null {
    const options = this.options();
    const enabled = options.map((option, i) => (option.disabled ? -1 : i)).filter(i => i >= 0);
    const position = enabled.indexOf(from);
    if (enabled.length === 0 || position < 0)
      return null;

    switch (key) {
      case 'ArrowRight':
      case 'ArrowDown':
        return enabled[(position + 1) % enabled.length];
      case 'ArrowLeft':
      case 'ArrowUp':
        return enabled[(position - 1 + enabled.length) % enabled.length];
      case 'Home':
        return enabled[0];
      case 'End':
        return enabled[enabled.length - 1];
      default:
        return null;
    }
  }
}
