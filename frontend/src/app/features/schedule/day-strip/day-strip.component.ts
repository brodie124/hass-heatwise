import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Target } from '../../../core/api/models/common';
import { ScheduleBlock } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import { temperatureScaleColor } from '../../../core/theme/temperature-scale';
import { IconComponent } from '../../../shared/ui';
import { BlockView, toBlockViews } from '../model/day-ops';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { DAY_MINUTES } from '../model/time';

// One read-only strip for one day (week overview, S-03): a bar from 00:00 to 24:00 whose segments are coloured on the
// cool-to-comfort scale and print their number (IR-23). With `interactive` the whole strip is one button that
// emits `selected` (opens the day editor); the segments are then decorative and the button carries a spoken summary.
// Reusable: a later package may embed it. Inputs are plain data; the strip never writes anything.
@Component({
  selector: 'hw-day-strip',
  imports: [
    IconComponent,
    NgTemplateOutlet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './day-strip.component.html',
  styleUrl: './day-strip.component.less',
})
export class DayStripComponent {
  private readonly _format = inject(ScheduleFormatService);

  protected readonly s = inject(STRINGS).schedule;

  // The day's blocks in wire form ("HH:MM" starts, 09 § Schedule model).
  public readonly blocks = input.required<readonly ScheduleBlock[]>();
  // Visible name of the day ("Mon") and the full name for assistive technology ("Monday").
  public readonly label = input.required<string>();
  public readonly fullLabel = input<string | null>(null);
  // The room's range for the colour scale (IR-05).
  public readonly min = input.required<number>();
  public readonly max = input.required<number>();
  // Minutes since midnight in HA time for the "now" marker; null on other days (S-03).
  public readonly nowMinutes = input<number | null>(null);
  public readonly interactive = input<boolean>(true);
  // A server violation sits on this day: an icon and a visible text, never colour alone (IR-23).
  public readonly hasProblem = input<boolean>(false);
  // Blocks shorter than this many minutes do not print their label (it would not fit); the day editor lists all.
  public readonly minLabelMinutes = input<number>(15);

  public readonly selected = output<void>();

  protected readonly views = computed(() => toBlockViews(this.blocks()));
  protected readonly summary = computed(() => {
    const parts = this.views().map(view =>
      this.s.blockSummary(
        this._format.time(view.start),
        this._format.time(view.end),
        this._format.target(view.target),
        !view.respectPresence,
      ),
    );
    return this.s.daySummary(this.fullLabel() ?? this.label(), parts.join('; '));
  });
  protected readonly buttonName = computed(() => this.s.dayStripName(this.label(), this.s.openDay(this.summary())));
  protected readonly nowPercent = computed(() => {
    const now = this.nowMinutes();
    return now === null ? null : (now / DAY_MINUTES) * 100;
  });

  protected colorOf(target: Target): string {
    return temperatureScaleColor(target, this.min(), this.max());
  }

  protected flexOf(view: BlockView): string {
    return `${view.end - view.start} 1 0px`;
  }

  protected showLabel(view: BlockView): boolean {
    return view.end - view.start >= this.minLabelMinutes();
  }

  protected labelOf(view: BlockView): string {
    return this._format.target(view.target);
  }

  protected sameAsNext(index: number): boolean {
    const views = this.views();
    return index + 1 < views.length && views[index].target === views[index + 1].target;
  }
}
