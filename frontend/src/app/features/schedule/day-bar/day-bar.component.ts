import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { MinuteRange, PERIOD_DAY_END, Period, periodGaps, temperatureBand } from '../model/periods';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { GRID_MINUTES, clamp, snapToGrid } from '../model/time';

export type BarEdge = 'start' | 'end';

export interface BarEdgeMove {
  index: number;
  edge: BarEdge;
  minutes: number;
}

interface BarSegment {
  index: number;
  left: number;
  width: number;
  band: string;
  label: string;
  selected: boolean;
}

interface BarGap extends MinuteRange {
  left: number;
  width: number;
  label: string;
}

interface BarHandle {
  edge: BarEdge;
  minutes: number;
  left: number;
  label: string;
  text: string;
}

const PERCENT_PER_MINUTE = 100 / PERIOD_DAY_END;

// The 24-hour bar of the redesigned Schedule screen (README §24-hour bar, §Day bar editing). It only draws the periods
// of one day/group and reports what the user did; the page applies the edits (period-ops) and owns the undo history.
//   - tapping a period toggles its selection (`periodToggled`); a selected period shows two drag handles
//   - dragging a handle reports `edgeDragStarted`, then `edgeMoved` (15-minute steps) and `edgeDragEnded`
//   - the arrow keys on a handle report `edgeNudged` (one edit each)
//   - tapping a gap reports `gapTapped` with the tapped minute
@Component({
  selector: 'hw-day-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './day-bar.component.html',
  styleUrl: './day-bar.component.less',
})
export class DayBarComponent {
  private readonly _format = inject(ScheduleFormatService);
  private readonly _track = viewChild.required<ElementRef<HTMLElement>>('track');
  private _dragging: BarEdge | null = null;

  protected readonly s = inject(STRINGS).schedule;

  public readonly periods = input.required<readonly Period[]>();
  public readonly selectedIndex = input<number | null>(null);
  // Minutes since midnight of "now" when this bar shows today.
  public readonly nowMinutes = input<number | null>(null);
  public readonly editable = input<boolean>(true);

  public readonly periodToggled = output<number>();
  public readonly gapTapped = output<number>();
  public readonly edgeDragStarted = output<void>();
  public readonly edgeMoved = output<BarEdgeMove>();
  public readonly edgeDragEnded = output<void>();
  public readonly edgeNudged = output<BarEdgeMove>();

  protected readonly ticks = [
    '00',
    '06',
    '12',
    '18',
    '24',
  ];
  protected readonly nowLeft = computed(() => {
    const now = this.nowMinutes();
    return now === null ? null : now * PERCENT_PER_MINUTE;
  });
  protected readonly segments = computed<BarSegment[]>(() =>
    this.periods().map((period, index) => ({
      index,
      left: period.start * PERCENT_PER_MINUTE,
      width: (period.end - period.start) * PERCENT_PER_MINUTE,
      band: `var(--hw-band-${temperatureBand(period.target)})`,
      label: this.s.barPeriod(
        this._format.time(period.start),
        this._format.time(period.end),
        String(period.target),
      ),
      selected: this.selectedIndex() === index,
    })),
  );
  protected readonly gaps = computed<BarGap[]>(() =>
    periodGaps(this.periods()).map(gap => ({
      ...gap,
      left: gap.start * PERCENT_PER_MINUTE,
      width: (gap.end - gap.start) * PERCENT_PER_MINUTE,
      label: this.s.barGap(this._format.time(gap.start), this._format.time(gap.end)),
    })),
  );
  protected readonly handles = computed<BarHandle[]>(() => {
    const index = this.selectedIndex();
    const period = index === null ? undefined : this.periods()[index];
    if (period === undefined || !this.editable())
      return [];

    return [
      { edge: 'start' as const, minutes: period.start, label: this.s.handleStart },
      { edge: 'end' as const, minutes: period.end, label: this.s.handleEnd },
    ].map(handle => ({
      ...handle,
      left: handle.minutes * PERCENT_PER_MINUTE,
      text: this._format.time(handle.minutes),
    }));
  });

  protected toggle(index: number): void {
    this.periodToggled.emit(index);
  }

  protected tapGap(event: MouseEvent, gap: BarGap): void {
    // A keyboard activation has no pointer position: aim at the middle of the gap.
    const minute = event.detail === 0 && event.clientX === 0 ? (gap.start + gap.end) / 2 : this.minuteAt(event.clientX);
    this.gapTapped.emit(minute);
  }

  protected pointerDown(event: PointerEvent, handle: BarHandle): void {
    const target = event.currentTarget as HTMLElement;
    if (typeof target.setPointerCapture === 'function') {
      try {
        target.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events have no active pointer: the drag still works through the move events on the handle.
      }
    }

    this._dragging = handle.edge;
    this.edgeDragStarted.emit();
  }

  protected pointerMove(event: PointerEvent, handle: BarHandle): void {
    const index = this.selectedIndex();
    if (this._dragging !== handle.edge || index === null)
      return;

    this.edgeMoved.emit({ index, edge: handle.edge, minutes: this.minuteAt(event.clientX) });
  }

  protected pointerUp(): void {
    if (this._dragging === null)
      return;

    this._dragging = null;
    this.edgeDragEnded.emit();
  }

  protected keydown(event: KeyboardEvent, handle: BarHandle): void {
    const index = this.selectedIndex();
    let step = 0;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      step = GRID_MINUTES;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      step = -GRID_MINUTES;

    if (step === 0 || index === null)
      return;

    event.preventDefault();
    this.edgeNudged.emit({ index, edge: handle.edge, minutes: handle.minutes + step });
  }

  // The pointer's time on the track, snapped to the 15-minute grid.
  private minuteAt(clientX: number): number {
    const box = this._track().nativeElement.getBoundingClientRect();
    const fraction = box.width > 0 ? clamp((clientX - box.left) / box.width, 0, 1) : 0;
    return snapToGrid(fraction * PERIOD_DAY_END);
  }
}
