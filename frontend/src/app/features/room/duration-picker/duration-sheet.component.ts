import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { OverrideEnd } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  SheetHeaderComponent,
  SliderTick,
  SteppedSliderComponent,
} from '../../../shared/ui';
import { formatDuration } from '../room-format';
import { formatReadoutTime } from './duration-readout';
import {
  DIVIDER_POSITION,
  MAX_STOP_INDEX,
  NEXT_STOP_INDEX,
  RESUME_STOP_INDEX,
  STOP_POSITIONS,
  TIMED_STOPS_MIN,
  endToIndex,
  indexToEnd,
} from './duration-stops';

export interface DurationSheetData {
  choice: OverrideEnd;
  // When the schedule next changes (ISO), shown at the "Until next schedule change" stop.
  nextChangeAt?: string | null;
  timeZone?: string | null;
}

// IR-26 sheet: one slider from 5 min to 12 h, then "Until next schedule change", then "Until I resume". The user
// picks a draft and applies it; Escape, backdrop and Back (NAV-08) close it without a change.
@Component({
  selector: 'hw-duration-sheet',
  imports: [
    ButtonComponent,
    SheetHeaderComponent,
    SteppedSliderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './duration-sheet.component.html',
  styleUrl: './duration-sheet.component.less',
})
export class DurationSheetComponent {
  private readonly _ref = inject<HwDialogRef<OverrideEnd>>(HwDialogRef);
  private readonly _data = inject<DurationSheetData>(HW_DIALOG_DATA);
  private readonly _openedAt = Date.now();

  protected readonly s = inject(STRINGS);

  protected readonly maxIndex = MAX_STOP_INDEX;
  protected readonly positions = STOP_POSITIONS;
  protected readonly index = signal(endToIndex(this._data.choice));
  protected readonly ticks: SliderTick[] = [
    { index: TIMED_STOPS_MIN.indexOf(60), label: this.s.room.endTickHour(1) },
    { index: TIMED_STOPS_MIN.indexOf(180), label: this.s.room.endTickHour(3) },
    { index: TIMED_STOPS_MIN.indexOf(360), label: this.s.room.endTickHour(6) },
    { index: TIMED_STOPS_MIN.indexOf(720), label: this.s.room.endTickHour(12) },
    { index: 0, fraction: DIVIDER_POSITION, label: null },
    { index: NEXT_STOP_INDEX, label: this.s.room.endTickNext },
    { index: RESUME_STOP_INDEX, label: this.s.room.endTickResume, align: 'end' },
  ];

  // Up to two lines; the box is always two lines high, so the sheet keeps its height.
  protected readonly readout = computed<{ main: string; sub: string | null }>(() => {
    const index = this.index();
    const zone = this._data.timeZone ?? null;
    if (index >= RESUME_STOP_INDEX)
      return { main: this.s.room.endReadoutResume, sub: null };

    if (index >= NEXT_STOP_INDEX) {
      const at = this._data.nextChangeAt ?? null;
      return {
        main: this.s.room.endReadoutNext,
        sub: at === null ? null : formatReadoutTime(at, this._openedAt, zone),
      };
    }

    const minutes = TIMED_STOPS_MIN[index];
    const endsAt = new Date(this._openedAt + minutes * 60_000).toISOString();
    return {
      main: formatDuration(minutes, this.s),
      sub: this.s.room.endReadoutEnds(formatReadoutTime(endsAt, this._openedAt, zone)),
    };
  });
  // The slider's value text: the same words on one line.
  protected readonly readoutText = computed(() => {
    const { main, sub } = this.readout();
    return sub === null ? main : `${main}, ${sub}`;
  });

  protected apply(): void {
    this._ref.close(indexToEnd(this.index()));
  }
}
