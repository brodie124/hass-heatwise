import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Weekday } from '../../../core/api/models/common';
import { SCHEDULE_SHEET_STRINGS } from '../../../core/strings/en/schedule-sheets';
import {
  ButtonComponent,
  CheckboxComponent,
  ChipComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  ListGroupComponent,
} from '../../../shared/ui';
import { COPY_SHORTCUTS, CopyShortcut, copyShortcutSelected } from '../model/period-ops';
import { ScheduleFormatService } from '../model/schedule-format.service';

export interface CopyDaysSheetData {
  // The day being copied.
  source: Weekday;
}

export const COPY_SHEET_TITLE_ID = 'hw-copy-sheet-title';

// "Copy <day> to…": three shortcut pills and all seven days as checkbox rows (the source day is ticked and greyed).
// Closes with the chosen days (never the source) or with nothing when dismissed. The page applies the copy.
@Component({
  selector: 'hw-copy-days-sheet',
  imports: [
    ButtonComponent,
    CheckboxComponent,
    ChipComponent,
    ListGroupComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './copy-days-sheet.component.html',
  styleUrl: './copy-days-sheet.component.less',
})
export class CopyDaysSheetComponent {
  private readonly _ref = inject<HwDialogRef<Weekday[], CopyDaysSheetComponent>>(HwDialogRef);
  private readonly _format = inject(ScheduleFormatService);
  private readonly _selected = signal<ReadonlySet<Weekday>>(new Set<Weekday>());

  protected readonly data = inject<CopyDaysSheetData>(HW_DIALOG_DATA);
  protected readonly s = SCHEDULE_SHEET_STRINGS;
  protected readonly titleId = COPY_SHEET_TITLE_ID;

  protected readonly days = this._format.weekdays;
  protected readonly title = computed(() => this.s.copyTitle(this._format.dayLong(this.data.source)));
  protected readonly chosen = computed(() =>
    this.days.filter(day => day !== this.data.source && this._selected().has(day)),
  );
  protected readonly buttonText = computed(() =>
    this.chosen().length === 0 ? this.s.copyChooseDays : this.s.copyToDays(this.chosen().length),
  );
  protected readonly shortcuts = COPY_SHORTCUTS.map(shortcut => ({
    shortcut,
    label: this.shortcutLabel(shortcut),
    selected: computed(() => copyShortcutSelected(shortcut, this.chosen(), this.data.source)),
  }));

  protected isSource(day: Weekday): boolean {
    return day === this.data.source;
  }

  protected isChecked(day: Weekday): boolean {
    return this.isSource(day) || this._selected().has(day);
  }

  protected dayName(day: Weekday): string {
    return this._format.dayLong(day);
  }

  protected toggle(day: Weekday): void {
    if (this.isSource(day))
      return;

    const next = new Set(this._selected());
    if (next.has(day))
      next.delete(day);
    else
      next.add(day);

    this._selected.set(next);
  }

  // A shortcut selects exactly its days (without the source day); pressing it again clears them.
  protected choose(shortcut: CopyShortcut): void {
    const members = shortcut.days.filter(day => day !== this.data.source);
    this._selected.set(copyShortcutSelected(shortcut, this.chosen(), this.data.source)
      ? new Set<Weekday>()
      : new Set<Weekday>(members));
  }

  protected cancel(): void {
    this._ref.close(undefined);
  }

  protected confirm(): void {
    const chosen = this.chosen();
    if (chosen.length > 0)
      this._ref.close(chosen);
  }

  private shortcutLabel(shortcut: CopyShortcut): string {
    switch (shortcut.id) {
      case 'weekdays':
        return this.s.copyWeekdays;
      case 'weekend':
        return this.s.copyWeekend;
      default:
        return this.s.copyAllDays;
    }
  }
}
