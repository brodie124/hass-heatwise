import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { Weekday } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  FieldActionRowComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  OptionValue,
  SegmentOption,
  SegmentedControlComponent,
  SelectComponent,
  SelectOption,
  SheetActionBarComponent,
  SheetHeaderComponent,
  StepperComponent,
  ToggleComponent,
} from '../../../shared/ui';
import {
  boundaryRange,
  canMerge,
  clampTarget,
  middleSplit,
  splitPoints,
  stepTarget,
  toBlockViews,
} from '../model/day-ops';
import { ScheduleDraft } from '../model/schedule-draft';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { GRID_MINUTES } from '../model/time';

export interface BlockSheetData {
  draft: ScheduleDraft;
  day: Weekday;
  // Index of the block in the day's list when the sheet opened.
  index: number;
  // The room's range (IR-05) and the display unit ("°C").
  min: number;
  max: number;
  unit: string;
  // The room's presence setting; the "respect presence" option is hidden when it is off. Omitted means on.
  presenceEnabled?: boolean;
  // The room's away temperature in the display unit, for the hint; null/omitted when not known.
  awayTemp?: number | null;
}

export const BLOCK_SHEET_TITLE_ID = 'hw-block-sheet-title';

// The block sheet (S-03, NAV-08: opened through BottomSheetService, so Back closes it). Edits apply to the draft
// at once (Undo is on the page); the sheet is closed with Done. Delete and Merge close it, because the block is gone.
@Component({
  selector: 'hw-block-sheet',
  imports: [
    ButtonComponent,
    FieldActionRowComponent,
    SegmentedControlComponent,
    SelectComponent,
    SheetActionBarComponent,
    SheetHeaderComponent,
    StepperComponent,
    ToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './block-sheet.component.html',
  styleUrl: './block-sheet.component.less',
})
export class BlockSheetComponent {
  private readonly _ref = inject<HwDialogRef<void, BlockSheetComponent>>(HwDialogRef);
  private readonly _format = inject(ScheduleFormatService);
  private readonly _chosenSplit = signal<number | null>(null);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _injector = inject(Injector);

  // The sheet swaps its content between the block screen and the split screen; the header (and so the dialog's
  // accessible name) stays the same on both.
  protected readonly screen = signal<'main' | 'split'>('main');

  protected readonly data = inject<BlockSheetData>(HW_DIALOG_DATA);
  protected readonly s = inject(STRINGS).schedule;
  protected readonly titleId = BLOCK_SHEET_TITLE_ID;

  private readonly _blocks = computed(() => this.data.draft.days()[this.data.day]);
  private readonly _lastNumeric = signal<number>(clampTarget(20, this.data.min, this.data.max));

  protected readonly view = computed(() => toBlockViews(this._blocks())[this.data.index] ?? null);
  protected readonly isOff = computed(() => this.view()?.target === 'off');
  // Presence cannot change Off, and a room with presence disabled never goes Away: no option then.
  protected readonly showPresence = computed(() => !this.isOff() && this.data.presenceEnabled !== false);
  protected readonly respectPresence = computed(() => this.view()?.respectPresence !== false);
  protected readonly moreOpen = signal(false);
  protected readonly presenceHint = computed(() => {
    if (!this.respectPresence())
      return this.s.respectPresenceOff(this.targetText());

    const away = this.data.awayTemp;
    return this.s.respectPresenceOn(
      typeof away === 'number' ? this._format.targetWithUnit(away, this.data.unit) : null,
    );
  });
  protected readonly mode = computed<OptionValue>(() => (this.isOff() ? 'off' : 'temperature'));
  protected readonly modeOptions: SegmentOption[] = [
    { value: 'temperature', label: this.s.modeTemperature },
    { value: 'off', label: this.s.modeOff },
  ];
  protected readonly title = computed(() => {
    const view = this.view();
    return view === null ? '' : this.s.blockTitle(this._format.time(view.start), this._format.time(view.end));
  });
  protected readonly targetText = computed(() => {
    const view = this.view();
    return view === null ? '' : this._format.targetWithUnit(view.target, this.data.unit);
  });
  protected readonly canLower = computed(() => {
    const target = this.view()?.target;
    return typeof target === 'number' && target > this.data.min;
  });
  protected readonly canRaise = computed(() => {
    const target = this.view()?.target;
    return typeof target === 'number' && target < this.data.max;
  });

  // Start and end are keyboard-accessible alternatives to dragging; only grid times that keep the neighbours valid
  // are offered (SCH-3, SCH-4). The first start and the last end are fixed (00:00, 24:00).
  protected readonly startOptions = computed<SelectOption[]>(() => {
    const view = this.view();
    const range = boundaryRange(this._blocks(), this.data.index);
    if (view === null)
      return [];

    return range === null ? [
      { value: view.start, label: this._format.time(view.start) },
    ] : this.timesBetween(range);
  });
  protected readonly endOptions = computed<SelectOption[]>(() => {
    const view = this.view();
    const range = boundaryRange(this._blocks(), this.data.index + 1);
    if (view === null)
      return [];

    return range === null ? [
      { value: view.end, label: this._format.time(view.end) },
    ] : this.timesBetween(range);
  });
  protected readonly startFixed = computed(() => this.data.index === 0);
  protected readonly endFixed = computed(() => this.data.index + 1 >= this._blocks().length);

  protected readonly splitOptions = computed<SelectOption[]>(() =>
    splitPoints(this._blocks(), this.data.index).map(at => ({ value: at, label: this._format.time(at) })),
  );
  protected readonly splitAt = computed<number | null>(() => {
    const points = splitPoints(this._blocks(), this.data.index);
    const chosen = this._chosenSplit();
    return chosen !== null && points.includes(chosen) ? chosen : middleSplit(this._blocks(), this.data.index);
  });
  protected readonly canSplit = computed(() => this.splitAt() !== null);
  protected readonly canMergePrevious = computed(() => canMerge(this._blocks(), this.data.index, -1));
  protected readonly canMergeNext = computed(() => canMerge(this._blocks(), this.data.index, 1));
  protected readonly canDelete = computed(() => this._blocks().length > 1);

  constructor() {
    // The block can disappear underneath the sheet (undo from elsewhere, a reload): close instead of showing nothing.
    effect(() => {
      if (this.view() === null)
        this._ref.close();
    });
    const start = this.view()?.target;
    if (typeof start === 'number')
      this._lastNumeric.set(start);
  }

  protected setMode(value: OptionValue): void {
    if (value === 'off') {
      this.data.draft.setTarget(this.data.day, this.data.index, 'off');
    } else {
      this.data.draft.setTarget(this.data.day, this.data.index, this._lastNumeric());
    }
  }

  protected step(direction: -1 | 1): void {
    const target = this.view()?.target;
    if (target === undefined)
      return;

    const next = stepTarget(target, direction, this.data.min, this.data.max);
    this._lastNumeric.set(next);
    this.data.draft.setTarget(this.data.day, this.data.index, next);
  }

  protected toggleMore(): void {
    this.moreOpen.update(open => !open);
  }

  protected setRespectPresence(respect: boolean): void {
    this.data.draft.setRespectPresence(this.data.day, this.data.index, respect);
  }

  protected setStart(value: OptionValue): void {
    if (typeof value === 'number')
      this.data.draft.moveBoundary(this.data.day, this.data.index, value);
  }

  protected setEnd(value: OptionValue): void {
    if (typeof value === 'number')
      this.data.draft.moveBoundary(this.data.day, this.data.index + 1, value);
  }

  protected openSplit(): void {
    if (this.canSplit()) {
      this.screen.set('split');
      this.focusAfterRender('.split-title');
    }
  }

  protected closeSplit(): void {
    this._chosenSplit.set(null);
    this.screen.set('main');
    this.focusAfterRender('.open-split button');
  }

  protected chooseSplit(value: OptionValue): void {
    if (typeof value === 'number')
      this._chosenSplit.set(value);
  }

  protected split(): void {
    const at = this.splitAt();
    if (at !== null)
      this.data.draft.splitBlock(this.data.day, this.data.index, at);

    // Back on the block screen, now showing the first half (as before).
    this.closeSplit();
  }

  protected merge(direction: -1 | 1): void {
    if (this.data.draft.mergeBlocks(this.data.day, this.data.index, direction))
      this._ref.close();
  }

  protected delete(): void {
    if (this.data.draft.deleteBlock(this.data.day, this.data.index))
      this._ref.close();
  }

  protected done(): void {
    this._ref.close();
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this._host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this._injector,
    });
  }

  private timesBetween(range: { min: number; max: number }): SelectOption[] {
    const options: SelectOption[] = [];
    for (let at = range.min; at <= range.max; at += GRID_MINUTES)
      options.push({ value: at, label: this._format.time(at) });

    return options;
  }
}
