import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { OverrideEnd } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import { BottomSheetService, ChipComponent, IconComponent } from '../../../shared/ui';
import { DurationSheetComponent, DurationSheetData } from './duration-sheet.component';
import { normalizeEnd } from './end-choice';

// IR-26: the "ends" chip under the dial, for example "Until 22:00 ▾". It only reports a chosen end; the page decides
// whether to omit `end` (room default) or send it, and re-sends the current target when an override is active.
@Component({
  selector: 'hw-duration-picker',
  imports: [
    ChipComponent,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <hw-chip
      class="chip"
      [interactive]="true"
      [disabled]="disabled()"
      (click)="openAsync()"
    >
      {{ label() }}
      <hw-icon name="chevron-down" />
    </hw-chip>
  `,
  styles: `
    :host {
      display: inline-block;
    }
  `,
})
export class DurationPickerComponent {
  private readonly _sheets = inject(BottomSheetService);
  private readonly _open = signal(false);

  protected readonly s = inject(STRINGS);

  // Text of the chip, from the page (it knows the end times and the room policy).
  public readonly label = input.required<string>();
  // The end the chip stands for; the sheet starts here.
  public readonly choice = input.required<OverrideEnd>();
  public readonly disabled = input<boolean>(false);
  // Shown at the slider's "Until next schedule change" stop.
  public readonly nextChangeAt = input<string | null>(null);
  public readonly timeZone = input<string | null>(null);

  public readonly choiceChange = output<OverrideEnd>();

  protected async openAsync(): Promise<void> {
    if (this.disabled() || this._open())
      return;

    this._open.set(true);
    try {
      const ref = this._sheets.open<DurationSheetComponent, OverrideEnd, DurationSheetData>(DurationSheetComponent, {
        data: { choice: this.choice(), nextChangeAt: this.nextChangeAt(), timeZone: this.timeZone() },
        ariaLabel: this.s.room.endSheetTitle,
      });
      const result = await this._sheets.closedAsync(ref);
      if (result !== undefined)
        this.choiceChange.emit(normalizeEnd(result));
    } finally {
      this._open.set(false);
    }
  }
}
