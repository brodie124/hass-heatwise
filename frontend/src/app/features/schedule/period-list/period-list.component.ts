import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { IconComponent } from '../../../shared/ui';
import { Period, formatDuration, temperatureBand } from '../model/periods';
import { ScheduleFormatService } from '../model/schedule-format.service';

interface PeriodRow {
  index: number;
  range: string;
  duration: string;
  temperature: string;
  band: string;
  homeOnly: boolean;
  label: string;
}

// The rows of the periods list (README §Two-line period row): 56 tall, a 10 px band dot, "07:30 – 22:00" with the
// duration and an optional house + "When home" underneath, the temperature in headline weight and a chevron. They sit
// inside the page's `hw-list-group`, next to the Add and Copy action rows, and look like the kit's grouped rows.
@Component({
  selector: 'hw-period-list',
  imports: [
    IconComponent,
    NgTemplateOutlet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './period-list.component.html',
  styleUrl: './period-list.component.less',
})
export class PeriodListComponent {
  private readonly _format = inject(ScheduleFormatService);

  protected readonly s = inject(STRINGS).schedule;

  public readonly periods = input.required<readonly Period[]>();
  // False (read-only mode) renders plain rows instead of buttons.
  public readonly interactive = input<boolean>(true);

  public readonly periodSelected = output<number>();

  protected readonly rows = computed<PeriodRow[]>(() =>
    this.periods().map((period, index) => {
      const start = this._format.time(period.start);
      const end = this._format.time(period.end);
      const temperature = period.target.toFixed(1);
      return {
        index,
        range: this.s.periodRange(start, end),
        duration: formatDuration(period.end - period.start),
        temperature: `${temperature}°`,
        band: `var(--hw-band-${temperatureBand(period.target)})`,
        homeOnly: period.respectPresence,
        label: this.s.periodRow(start, end, String(period.target), period.respectPresence),
      };
    }),
  );
}
