import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Signal,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { ApiError, conflictCurrent, isUnauthorized, scheduleViolations } from '../../../core/api/api-error';
import { Weekday } from '../../../core/api/models/common';
import { Schedule, ScheduleDays, ScheduleViolation } from '../../../core/api/models/config';
import { HasUnsavedChanges } from '../../../core/guards/unsaved-changes.guard';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  BannerComponent,
  BottomSheetService,
  ButtonComponent,
  DayChipComponent,
  DialogService,
  EmptyStateComponent,
  IconButtonComponent,
  LargeTitleComponent,
  ListGroupComponent,
  ListRowComponent,
  NavBarComponent,
  PopoverMenuComponent,
  PopoverMenuItem,
  SegmentOption,
  SegmentedControlComponent,
  SkeletonComponent,
  ToastService,
} from '../../../shared/ui';
import { BLOCK_SHEET_TITLE_ID, BlockSheetComponent } from '../block-sheet/block-sheet.component';
import {
  ConflictChoice,
  ConflictDialogComponent,
  CONFLICT_MESSAGE_ID,
  CONFLICT_TITLE_ID,
} from '../conflict-dialog/conflict-dialog.component';
import {
  COPY_SHEET_TITLE_ID,
  CopyDaysSheetComponent,
  CopyDaysSheetData,
} from '../copy-days-sheet/copy-days-sheet.component';
import { BarEdgeMove, DayBarComponent } from '../day-bar/day-bar.component';
import { daysEqual } from '../model/day-ops';
import { PeriodEdit, addAtTime, addInLargestGap, copyDayToDays, moveEnd, moveStart } from '../model/period-ops';
import { Period, formatDuration, formatHeatingTotal, totalMinutes } from '../model/periods';
import {
  RepeatGroup,
  RepeatType,
  deriveRepeat,
  editGroup,
  groupDiffers,
  groupIndexOf,
  groupPeriods,
  repeatGroups,
} from '../model/repeat';
import { ScheduleDraft } from '../model/schedule-draft';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { ScheduleHistory, canUndo, emptyHistory, pushHistory, undo } from '../model/schedule-history';
import { HaNow, haNow, isWeekday } from '../model/time';
import { PeriodListComponent } from '../period-list/period-list.component';
import { WeekOverviewComponent } from '../week-overview/week-overview.component';

type LoadState = 'loading' | 'ready' | 'failed' | 'missing';

// The contract shared with the period sheet (package p6): `BlockSheetComponent` is opened with exactly this data and
// closes with 'deleted' when the user deleted the period. Declared here until the rebuilt sheet's own
// `BlockSheetData` / `BlockSheetResult` exports land; the shapes are identical, so the orchestrator can swap the import.
export interface PeriodSheetData {
  periods: Signal<readonly Period[]>;
  index: Signal<number | null>;
  apply: (edit: (periods: readonly Period[]) => PeriodEdit | null) => boolean;
  min: number;
  max: number;
  unit: string;
  presenceEnabled?: boolean;
  awayTemp?: number | null;
  readOnly?: boolean;
}
export type PeriodSheetResult = 'deleted' | undefined;

// Fallback range while the room is not in the store yet (05 IR-05: 5-25 °C for Tado V3+).
const DEFAULT_MIN = 5;
const DEFAULT_MAX = 25;
const NOW_REFRESH_MS = 30_000;

interface ViolationLine {
  day: Weekday;
  text: string;
}

// S-03 Schedule editor, redesigned (design system v1.1): Repeat, day/group picker, 24-hour bar with day-bar editing,
// periods list, copy, week overview, undo. The canonical state stays `ScheduleDays` (blocks) in a local draft; every
// edit is a period operation applied to the shown day or Repeat group (`editGroup`), recorded in an undo history, and
// Save sends the whole week with `expected_revision`. Non-admins see everything read-only and nothing is ever sent for
// them (DF-03). Only `kind=room` schedules are edited.
@Component({
  selector: 'hw-schedule-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    DayBarComponent,
    DayChipComponent,
    EmptyStateComponent,
    IconButtonComponent,
    LargeTitleComponent,
    ListGroupComponent,
    ListRowComponent,
    NavBarComponent,
    PeriodListComponent,
    PopoverMenuComponent,
    SegmentedControlComponent,
    SkeletonComponent,
    WeekOverviewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './schedule-page.component.html',
  styleUrl: './schedule-page.component.less',
})
export class SchedulePageComponent implements HasUnsavedChanges {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _sheets = inject(BottomSheetService);
  private readonly _dialogs = inject(DialogService);
  private readonly _toast = inject(ToastService);
  private readonly _format = inject(ScheduleFormatService);

