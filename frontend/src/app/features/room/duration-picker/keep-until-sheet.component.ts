import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { OverrideEnd } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  SliderTick,
  SteppedSliderComponent,
} from '../../../shared/ui';
import { formatDuration, formatWhen24 } from '../room-format';
import {
  MAX_STOP_INDEX,
  NEXT_STOP_INDEX,
  RESUME_STOP_INDEX,
  STOP_POSITIONS,
  TIMED_STOPS_MIN,
  endToIndex,
  indexToEnd,
} from './duration-stops';

export interface KeepUntilSheetData {
  title: string;
  titleId: string;
  choice: OverrideEnd;
  // When the schedule next changes (ISO), shown at the "Next schedule change" stop; null when unknown.
  nextChangeAt: string | null;
  timeZone: string | null;
  // The current time (epoch ms), the start of every timed stop.
  now: number;
}

// The action sheet of the Room screen: one slider from 5 min to 12 h, then "Next schedule change", then "I change it".
// The readout above it names the length and the clock time it ends at. Apply closes with the chosen end; Cancel, the
// scrim, Escape and Back close without one.
@Component({
  selector: 'hw-keep-until-sheet',
  imports: [
    ButtonComponent,
    SteppedSliderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './keep-until-sheet.component.html',
  styleUrl: './keep-until-sheet.component.less',
})
export class KeepUntilSheetComponent {
  private readonly _ref = inject<HwDialogRef<OverrideEnd | undefined>>(HwDialogRef);

  protected readonly data = inject<KeepUntilSheetData>(HW_DIALOG_DATA);
  protected readonly s = inject(STRINGS);
  protected readonly maxIndex = MAX_STOP_INDEX;
  protected readonly positions = STOP_POSITIONS;
  protected readonly index = signal(endToIndex(this.data.choice));
  protected readonly ticks: SliderTick[] = [
    { index: TIMED_STOPS_MIN.indexOf(60), label: this.s.room.endTickHour(1) },
    { index: TIMED_STOPS_MIN.indexOf(180), label: this.s.room.endTickHour(3) },
    { index: TIMED_STOPS_MIN.indexOf(360), label: this.s.room.endTickHour(6) },
    { index: TIMED_STOPS_MIN.indexOf(720), label: this.s.room.endTickHour(12) },
    { index: NEXT_STOP_INDEX, label: this.s.room.endTickNext },
    { index: RESUME_STOP_INDEX, label: this.s.room.endTickResume },
  ];

  // A small caption line above the main line; the box is always two lines high, so the sheet keeps its height.
  // `spoken` is the slider's value text, in words a screen reader reads well.
  protected readonly readout = computed<{ caption: string | null; main: string; spoken: string }>(() => {
    const index = this.index();
    const { nextChangeAt, now, timeZone } = this.data;
    if (index >= RESUME_STOP_INDEX) {
      const main = this.s.room.keepIChange;
      return { caption: null, main, spoken: main };
    }

    if (index >= NEXT_STOP_INDEX) {
      const main = this.s.room.keepNext;
      if (nextChangeAt === null)
        return { caption: null, main, spoken: main };

      const time = formatWhen24(nextChangeAt, now, timeZone);
      return { caption: this.s.room.endReadoutUntil(time), main, spoken: `${main}, ${time}` };
    }

    const minutes = TIMED_STOPS_MIN[index];
    const endsAt = formatWhen24(new Date(now + minutes * 60_000).toISOString(), now, timeZone);
    const caption = this.s.room.endReadoutUntil(endsAt);
    const main = formatDuration(minutes, this.s);
    return { caption, main, spoken: `${main}, ${caption}` };
  });

  protected apply(): void {
    this._ref.close(indexToEnd(this.index()));
  }

  protected cancel(): void {
    this._ref.close(undefined);
  }
}
