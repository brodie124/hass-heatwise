import {
  ChangeDetectionStrategy,
  Component,
  Signal,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { SCHEDULE_SHEET_STRINGS } from '../../../core/strings/en/schedule-sheets';
import {
  ButtonComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  IconButtonComponent,
  IconComponent,
  ListGroupComponent,
  ListRowComponent,
  SheetHeaderComponent,
  ToggleComponent,
} from '../../../shared/ui';
import {
  PeriodEdit,
  defaultSplitAt,
  deletePeriod,
  mergeWithNext,
  mergeWithPrevious,
  mergedRange,
  moveEnd,
  moveStart,
  periodBounds,
  setRespectPresence,
  setTarget,
  splitPeriod,
  splitPoints,
} from '../model/period-ops';
import { Period, TemperatureBand, temperatureBand } from '../model/periods';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { GRID_MINUTES, TARGET_STEP, clamp } from '../model/time';

// SHEET CONTRACT with the Schedule page: the sheet reads the live periods and selection and runs every edit through
// `apply`, which the page binds to the day (or the whole Repeat group), the undo history and the selection.
export interface BlockSheetData {
  // Live periods of the day/group being edited (what the page shows), and the selected index.
  periods?: Signal<readonly Period[]>;
  // @deprecated The old page passes a plain number (and `draft`/`day`); p5 passes the Signal. Remove the number
  // (and the two legacy fields below) once the redesigned Schedule page is merged.
  index: Signal<number | null> | number;
  // Applies one edit (a period-op bound to the current periods) to the day or whole group: the page runs
  // editGroup(...), pushes undo history, updates periods/index. Returns false for a no-op.
  apply?: (edit: (periods: readonly Period[]) => PeriodEdit | null) => boolean;
  // Room range (IR-05) and display unit ("°C"/"°F"); presence option hidden when presenceEnabled is false.
  min: number;
  max: number;
  unit: string;
  presenceEnabled?: boolean;
  awayTemp?: number | null;
  readOnly?: boolean;
  // @deprecated Old page call site only; ignored by the sheet. Remove with the page's old call.
  draft?: unknown;
  // @deprecated See `draft`.
  day?: unknown;
}

// Close result: 'deleted' when the user deleted the period (the page then shows the "Period deleted" toast with Undo);
// undefined otherwise (Done / scrim / Back).
export type BlockSheetResult = 'deleted' | undefined;

export const BLOCK_SHEET_TITLE_ID = 'hw-block-sheet-title';

const BAND_COLOURS: Record<TemperatureBand, string> = {
  frost: 'var(--hw-band-frost)',
  eco: 'var(--hw-band-eco)',
  comfort: 'var(--hw-band-comfort)',
  warm: 'var(--hw-band-warm)',
  off: 'var(--hw-text-primary)',
};

// The Period edit sheet (S-03, NAV-08: opened through BottomSheetService, so Back closes it). Edits apply live, there is
// no Cancel; Done closes. Off is the gap between periods, so there is no Off toggle any more.
@Component({
  selector: 'hw-block-sheet',
  imports: [
    ButtonComponent,
    IconButtonComponent,
    IconComponent,
    ListGroupComponent,
    ListRowComponent,
    SheetHeaderComponent,
    ToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './block-sheet.component.html',
  styleUrl: './block-sheet.component.less',
})
export class BlockSheetComponent {
  private readonly _ref = inject<HwDialogRef<BlockSheetResult, BlockSheetComponent>>(HwDialogRef);
  private readonly _format = inject(ScheduleFormatService);
  private readonly _chosenSplit = signal<number | null>(null);
  private readonly _numbers = new Intl.NumberFormat(this._format.locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

  protected readonly data = inject<BlockSheetData>(HW_DIALOG_DATA);
  protected readonly s = SCHEDULE_SHEET_STRINGS;
  protected readonly titleId = BLOCK_SHEET_TITLE_ID;
  protected readonly readOnly = this.data.readOnly === true;

  private readonly _periods: Signal<readonly Period[]> = this.data.periods ?? signal<readonly Period[]>([]);
  private readonly _index: Signal<number | null> = typeof this.data.index === 'number'
    ? signal(this.data.index)
    : this.data.index;

  protected readonly period = computed<Period | null>(() => {
    const index = this._index();
    return index === null ? null : (this._periods()[index] ?? null);
  });
  protected readonly title = computed(() => {
    const period = this.period();
    return period === null ? '' : this.s.periodTitle(this._format.time(period.start), this._format.time(period.end));
  });

  protected readonly targetText = computed(() => this.degrees(this.period()?.target ?? 0));
  protected readonly band = computed(() => temperatureBand(this.period()?.target ?? 0));
  protected readonly bandColour = computed(() => BAND_COLOURS[this.band()]);
  protected readonly bandName = computed(() => {
    switch (this.band()) {
      case 'frost':
        return this.s.bandFrost;
      case 'eco':
        return this.s.bandEco;
      case 'comfort':
        return this.s.bandComfort;
      default:
        return this.s.bandWarm;
    }
  });
  protected readonly canLower = computed(() => !this.readOnly && (this.period()?.target ?? 0) > this.data.min);
  protected readonly canRaise = computed(() => !this.readOnly && (this.period()?.target ?? 0) < this.data.max);

  protected readonly startText = computed(() => this._format.time(this.period()?.start ?? 0));
  protected readonly endText = computed(() => this._format.time(this.period()?.end ?? 0));
  protected readonly startLabel = computed(() => this.s.timeValue(this.s.starts, this.startText()));
  protected readonly endLabel = computed(() => this.s.timeValue(this.s.ends, this.endText()));
  private readonly _bounds = computed(() => {
    const index = this._index();
    return index === null ? null : periodBounds(this._periods(), index);
  });
  protected readonly canStartEarlier = computed(() => this.canMove(this.period()?.start, this._bounds()?.startMin, -1));
  protected readonly canStartLater = computed(() => this.canMove(this.period()?.start, this._bounds()?.startMax, 1));
  protected readonly canEndEarlier = computed(() => this.canMove(this.period()?.end, this._bounds()?.endMin, -1));
  protected readonly canEndLater = computed(() => this.canMove(this.period()?.end, this._bounds()?.endMax, 1));

  protected readonly showPresence = computed(() => this.data.presenceEnabled !== false);
  protected readonly respectPresence = computed(() => this.period()?.respectPresence !== false);
  protected readonly presenceCaption = computed(() => {
    if (!this.respectPresence())
      return this.s.presenceOffCaption(this.targetText());

    const away = this.data.awayTemp;
    return this.s.presenceOnCaption(
      this.targetText(),
      typeof away === 'number' ? this.degrees(away) : null,
    );
  });

  private readonly _splitPoints = computed(() => {
    const index = this._index();
    return index === null ? [] : splitPoints(this._periods(), index);
  });
  protected readonly splitAt = computed<number | null>(() => {
    const chosen = this._chosenSplit();
    if (chosen !== null && this._splitPoints().includes(chosen))
      return chosen;

    const index = this._index();
    return index === null ? null : defaultSplitAt(this._periods(), index);
  });
  protected readonly canSplit = computed(() => !this.readOnly && this.splitAt() !== null);
  protected readonly splitText = computed(() => {
    const at = this.splitAt();
    return at === null ? '–' : this._format.time(at);
  });
  protected readonly canSplitEarlier = computed(() => this.canSplit() && this.splitNeighbour(-1) !== null);
  protected readonly canSplitLater = computed(() => this.canSplit() && this.splitNeighbour(1) !== null);

  protected readonly mergePrevious = computed(() => this.mergeHint(-1));
  protected readonly mergeNext = computed(() => this.mergeHint(1));

  constructor() {
    // The period can disappear underneath the sheet (undo from outside, a reload): close instead of showing nothing.
    effect(() => {
      if (this.period() === null)
        untracked(() => this._ref.close(undefined));
    });
  }

  protected stepTemperature(direction: -1 | 1): void {
    const period = this.period();
    const index = this._index();
    if (period === null || index === null || this.readOnly)
      return;

    const next = clamp(period.target + direction * TARGET_STEP, this.data.min, this.data.max);
    this.run(periods => setTarget(periods, index, next));
  }

  protected moveStartBy(direction: -1 | 1): void {
    const period = this.period();
    const index = this._index();
    if (period !== null && index !== null && !this.readOnly)
      this.run(periods => moveStart(periods, index, period.start + direction * GRID_MINUTES));
  }

  protected moveEndBy(direction: -1 | 1): void {
    const period = this.period();
    const index = this._index();
    if (period !== null && index !== null && !this.readOnly)
      this.run(periods => moveEnd(periods, index, period.end + direction * GRID_MINUTES));
  }

  protected setPresence(respect: boolean): void {
    const index = this._index();
    if (index !== null && !this.readOnly)
      this.run(periods => setRespectPresence(periods, index, respect));
  }

  protected moveSplit(direction: -1 | 1): void {
    const next = this.splitNeighbour(direction);
    if (next !== null)
      this._chosenSplit.set(next);
  }

  protected split(): void {
    const at = this.splitAt();
    const index = this._index();
    if (at === null || index === null || this.readOnly)
      return;

    // The page keeps the selection on the first half (splitPeriod returns it).
    if (this.run(periods => splitPeriod(periods, index, at)))
      this._chosenSplit.set(null);
  }

  protected merge(direction: -1 | 1): void {
    const index = this._index();
    if (index === null || this.readOnly)
      return;

    // The sheet stays open on the merged period (the page moves the selection).
    this.run(periods => (direction === -1 ? mergeWithPrevious(periods, index) : mergeWithNext(periods, index)));
  }

  protected delete(): void {
    const index = this._index();
    if (index !== null && !this.readOnly && this.run(periods => deletePeriod(periods, index)))
      this._ref.close('deleted');
  }

  private run(edit: (periods: readonly Period[]) => PeriodEdit | null): boolean {
    return this.data.apply?.(edit) ?? false;
  }

  private degrees(value: number): string {
    return `${this._numbers.format(value)}°`;
  }

  private canMove(current: number | undefined, limit: number | undefined, direction: -1 | 1): boolean {
    if (this.readOnly || current === undefined || limit === undefined)
      return false;

    return direction === -1 ? current > limit : current < limit;
  }

  private splitNeighbour(direction: -1 | 1): number | null {
    const at = this.splitAt();
    if (at === null)
      return null;

    const points = this._splitPoints();
    const next = points[points.indexOf(at) + direction];
    return next ?? null;
  }

  private mergeHint(direction: -1 | 1): string | null {
    const index = this._index();
    if (index === null)
      return null;

    const range = mergedRange(this._periods(), index, direction);
    return range === null ? null : this.s.periodTitle(this._format.time(range.start), this._format.time(range.end));
  }
}