  private readonly _loadState = signal<LoadState>('loading');
  private readonly _schedule = signal<Schedule | null>(null);
  private readonly _draft = signal<ScheduleDraft | null>(null);
  private readonly _saving = signal(false);
  private readonly _justSaved = signal(false);
  private readonly _now = signal<HaNow>(haNow(null));
  private readonly _invalid = signal<{ version: number; violations: ScheduleViolation[] } | null>(null);
  private readonly _conflict = signal<Schedule | null | undefined>(undefined);
  private readonly _history = signal<ScheduleHistory<ScheduleDays>>(emptyHistory());
  // Repeat is view-only: it is not part of the draft, its dirty state or the undo history.
  private readonly _repeat = signal<RepeatType>('each');
  private readonly _groupIndex = signal(0);
  // The period selected on the bar (handles shown) and the one open in the sheet.
  private readonly _focus = signal<number | null>(null);
  private readonly _sheetIndex = signal<number | null>(null);
  private readonly _menuOpen = signal(false);
  // The presence settings for the period sheet; undefined until (or unless) the room could be read.
  private readonly _presenceEnabled = signal<boolean | undefined>(undefined);
  private readonly _awayTemp = signal<number | null>(null);
  private _loadedFor: string | null = null;
  // Days before a bar drag: the whole drag becomes ONE undo step, recorded on release if anything changed.
  private _gestureBase: ScheduleDays | null = null;

  protected readonly s = inject(STRINGS).schedule;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;

  // Bound from the route parameter `:id` and the optional `?day=` query parameter (withComponentInputBinding): the
  // day whose group is shown when the screen first loads.
  public readonly id = input<string>('');
  public readonly day = input<string | undefined>(undefined);

  // Registry key for the unsaved-changes guard (NAV-09) and the SW-09 deferral.
  public get unsavedChangesKey(): string {
    return `schedule:${this.id()}`;
  }

  protected readonly backUrl = computed(() => APP_PATHS.room(this.id()));
  protected readonly loadState = this._loadState.asReadonly();
  protected readonly draft = this._draft.asReadonly();
  protected readonly saving = this._saving.asReadonly();
  protected readonly room = computed(() => this._store.roomById(this.id()));
  protected readonly roomName = computed(() => this.room()?.name ?? null);
  protected readonly backLabel = computed(() => this.roomName() ?? this.s.backFallback);
  protected readonly min = computed(() => this.room()?.min_target ?? DEFAULT_MIN);
  protected readonly max = computed(() => this.room()?.max_target ?? DEFAULT_MAX);
  protected readonly unit = computed(() => this._store.unit());
  // IR-13: schedule editing is admin-only; everyone else gets the read-only view and no Save.
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly canEdit = computed(() => this.isAdmin() && !this._saving());
  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly isDirty = computed(() => this._draft()?.isDirty() ?? false);
  protected readonly canUndo = computed(() => this.canEdit() && canUndo(this._history()));
  // IR-08: Save is disabled whenever the controls are not live.
  protected readonly canSave = computed(() => this.canEdit() && this.isDirty() && this.live());
  protected readonly today = computed(() => this._now().day);
  protected readonly nowMinutes = computed(() => this._now().minutes);
  protected readonly subtitle = computed(() => {
    if (this.isDirty())
      return { text: this.s.unsavedBadge, unsaved: true };

    return { text: this._justSaved() ? this.s.saved : (this.roomName() ?? ''), unsaved: false };
  });

