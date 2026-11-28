import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Weekday } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  CheckboxComponent,
  ChipComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  SheetActionBarComponent,
  SheetHeaderComponent,
} from '../../../shared/ui';
import { ScheduleFormatService } from '../model/schedule-format.service';

export interface CopyDaysSheetData {
  // The day being copied.
  source: Weekday;
}

export const COPY_SHEET_TITLE_ID = 'hw-copy-sheet-title';

const WEEKDAYS_GROUP: readonly Weekday[] = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
];
const WEEKEND_GROUP: readonly Weekday[] = [
  'sat',
  'sun',
];

// "Copy to…" (S-03): a day picker with the shortcuts Weekdays, Weekend and All days. Closes with the chosen days (the
// source day is never offered) or with nothing when dismissed. The page applies the copy to its draft.
@Component({
  selector: 'hw-copy-days-sheet',
  imports: [
    ButtonComponent,
    CheckboxComponent,
    ChipComponent,
    SheetActionBarComponent,
    SheetHeaderComponent,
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
  protected readonly s = inject(STRINGS).schedule;
  protected readonly titleId = COPY_SHEET_TITLE_ID;

  protected readonly days = computed(() => this._format.weekdays.filter(day => day !== this.data.source));
  protected readonly title = computed(() => this.s.copyTitle(this._format.dayLong(this.data.source)));
  protected readonly selectedCount = computed(() => this._selected().size);
  protected readonly weekdaysPressed = computed(() => this.groupPressed(WEEKDAYS_GROUP));
  protected readonly weekendPressed = computed(() => this.groupPressed(WEEKEND_GROUP));
  protected readonly allPressed = computed(() => this.days().every(day => this._selected().has(day)));

  protected isSelected(day: Weekday): boolean {
    return this._selected().has(day);
  }

  protected dayName(day: Weekday): string {
    return this._format.dayLong(day);
  }

  protected toggle(day: Weekday, checked: boolean): void {
    const next = new Set(this._selected());
    if (checked)
      next.add(day);
    else
      next.delete(day);

    this._selected.set(next);
  }

  protected chooseWeekdays(): void {
    this.chooseGroup(WEEKDAYS_GROUP);
  }

  protected chooseWeekend(): void {
    this.chooseGroup(WEEKEND_GROUP);
  }

  protected chooseAll(): void {
    this.chooseGroup(this.days());
  }

  protected confirm(): void {
    const chosen = this.days().filter(day => this._selected().has(day));
    if (chosen.length > 0)
      this._ref.close(chosen);
  }

  // A shortcut selects exactly its days (without the source day); pressing it again clears them.
  private chooseGroup(group: readonly Weekday[]): void {
    const members = group.filter(day => day !== this.data.source);
    const all = members.every(day => this._selected().has(day));
    this._selected.set(all ? new Set<Weekday>() : new Set<Weekday>(members));
  }

  private groupPressed(group: readonly Weekday[]): boolean {
    const members = group.filter(day => day !== this.data.source);
    const selected = this._selected();
    return members.length > 0 && selected.size === members.length && members.every(day => selected.has(day));
  }
}
