import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { OverrideEnd } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import { BottomSheetService, ListRowComponent } from '../../../shared/ui';
import { formatDuration, formatWhen24 } from '../room-format';
import { normalizeEnd } from './end-choice';
import { KeepUntilSheetComponent, KeepUntilSheetData } from './keep-until-sheet.component';
import { optionOf } from './keep-until';

let nextSheetId = 0;

// "Keep this until" (Room.html): a menu row (put it in a hw-list-group) whose value is the current end ("Next change", "For 2 hours", "I change
// it", "For 2 h 30 min"). It opens the action sheet and only reports a chosen end; the page decides whether to omit
// `end` (room default) or send it, and re-sends the current target when an override is active.
@Component({
  selector: 'hw-duration-picker',
  imports: [
    ListRowComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <hw-list-row
      kind="menu"
      [text]="s.room.keepUntil"
      [value]="valueLabel()"
      [interactive]="true"
      [disabled]="disabled()"
      (click)="openAsync()"
    />
  `,
  styles: `
    :host {
      display: block;
    }
  `,
})
export class DurationPickerComponent {
  private readonly _sheets = inject(BottomSheetService);
  private readonly _open = signal(false);

  protected readonly s = inject(STRINGS);

  // The end the row stands for; the sheet starts here.
  public readonly choice = input.required<OverrideEnd>();
  // The target the sheet's title names ("Keep 22.0° until"), already formatted ("Off" for Off).
  public readonly targetText = input.required<string>();
  public readonly disabled = input<boolean>(false);
  // When the schedule next changes (ISO), shown on the "Next schedule change" item.
  public readonly nextChangeAt = input<string | null>(null);
  public readonly timeZone = input<string | null>(null);
  // The current time, for the clock times of the timed choices.
  public readonly now = input.required<number>();

  public readonly choiceChange = output<OverrideEnd>();

  protected readonly valueLabel = computed(() => {
    const end = this.choice();
    switch (optionOf(end)) {
      case 'next':
        return this.s.room.keepRowNext;
      case 'ever':
        return this.s.room.keepIChange;
      case 'hour':
        return this.s.room.keepOneHour;
      case 'two_hours':
        return this.s.room.keepTwoHours;
      case 'custom':
        return this.s.room.keepRowFor(formatDuration(end.duration_min ?? 0, this.s));
    }
  });

  protected async openAsync(): Promise<void> {
    if (this.disabled() || this._open())
      return;

    this._open.set(true);
    try {
      const titleId = `hw-keep-until-title-${nextSheetId++}`;
      const zone = this.timeZone();
      const now = this.now();
      const at = (minutes: number): string => formatWhen24(new Date(now + minutes * 60_000).toISOString(), now, zone);
      const next = this.nextChangeAt();
      const ref = this._sheets.open<KeepUntilSheetComponent, OverrideEnd | undefined, KeepUntilSheetData>(
        KeepUntilSheetComponent,
        {
          data: {
            title: this.s.room.keepTitle(this.targetText()),
            titleId,
            choice: this.choice(),
            details: {
              next: next === null ? '' : formatWhen24(next, now, zone),
              hour: at(60),
              two_hours: at(120),
            },
            formatDuration: minutes => formatDuration(minutes, this.s),
          },
          ariaLabelledBy: titleId,
          panelClass: 'hw-action-sheet-pane',
          // The rows are list rows (no radio role or .item class): the first tabbable takes the focus (WCAG 2.4.3).
          autoFocus: 'first-tabbable',
        },
      );
      const result = await this._sheets.closedAsync(ref);
      if (result !== undefined)
        this.choiceChange.emit(normalizeEnd(result));
    } finally {
      this._open.set(false);
    }
  }
}