  protected readonly repeat = this._repeat.asReadonly();
  protected readonly groups = computed(() => repeatGroups(this._repeat()));
  protected readonly group = computed<RepeatGroup>(() => {
    const groups = this.groups();
    return groups[this._groupIndex()] ?? groups[0];
  });
  protected readonly repeatItems = computed<PopoverMenuItem[]>(() =>
    (
      [
        'all',
        'split',
        'each',
      ] as const
    ).map(type => ({
      value: type,
      label: this.s.repeatOptions[type].label,
      detail: this.s.repeatOptions[type].detail,
    })),
  );
  protected readonly repeatValue = computed(() => this.s.repeatOptions[this._repeat()].value);
  protected readonly menuOpen = this._menuOpen;
  protected readonly dayChips = computed(() =>
    this._format.weekdays.map(day => ({
      day,
      letter: this._format.dayNarrow(day),
      name: this._format.dayLong(day),
      selected: this.group().days[0] === day,
      today: this.today() === day,
    })),
  );
  protected readonly splitOptions = computed<SegmentOption[]>(() => [
    { value: 'weekdays', label: this.s.groupWeekdays, detail: this.s.weekdaysDetail },
    { value: 'weekend', label: this.s.groupWeekend, detail: this.s.weekendDetail },
  ]);
  protected readonly groupLabel = computed(() => {
    const group = this.group();
    switch (group.id) {
      case 'all':
        return this.s.groupEveryDay;
      case 'weekdays':
        return this.s.groupWeekdays;
      case 'weekend':
        return this.s.groupWeekend;
      default:
        return this._format.dayLong(group.days[0]);
    }
  });
  protected readonly periods = computed<readonly Period[]>(() => {
    const draft = this._draft();
    return draft === null ? [] : groupPeriods(draft.days(), this.group());
  });
  protected readonly differs = computed(() => {
    const draft = this._draft();
    return draft !== null && groupDiffers(draft.days(), this.group());
  });
  protected readonly focus = this._focus.asReadonly();
  protected readonly focusedPeriod = computed(() => {
    const index = this._focus();
    return index === null ? null : (this.periods()[index] ?? null);
  });
  protected readonly barHint = computed(() => {
    const period = this.focusedPeriod();
    if (period === null || !this.canEdit())
      return this.canEdit() ? this.s.barHintIdle : this.s.readOnlyHint;

    return this.s.barHintSelected(this.s.periodRange(this._format.time(period.start), this._format.time(period.end)));
  });
  protected readonly barNow = computed(() => (this.group().days.includes(this.today()) ? this.nowMinutes() : null));
  protected readonly copyLabel = computed(() => this.s.copyDayTo(this._format.dayLong(this.group().days[0])));
  protected readonly footer = computed(() => {
    const periods = this.periods();
    const head = this.differs() ? `${this.s.footerDiffer} ` : '';
    return head
      + (periods.length === 0 ? this.s.footerEmpty : this.s.footerHeating(formatDuration(totalMinutes(periods))));
  });
  protected readonly heatingTotal = computed(() => formatHeatingTotal(this.periods()));
  // IR-16: a note when the device's time zone differs from HA's.
  protected readonly zoneNote = computed(() => {
    const zone = this._store.timeZone();
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone !== null && zone !== device ? this.s.timeZoneNote(zone) : null;
  });
  // A server rejection stays visible until the draft is edited again; edits make the list stale.
  protected readonly invalid = computed(() => {
    const invalid = this._invalid();
    const draft = this._draft();
    return invalid !== null && draft !== null && invalid.version === draft.version() ? invalid.violations : null;
  });
  protected readonly violationLines = computed<ViolationLine[]>(() =>
    (this.invalid() ?? []).map(violation => ({
      day: violation.day,
      text: this.s.violationLine(this._format.dayLong(violation.day), violation.index + 1, violation.rule),
    })),
  );
  protected readonly problemDays = computed(() => [
    ...new Set(this.violationLines().map(line => line.day)),
  ]);
  protected readonly dayViolationLines = computed(() => {
    const days = this.group().days;
    return this.violationLines().filter(line => days.includes(line.day));
  });
  protected readonly hasConflict = computed(() => this._conflict() !== undefined);

