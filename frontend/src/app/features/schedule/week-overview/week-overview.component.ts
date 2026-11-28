import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Weekday } from '../../../core/api/models/common';
import { ScheduleDays } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import { temperatureScaleColor } from '../../../core/theme/temperature-scale';
import { DayStripComponent } from '../day-strip/day-strip.component';
import { ScheduleFormatService } from '../model/schedule-format.service';

// Week overview (S-03): seven day strips, Mon-Sun starting on the locale's first weekday, a 0-6-12-18-24 axis and a
// colour legend. A "now" marker sits on today's strip (HA time, IR-16). Reusable: it only needs the days and the
// room's range, and reports which day was chosen.
@Component({
  selector: 'hw-week-overview',
  imports: [
    DayStripComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './week-overview.component.html',
  styleUrl: './week-overview.component.less',
})
export class WeekOverviewComponent {
  private readonly _format = inject(ScheduleFormatService);

  protected readonly s = inject(STRINGS).schedule;

  public readonly days = input.required<ScheduleDays>();
  public readonly min = input.required<number>();
  public readonly max = input.required<number>();
  // Today in HA time: the weekday and the minutes since midnight.
  public readonly today = input<Weekday | null>(null);
  public readonly nowMinutes = input<number | null>(null);
  // Days with a server violation get a warning icon and text.
  public readonly problemDays = input<readonly Weekday[]>([]);
  // False renders the strips as plain images (no navigation to the day editor).
  public readonly interactive = input<boolean>(true);

  public readonly daySelected = output<Weekday>();

  protected readonly order = computed(() => this._format.weekdays);
  protected readonly ticks = [
    0,
    6,
    12,
    18,
    24,
  ];
  protected readonly legendLow = computed(() => this._format.target(this.min()));
  protected readonly legendHigh = computed(() => this._format.target(this.max()));
  protected readonly legendGradient = computed(
    () => `linear-gradient(to right, ${temperatureScaleColor(this.min(), this.min(), this.max())}, `
      + `${temperatureScaleColor(this.max(), this.min(), this.max())})`,
  );

  protected shortLabel(day: Weekday): string {
    return this._format.dayShort(day);
  }

  protected longLabel(day: Weekday): string {
    return this._format.dayLong(day);
  }

  protected nowFor(day: Weekday): number | null {
    return this.today() === day ? this.nowMinutes() : null;
  }

  protected hasProblem(day: Weekday): boolean {
    return this.problemDays().includes(day);
  }
}
