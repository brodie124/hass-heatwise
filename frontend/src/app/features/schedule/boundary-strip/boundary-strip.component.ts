import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Target } from '../../../core/api/models/common';
import { ScheduleBlock } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import { temperatureScaleColor } from '../../../core/theme/temperature-scale';
import { IconComponent } from '../../../shared/ui';
import { BlockView, boundaryRange, daySplitPoints, nearestPoint, stepPoint, toBlockViews } from '../model/day-ops';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { DAY_MINUTES, GRID_MINUTES, clamp, snapToGrid } from '../model/time';

export interface BoundaryMove {
  // Index of the block whose start is the boundary (>= 1).
  index: number;
  minutes: number;
}

let nextStripId = 0;

const KEY_STEPS: Record<string, number> = {
  ArrowLeft: -GRID_MINUTES,
  ArrowDown: -GRID_MINUTES,
  ArrowRight: GRID_MINUTES,
  ArrowUp: GRID_MINUTES,
  PageDown: -60,
  PageUp: 60,
};

// The enlarged day strip of the day editor (S-03): blocks with a time axis and one slider per inner boundary.
//  - Pointer: drag a boundary; it snaps to the 15-minute grid and cannot cross a neighbour (09 SCH-3, SCH-4).
//  - Keyboard (IR-22): focus a boundary, arrow keys move it in 15-minute steps, Page Up/Down by 1 h, Home/End to the
//    nearest allowed time.
//  - Touch (IR-20): each boundary has an invisible 48 x 48 px hit area around a slim visible grip.
// Split control (issue 4, S-03 "Add block"): the control under the strip is named by the exact time it will split at
// ("Split at 14:30"). A marker on the strip shows that time while the pointer is over the control, a finger presses
// it, or the keyboard has focus on it. Pointer: the time follows the pointer, snapped to the grid and to a time that
// can take a boundary; a click or tap adds it. Keyboard: Left/Right (or Down/Up) move it one grid step, Page Up/Down
// one hour, Home/End to the first/last possible time, Enter or Space adds it; a live region announces every change.
// The strip owns no data: it reports `boundaryMoved` and the parent applies it to its draft (and gets
// `boundaryMoveStarted` first so one drag is one undo step). `editable=false` draws no handles (IR-13).
@Component({
  selector: 'hw-boundary-strip',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './boundary-strip.component.html',
  styleUrl: './boundary-strip.component.less',
})
export class BoundaryStripComponent {
  private readonly _format = inject(ScheduleFormatService);
  private readonly _track = viewChild<ElementRef<HTMLElement>>('track');
  private readonly _dragging = signal<number | null>(null);
  private readonly _focused = signal<number | null>(null);
  private readonly _splitAt = signal<number | null>(null);
  private readonly _splitHover = signal(false);
  private readonly _splitFocus = signal(false);
  private readonly _announcement = signal('');
  private _keyActivation = false;

  protected readonly s = inject(STRINGS).schedule;
  protected readonly splitHintId = `hw-split-hint-${nextStripId++}`;

  public readonly blocks = input.required<readonly ScheduleBlock[]>();
  public readonly min = input.required<number>();
  public readonly max = input.required<number>();
  public readonly editable = input<boolean>(false);
  // Block shown as selected (the open block sheet).
  public readonly selectedIndex = input<number | null>(null);
  public readonly nowMinutes = input<number | null>(null);
  public readonly minLabelMinutes = input<number>(15);

  public readonly boundaryMoveStarted = output<number>();
  public readonly boundaryMoved = output<BoundaryMove>();
  public readonly blockSelected = output<number>();
  // A tap on the add zone below the strip: a grid time inside a block (S-03 "Add block").
  public readonly addRequested = output<number>();

  protected readonly views = computed(() => toBlockViews(this.blocks()));
  protected readonly handles = computed(() =>
    this.views()
      .slice(1)
      .map((view, i) => ({ index: i + 1, view })),
  );
  protected readonly ticks = [
    0,
    6,
    12,
    18,
    24,
  ];
  protected readonly nowPercent = computed(() => {
    const now = this.nowMinutes();
    return now === null ? null : (now / DAY_MINUTES) * 100;
  });
  // Every grid time that can take a new boundary (empty when the day has 24 blocks).
  protected readonly splitPoints = computed(() => daySplitPoints(this.blocks()));
  // The time the split control will use: the chosen one snapped to a possible time; noon until one was chosen.
  protected readonly splitTime = computed<number | null>(() =>
    nearestPoint(this.splitPoints(), this._splitAt() ?? DAY_MINUTES / 2),
  );
  protected readonly splitLabel = computed(() => {
    const at = this.splitTime();
    return at === null ? this.s.splitFull : this.s.splitAtTime(this._format.time(at));
  });
  // The marker is drawn only while the control is in use (hover, press or keyboard focus).
  protected readonly splitMarker = computed(() => {
    const at = this.splitTime();
    return at !== null && (this._splitHover() || this._splitFocus())
      ? { percent: (at / DAY_MINUTES) * 100, text: this.splitLabel() }
      : null;
  });
  protected readonly announcement = this._announcement.asReadonly();
  // The split marker wins over a boundary's time readout; both show their time above the strip.
  protected readonly activeReadout = computed(() => {
    const marker = this.splitMarker();
    if (marker !== null)
      return { ...marker, split: true };

    const index = this._dragging() ?? this._focused();
    const view = index === null ? undefined : this.views()[index];
    if (view === undefined)
      return null;

    return { percent: (view.start / DAY_MINUTES) * 100, text: this._format.time(view.start), split: false };
  });