  constructor() {
    // Load when the room changes and the connection is live (a read needs a connection; 05 UI states).
    effect(() => {
      const id = this.id();
      const live = this.live();
      untracked(() => {
        if (live && this._loadedFor !== id)
          void this.loadAsync(id);
      });
    });

    // Keep the unsaved-changes registry in sync (NAV-09, SW-09 deferral).
    effect(() => {
      const dirty = this.isDirty();
      const key = this.unsavedChangesKey;
      untracked(() => this._unsaved.setDirty(key, dirty));
    });

    // The "now" marker follows HA's time zone (IR-16).
    effect(() => {
      const zone = this._store.timeZone();
      untracked(() => this._now.set(haNow(zone)));
    });
    const timer = setInterval(() => this._now.set(haNow(this._store.timeZone())), NOW_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      this._unsaved.setDirty(this.unsavedChangesKey, false);
    });
  }

  protected retry(): void {
    this._loadedFor = null;
    void this.loadAsync(this.id());
  }

  // --- Repeat and day selection (view-only: no data conversion, nothing dirty, nothing recorded) -----------------

  protected chooseRepeat(value: unknown): void {
    if (value !== 'all' && value !== 'split' && value !== 'each')
      return;

    this._repeat.set(value);
    this._groupIndex.set(groupIndexOf(value, this.today()));
    this.clearSelection();
  }

  protected pickDay(day: Weekday): void {
    this.selectGroupOf(day);
  }

  protected pickGroup(value: unknown): void {
    const index = this.groups().findIndex(group => group.id === value);
    if (index >= 0) {
      this._groupIndex.set(index);
      this.clearSelection();
    }
  }

  protected openWeekDay(day: Weekday): void {
    this.selectGroupOf(day);
  }

  private selectGroupOf(day: Weekday): void {
    this._groupIndex.set(groupIndexOf(this._repeat(), day));
    this.clearSelection();
  }

  private clearSelection(): void {
    this._focus.set(null);
    this._sheetIndex.set(null);
  }

  // --- Editing: every change goes through `commit` (one undo step) or a drag gesture --------------------------------

  // Applies a period operation to the shown day or group and records ONE undo step. False when nothing changed.
  private applyEdit(edit: (periods: readonly Period[]) => PeriodEdit | null, record = true): PeriodEdit | null {
    const draft = this._draft();
    if (draft === null || !this.canEdit())
      return null;

    const result = editGroup(draft.days(), this.group(), edit);
    if (result === null)
      return null;

    if (record)
      this._history.update(history => pushHistory(history, draft.days()));

    draft.setDays(result.days);
    this._justSaved.set(false);
    return { periods: groupPeriods(result.days, this.group()), index: result.index };
  }

  protected toggleFocus(index: number): void {
    this._focus.update(current => (current === index ? null : index));
  }

  protected tapGap(minute: number): void {
    const result = this.applyEdit(periods => addAtTime(periods, minute));
    // The new period is selected on the bar, but the sheet stays closed.
    if (result !== null)
      this._focus.set(result.index);
  }

  protected onEdgeStarted(): void {
    this._gestureBase = this._draft()?.days() ?? null;
  }

  protected onEdgeMoved(move: BarEdgeMove): void {
    this.applyEdit(periods => this.moveEdge(periods, move), false);
  }

  protected onEdgeEnded(): void {
    const draft = this._draft();
    const base = this._gestureBase;
    this._gestureBase = null;
    if (draft !== null && base !== null && !daysEqual(base, draft.days()))
      this._history.update(history => pushHistory(history, base));
  }

  // The arrow keys on a handle: one edit (one undo step) per press.
  protected onEdgeNudged(move: BarEdgeMove): void {
    this.applyEdit(periods => this.moveEdge(periods, move));
  }

  private moveEdge(periods: readonly Period[], move: BarEdgeMove): PeriodEdit | null {
    const edit = move.edge === 'start' ? moveStart(periods, move.index, move.minutes) : moveEnd(periods, move.index, move.minutes);
    return edit === null ? null : { periods: edit.periods, index: move.index };
  }

  // "Add heating period": 2 h in the largest gap, then the sheet opens on the new period.
  protected addPeriod(): void {
    const hadSelection = this._focus() !== null;
    const index = this.applyEdit(periods => addInLargestGap(periods))?.index;
    if (index === null || index === undefined)
      return;

    if (hadSelection)
      this._focus.set(index);

    this.openSheet(index);
  }

  protected selectPeriod(index: number): void {
    if (!this.canEdit())
      return;

    this._focus.set(index);
    this.openSheet(index);
  }

  protected editFocused(): void {
    const index = this._focus();
    if (index !== null && this.canEdit())
      this.openSheet(index);
  }

  // --- Period sheet (contract with package p6) -----------------------------------------------------------------

  private openSheet(index: number): void {
    this._sheetIndex.set(index);
    const data: PeriodSheetData = {
      periods: this.periods,
      index: this._sheetIndex.asReadonly(),
      apply: edit => this.applySheetEdit(edit),
      min: this.min(),
      max: this.max(),
      unit: this.unit(),
      presenceEnabled: this._presenceEnabled(),
      awayTemp: this._awayTemp(),
      readOnly: !this.canEdit(),
    };
    const ref = this._sheets.open(BlockSheetComponent, {
      data,
      ariaLabelledBy: BLOCK_SHEET_TITLE_ID,
    });
    void this._sheets.closedAsync(ref).then(result => {
      this._sheetIndex.set(null);
      if ((result as PeriodSheetResult) === 'deleted')
        this.showUndoToast(this.s.periodDeleted);
    });
  }

  // The sheet's edits: the selection follows the period the edit returns (split stays on the first half, merge on the
  // merged period); a delete leaves none.
  private applySheetEdit(edit: (periods: readonly Period[]) => PeriodEdit | null): boolean {
    const result = this.applyEdit(edit);
    if (result === null)
      return false;

    this._sheetIndex.set(result.index);
    this._focus.set(result.index);
    return true;
  }

  // --- Copy ---------------------------------------------------------------------------------------------------

  protected async copyAsync(): Promise<void> {
    const draft = this._draft();
    if (draft === null || !this.canEdit())
      return;

    const source = this.group().days[0];
    const ref = this._sheets.open<CopyDaysSheetComponent, Weekday[], CopyDaysSheetData>(CopyDaysSheetComponent, {
      data: { source },
      ariaLabelledBy: COPY_SHEET_TITLE_ID,
    });
    const chosen = (await this._sheets.closedAsync(ref))?.filter(day => day !== source);
    if (chosen === undefined || chosen.length === 0)
      return;

    const before = draft.days();
    const after = copyDayToDays(before, source, chosen);
    if (after === before)
      return;

    this._history.update(history => pushHistory(history, before));
    draft.setDays(after);
    this._justSaved.set(false);
    this.clearSelection();
    this.showUndoToast(this.s.copiedDays(chosen.length));
  }

  // "Can be undone until saved" (FR-519): the toast's Undo is the same undo as the nav bar's, while nothing else
  // was edited since.
  private showUndoToast(message: string): void {
    const steps = this._history().past.length;
    this._toast.show({
      message,
      action: {
        label: this.s.undo,
        handler: () => {
          if (this._history().past.length === steps)
            this.undo();
        },
      },
    });
  }

  // --- Undo, back, discard -------------------------------------------------------------------------------------

  protected undo(): void {
    const draft = this._draft();
    if (draft === null || !this.canEdit())
      return;

    const step = undo(this._history());
    if (step === null)
      return;

    this._history.set(step.history);
    draft.setDays(step.state);
    this._justSaved.set(false);
    this.clearSelection();
  }

  // Back with unsaved changes opens the Discard alert (IR-11, same texts as the leave guard); a clean screen leaves
  // through the nav bar's link. Discard restores the saved schedule and stays on the screen.
  protected async backAsync(): Promise<void> {
    const draft = this._draft();
    if (!draft?.isDirty())
      return;

    const confirmed = await this._dialogs.confirmAsync({
      title: this.common.discardChangesTitle,
      message: this.s.discardMessage(this.roomName()),
      confirmLabel: this.common.discard,
      cancelLabel: this.common.keepEditing,
      destructive: true,
    });
    if (confirmed) {
      draft.discard();
      this._history.set(emptyHistory());
      this._conflict.set(undefined);
      this.clearSelection();
    }
  }

  // --- Save, conflicts, violations ------------------------------------------------------------------------------

  protected async saveAsync(): Promise<void> {
    const schedule = this._schedule();
    if (!this.canSave() || schedule === null)
      return;

    await this.sendAsync(schedule.revision);
  }

  protected async resolveConflictAsync(): Promise<void> {
    const draft = this._draft();
    if (draft === null || this._conflict() === undefined)
      return;

    const ref = this._dialogs.open<ConflictDialogComponent, ConflictChoice | null>(ConflictDialogComponent, {
      role: 'alertdialog',
      ariaLabelledBy: CONFLICT_TITLE_ID,
      ariaDescribedBy: CONFLICT_MESSAGE_ID,
      autoFocus: '[data-hw-initial-focus] button',
    });
    const choice = await this._dialogs.closedAsync(ref);
    if (choice === 'reload') {
      await this.reloadAsync();
    } else if (choice === 'overwrite') {
      await this.overwriteAsync();
    }
  }

  private async sendAsync(expectedRevision: number): Promise<void> {
    const draft = this._draft();
    if (draft === null || !this.isAdmin())
      return;

    this._saving.set(true);
    // Periods are a view of the blocks: the draft already holds the blocks of all seven days.
    const result = await this._api.setScheduleAsync(this.id(), draft.days(), expectedRevision);
    this._saving.set(false);

    if (result.ok && result.value.schedule !== null) {
      this._conflict.set(undefined);
      this._invalid.set(null);
      this.applyLoaded(result.value.schedule, false);
      this._justSaved.set(true);
      return;
    }

    if (result.ok) {
      this._toast.show({ message: this.errors.generic, tone: 'alert' });
      return;
    }

    await this.handleSaveErrorAsync(result.error, draft);
  }

  private async handleSaveErrorAsync(error: ApiError, draft: ScheduleDraft): Promise<void> {
    switch (error.code) {
      case 'revision_conflict':
        this._conflict.set(conflictCurrent<Schedule>(error));
        await this.resolveConflictAsync();
        return;
      case 'invalid_schedule':
        // The draft stays; the violations show next to the affected days until it is edited again.
        this._invalid.set({ version: draft.version(), violations: scheduleViolations(error) });
        return;
      default:
        // IR-14: `unauthorized` is shown and never retried.
        this._toast.show({
          message: isUnauthorized(error) ? this.errors.unauthorized : this.errors.forCode(error.code),
          tone: 'alert',
        });
    }
  }

  // Reload: the current server schedule replaces the draft (the user chose to drop their edits).
  private async reloadAsync(): Promise<void> {
    const current = this._conflict() ?? (await this.fetchCurrentAsync());
    if (current === null)
      return;

    this._conflict.set(undefined);
    this._invalid.set(null);
    this.applyLoaded(current, true);
    this._toast.show({ message: this.s.reloaded });
  }

  // Overwrite: the same draft again, now based on the server's current revision.
  private async overwriteAsync(): Promise<void> {
    const current = this._conflict() ?? (await this.fetchCurrentAsync());
    if (current === null)
      return;

    this._conflict.set(current);
    // Keep the draft: only the revision base moves forward.
    this._schedule.set(current);
    await this.sendAsync(current.revision);
  }

  private async fetchCurrentAsync(): Promise<Schedule | null> {
    const result = await this._api.getScheduleAsync(this.id());
    if (result.ok && result.value.schedule !== null)
      return result.value.schedule;

    this._toast.show({
      message: result.ok ? this.errors.generic : this.errors.forCode(result.error.code),
      tone: 'alert',
    });
    return null;
  }

  // --- Loading --------------------------------------------------------------------------------------------------

  private async loadAsync(id: string): Promise<void> {
    this._loadedFor = id;
    this._loadState.set('loading');
    // Never show another room's presence settings while this room's are unknown.
    this._presenceEnabled.set(undefined);
    this._awayTemp.set(null);
    const result = await this._api.getScheduleAsync(id);
    if (id !== this.id())
      return;

    if (!result.ok) {
      this._loadedFor = null;
      this._loadState.set(result.error.code === 'room_not_found' ? 'missing' : 'failed');
      return;
    }

    if (result.value.schedule === null) {
      this._loadedFor = null;
      this._loadState.set('failed');
      return;
    }

    this._draft.set(null);
    this._invalid.set(null);
    this._conflict.set(undefined);
    this.applyLoaded(result.value.schedule, true);
    void this.loadPresenceAsync(id);
  }

  // Quiet and best effort: a failure leaves the period sheet's presence option shown with the generic hint.
  private async loadPresenceAsync(id: string): Promise<void> {
    try {
      const room = await this._api.getRoomAsync(id);
      if (!room.ok || id !== this.id())
        return;

      let away = room.value.room.away_temp;
      if (away === null) {
        const settings = await this._api.getSettingsAsync();
        if (settings.ok)
          away = settings.value.settings.general.away_temp_default;
      }

      if (id !== this.id())
        return;

      this._presenceEnabled.set(room.value.room.presence_enabled);
      this._awayTemp.set(away);
    } catch {
      // Keep the defaults.
    }
  }

  // `rederive`: a freshly loaded or reloaded schedule picks its Repeat type again; a save keeps the user's choice.
  private applyLoaded(schedule: Schedule, rederive: boolean): void {
    this._schedule.set(schedule);
    const draft = this._draft();
    if (draft === null)
      this._draft.set(new ScheduleDraft(schedule.days));
    else
      draft.reset(schedule.days);

    this._history.set(emptyHistory());
    this._justSaved.set(false);
    this.clearSelection();
    if (rederive) {
      const type = deriveRepeat(schedule.days);
      this._repeat.set(type);
      const requested = this.day();
      this._groupIndex.set(groupIndexOf(type, isWeekday(requested) ? requested : this.today()));
    }

    this._loadState.set('ready');
  }
}
