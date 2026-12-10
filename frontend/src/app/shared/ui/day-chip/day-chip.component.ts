import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';

// Day picker chip: a 48 px round button showing one letter (M T W T F S S). The selected one is `inverse`; a 4 px action
// dot marks today. The accessible name is the full day ("Monday", "Monday, today"); aria-pressed carries the selection.
// Handle the choice with (click) on the element.
@Component({
  selector: 'hw-day-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="chip"
      [class.selected]="selected()"
      [attr.aria-pressed]="selected()"
      [attr.aria-label]="name()"
    >
      <span aria-hidden="true">{{ letter() }}</span>
      <span
        class="dot"
        aria-hidden="true"
        [class.on]="today()"
      ></span>
    </button>
  `,
  styleUrl: './day-chip.component.less',
})
export class DayChipComponent {
  private readonly _strings = inject(STRINGS).kit;

  // One-letter label.
  public readonly letter = input.required<string>();
  // Full day name for the accessible name.
  public readonly day = input.required<string>();
  public readonly selected = input<boolean>(false);
  public readonly today = input<boolean>(false);

  protected readonly name = computed(() => this._strings.dayChipLabel(this.day(), this.today()));
}