  protected colorOf(target: Target): string {
    return temperatureScaleColor(target, this.min(), this.max());
  }

  protected flexOf(view: BlockView): string {
    return `${view.end - view.start} 1 0px`;
  }

  protected labelOf(view: BlockView): string {
    return this._format.target(view.target);
  }

  protected showLabel(view: BlockView): boolean {
    return view.end - view.start >= this.minLabelMinutes();
  }

  protected blockAria(view: BlockView): string {
    return this.s.blockSummary(
      this._format.time(view.start),
      this._format.time(view.end),
      this._format.target(view.target),
      !view.respectPresence,
    );
  }

  protected sameAsNext(index: number): boolean {
    const views = this.views();
    return index + 1 < views.length && views[index].target === views[index + 1].target;
  }

  protected percentOf(minutes: number): number {
    return (minutes / DAY_MINUTES) * 100;
  }

  protected rangeOf(index: number): { min: number; max: number } {
    return boundaryRange(this.blocks(), index) ?? { min: 0, max: DAY_MINUTES };
  }

  protected timeText(minutes: number): string {
    return this._format.time(minutes);
  }

  protected handleLabel(index: number): string {
    return this.s.boundaryLabel(index, index + 1);
  }

  protected isDragging(index: number): boolean {
    return this._dragging() === index;
  }

  protected onPointerDown(event: PointerEvent, index: number): void {
    if (!this.editable() || event.button > 0)
      return;

    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture?.(event.pointerId);
    target.focus();
    this._dragging.set(index);
    this.boundaryMoveStarted.emit(index);
  }

  protected onPointerMove(event: PointerEvent, index: number): void {
    if (this._dragging() !== index)
      return;

    const minutes = this.minutesAt(event.clientX);
    if (minutes === null)
      return;

    const range = this.rangeOf(index);
    const next = clamp(snapToGrid(minutes), range.min, range.max);
    if (next !== this.views()[index].start)
      this.boundaryMoved.emit({ index, minutes: next });
  }

  protected onPointerEnd(index: number): void {
    if (this._dragging() === index)
      this._dragging.set(null);
  }

  protected onKeydown(event: KeyboardEvent, index: number): void {
    if (!this.editable())
      return;

    const view = this.views()[index];
    const range = this.rangeOf(index);
    let next: number;
    if (event.key === 'Home')
      next = range.min;
    else if (event.key === 'End')
      next = range.max;
    else if (event.key in KEY_STEPS)
      next = view.start + KEY_STEPS[event.key];
    else
      return;

    event.preventDefault();
    next = clamp(snapToGrid(next), range.min, range.max);
    if (next === view.start)
      return;

    this.boundaryMoveStarted.emit(index);
    this.boundaryMoved.emit({ index, minutes: next });
  }

  protected onFocus(index: number): void {
    this._focused.set(index);
  }

  protected onBlur(index: number): void {
    if (this._focused() === index)
      this._focused.set(null);
  }

  protected onSplitPointer(event: PointerEvent): void {
    if (!this.editable())
      return;

    this._keyActivation = false;
    const minutes = this.minutesAt(event.clientX);
    if (minutes !== null)
      this._splitAt.set(snapToGrid(minutes));

    this._splitHover.set(true);
  }

  protected onSplitPointerLeave(): void {
    this._splitHover.set(false);
  }

  protected onSplitFocus(event: FocusEvent): void {
    // Keyboard focus only: a mouse click leaves focus on the button but must not pin the marker.
    this._splitFocus.set((event.target as HTMLElement).matches(':focus-visible'));
  }

  protected onSplitBlur(): void {
    this._splitFocus.set(false);
    this._keyActivation = false;
  }

  protected onSplitKeydown(event: KeyboardEvent): void {
    if (!this.editable())
      return;

    if (event.key === 'Enter' || event.key === ' ') {
      this._keyActivation = true;
      return;
    }

    const points = this.splitPoints();
    const current = this.splitTime();
    if (current === null)
      return;

    let next: number | null;
    if (event.key === 'Home')
      next = points[0];
    else if (event.key === 'End')
      next = points[points.length - 1];
    else if (event.key === 'PageUp')
      next = nearestPoint(points, current + 60);
    else if (event.key === 'PageDown')
      next = nearestPoint(points, current - 60);
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      next = stepPoint(points, current, 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      next = stepPoint(points, current, -1);
    else
      return;

    event.preventDefault();
    this._splitFocus.set(true);
    if (next === null)
      return;

    this._splitAt.set(next);
    this._announcement.set(this.s.splitAtTime(this._format.time(next)));
  }

  protected onAddClick(event: MouseEvent): void {
    if (!this.editable())
      return;

    // Enter / Space add at the chosen time; a pointer click adds where it landed (the same time the marker showed).
    const fromKeyboard = this._keyActivation;
    this._keyActivation = false;
    let at = this.splitTime();
    if (!fromKeyboard) {
      const minutes = this.minutesAt(event.clientX);
      at = minutes === null ? null : nearestPoint(this.splitPoints(), snapToGrid(minutes));
    }

    if (at === null || at <= 0 || at >= DAY_MINUTES)
      return;

    this._splitAt.set(at);
    this.addRequested.emit(at);
    this._announcement.set(this.s.boundaryAdded(this._format.time(at)));
  }

  // Pointer x to minutes since midnight, relative to the strip. Null while the strip has no width (not laid out).
  private minutesAt(clientX: number): number | null {
    const rect = this._track()?.nativeElement.getBoundingClientRect();
    if (rect === undefined || rect.width <= 0)
      return null;

    return clamp(((clientX - rect.left) / rect.width) * DAY_MINUTES, 0, DAY_MINUTES);
  }
}
