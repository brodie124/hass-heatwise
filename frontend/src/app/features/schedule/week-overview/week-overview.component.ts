import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Weekday } from '../../../core/api/models/common';
import { ScheduleDays } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import { ListGroupComponent } from '../../../shared/ui';
import { Period, blocksToPeriods, temperatureBand } from '../model/periods';
import { RepeatGroup, RepeatType } from '../model/repeat';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { weekBands, weekFlags } from '../model/week-flags';

interface WeekSegment {
  left: number;
  width: number;
  band: string;
}

interface WeekRow {
  day: Weekday;
  label: string;
  today: boolean;
  inGroup: boolean;
  flag: string | null;
  segments: WeekSegment[];
  aria: string;
}

const PERCENT_PER_MINUTE = 100 / 1440;

// "This week" (README §Week overview): a 44 px row per day with the day label (bold for today), a 10 px mini bar in the
// band colours and an amber flag (No heating / Differs / a server problem). Rows of the group being edited are raised;
// tapping a row opens that day (or its group). A legend of the bands in use sits under the card.
@Component({
  selector: 'hw-week-overview',
  imports: [
    ListGroupComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './week-overview.component.html',
  styleUrl: './week-overview.component.less',
})
export class WeekOverviewComponent {
  private readonly _format = inject(ScheduleFormatService);

  protected readonly s = inject(STRINGS).schedule;

  public readonly days = input.required<ScheduleDays>();
  public readonly repeat = input.required<RepeatType>();
  // The group being edited: its rows are raised.
  public readonly group = input.required<RepeatGroup>();
  // Today in HA time.
  public readonly today = input<Weekday | null>(null);
  // Days with a server violation get a flag.
  public readonly problemDays = input<readonly Weekday[]>([]);

  public readonly daySelected = output<Weekday>();

  protected readonly rows = computed<WeekRow[]>(() => {
    const days = this.days();
    const flags = weekFlags(days, this.repeat());
    return this._format.weekdays.map(day => {
      const periods = blocksToPeriods(days[day]);
      const flag = this.problemDays().includes(day)
        ? this.s.weekProblem
        : flags[day].noHeating
          ? this.s.weekNoHeating
          : flags[day].differs
            ? this.s.weekDiffers
            : null;
      return {
        day,
        label: this._format.dayShort(day),
        today: this.today() === day,
        inGroup: this.group().days.includes(day),
        flag,
        segments: periods.map(period => ({
          left: period.start * PERCENT_PER_MINUTE,
          width: (period.end - period.start) * PERCENT_PER_MINUTE,
          band: `var(--hw-band-${temperatureBand(period.target)})`,
        })),
        aria: this.s.weekRow(this._format.dayShort(day), this._format.dayLong(day), this.summary(periods), flag),
      };
    });
  });
  protected readonly legend = computed(() =>
    weekBands(this.days()).map(band => ({ band, label: this.s.bandNames[band as 'frost' | 'eco' | 'comfort' | 'warm'] })),
  );

  private summary(periods: readonly Period[]): string {
    return periods.length === 0
      ? this.s.weekNone
      : periods
        .map(period =>
          this.s.weekPeriod(this._format.time(period.start), this._format.time(period.end), String(period.target)),
        )
        .join(', ');
  }
}
