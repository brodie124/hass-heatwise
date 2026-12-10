import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { ApiError, conflictCurrent, isUnauthorized, scheduleViolations } from '../../../core/api/api-error';
import { Weekday } from '../../../core/api/models/common';
import { Schedule, ScheduleViolation } from '../../../core/api/models/config';
import { HasUnsavedChanges } from '../../../core/guards/unsaved-changes.guard';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  BannerComponent,
  BottomSheetService,
  ButtonComponent,
  ChipComponent,
  DialogService,
  EmptyStateComponent,
  ListRowComponent,
  PageHeaderComponent,
  SegmentOption,
  SkeletonComponent,
  ToastService,
} from '../../../shared/ui';
import { BlockSheetComponent, BlockSheetData, BLOCK_SHEET_TITLE_ID } from '../block-sheet/block-sheet.component';
import { BoundaryMove, BoundaryStripComponent } from '../boundary-strip/boundary-strip.component';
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
import { toBlockViews } from '../model/day-ops';
import { ScheduleDraft } from '../model/schedule-draft';
import { ScheduleFormatService } from '../model/schedule-format.service';
import { HaNow, haNow, isWeekday } from '../model/time';
import { WeekOverviewComponent } from '../week-overview/week-overview.component';

type LoadState = 'loading' | 'ready' | 'failed' | 'missing';

// Fallback range while the room is not in the store yet (05 IR-05: 5-25 °C for Tado V3+).
const DEFAULT_MIN = 5;
const DEFAULT_MAX = 25;
const NOW_REFRESH_MS = 30_000;

interface ViolationLine {
  day: Weekday;
  text: string;
}

// S-03 Schedule editor (05 § S-03, FR-518..FR-520, IR-13, NAV-08..NAV-10). Week overview + day editor on a local
// draft; Save sends the whole schedule with `expected_revision`. Non-admins see everything read-only and nothing is
// ever sent for them (DF-03). Only `kind=room` schedules are edited (design decision: the fallback is not editable).
@Component({
  selector: 'hw-schedule-page',
  imports: [
    BannerComponent,
    BoundaryStripComponent,
    ButtonComponent,
    ChipComponent,
    EmptyStateComponent,
    ListRowComponent,
    PageHeaderComponent,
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
  private readonly _navigation = inject(NavigationService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _sheets = inject(BottomSheetService);
  private readonly _dialogs = inject(DialogService);
  private readonly _toast = inject(ToastService);
  private readonly _format = inject(ScheduleFormatService);

  private readonly _loadState = signal<LoadState>('loading');
  private readonly _schedule = signal<Schedule | null>(null);
  private readonly _draft = signal<ScheduleDraft | null>(null);
  private readonly _saving = signal(false);
  private readonly _now = signal<HaNow>(haNow(null));
  private readonly _invalid = signal<{ version: number; violations: ScheduleViolation[] } | null>(null);
  private readonly _conflict = signal<Schedule | null | undefined>(undefined);
  private readonly _selectedBlock = signal<number | null>(null);
  // The room's presence settings for the block sheet; undefined until (or unless) the room could be read, which
  // leaves the sheet's "More options" shown without a specific away temperature.
  private readonly _presenceEnabled = signal<boolean | undefined>(undefined);
  private readonly _awayTemp = signal<number | null>(null);
  private _loadedFor: string | null = null;
  // True while the day view sits on a history entry pushed by openDay (reset whenever the week view shows).
  private _dayPushed = false;

  protected readonly s = inject(STRINGS).schedule;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;

  // Bound from the route parameter `:id` and the `?day=` query parameter (withComponentInputBinding).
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
  protected readonly heading = computed(() => {
    const name = this.roomName();
    return name ?? this.s.title;
  });
  protected readonly min = computed(() => this.room()?.min_target ?? DEFAULT_MIN);
  protected readonly max = computed(() => this.room()?.max_target ?? DEFAULT_MAX);
  protected readonly unit = computed(() => this._store.unit());
  protected readonly activeDay = computed<Weekday | null>(() => {
    const value = this.day();
    return isWeekday(value) ? value : null;
  });
  // IR-13: schedule editing is admin-only; everyone else gets the read-only view and no Save.
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly canEdit = computed(() => this.isAdmin() && !this._saving());
  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly isDirty = computed(() => this._draft()?.isDirty() ?? false);
  protected readonly canUndo = computed(() => this.canEdit() && (this._draft()?.canUndo() ?? false));
  // IR-08: Save is disabled whenever the controls are not live.
  protected readonly canSave = computed(() => this.canEdit() && this.isDirty() && this.live());
  protected readonly today = computed(() => this._now().day);
  protected readonly nowMinutes = computed(() => this._now().minutes);
  protected readonly dayOptions = computed<SegmentOption[]>(() =>
    this._format.weekdays.map(day => ({ value: day, label: this._format.dayShort(day) })),
  );
  protected readonly activeBlocks = computed(() => {
    const day = this.activeDay();
    const draft = this._draft();
    return day === null || draft === null ? null : draft.days()[day];
  });
  protected readonly blockRows = computed(() => {
    const blocks = this.activeBlocks();
    return blocks === null
      ? []
      : toBlockViews(blocks).map(view => ({
        text: this.s.blockRow(this._format.time(view.start), this._format.time(view.end)),
        value: this._format.target(view.target),
      }));
  });
  protected readonly activeDayName = computed(() => {
    const day = this.activeDay();
    return day === null ? '' : this._format.dayLong(day);
  });
  protected readonly selectedBlock = this._selectedBlock.asReadonly();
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
    const day = this.activeDay();
    return this.violationLines().filter(line => line.day === day);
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

    // Back (or any other way to the week view) consumes the pushed entry.
    effect(() => {
      if (this.activeDay() === null)
        this._dayPushed = false;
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

  // --- Navigation within the screen (NAV-10) ---------------------------------------------------------------------
  // Opening a day from the week overview pushes ONE history entry, so Back from the day returns to the week.
  // Switching days inside the day view replaces it, and "All days" pops the pushed entry (history.back) instead of
  // adding another. A day view opened by URL has no pushed entry and falls back to replacing.

  protected openDay(day: Weekday): void {
    if (this.activeDay() !== null) {
      void this._navigation.replaceQueryParamsAsync({ day });
      return;
    }

    // A second tap before the `day` input has updated must not push a second entry.
    if (this._dayPushed)
      return;

    this._dayPushed = true;
    void this._navigation.pushQueryParamsAsync({ day }).then(pushed => {
      if (!pushed)
        this._dayPushed = false;
    });
  }

  protected showWeek(): void {
    if (this._dayPushed && this.activeDay() !== null) {
      this._dayPushed = false;
      this._navigation.historyBack();
      return;
    }

    void this._navigation.replaceQueryParamsAsync({ day: null });
  }

  protected switchDay(value: unknown): void {
    if (isWeekday(value))
      this.openDay(value);
  }

  // --- Draft editing (the strips and sheets call into the draft; nothing is sent until Save) --------------------

  protected onBoundaryStarted(): void {
    this._draft()?.beginGesture();
  }

  protected onBoundaryMoved(move: BoundaryMove): void {
    const day = this.activeDay();
    if (day !== null && this.canEdit())
      this._draft()?.moveBoundary(day, move.index, move.minutes, true);
  }

  protected openBlock(index: number): void {
    const day = this.activeDay();
    const draft = this._draft();
    if (day === null || draft === null || !this.canEdit())
      return;

    const data: BlockSheetData = {
      draft,
      day,
      index,
      min: this.min(),
      max: this.max(),
      unit: this.unit(),
      presenceEnabled: this._presenceEnabled(),
      awayTemp: this._awayTemp(),
    };
    this._selectedBlock.set(index);
    const ref = this._sheets.open<BlockSheetComponent, void, BlockSheetData>(BlockSheetComponent, {
      data,
      ariaLabelledBy: BLOCK_SHEET_TITLE_ID,
    });
    void this._sheets.closedAsync(ref).then(() => this._selectedBlock.set(null));
  }

  // "Add block": a tap on the add zone of the strip splits the block under that time (S-03).
  protected addBoundaryAt(minutes: number): void {
    const day = this.activeDay();
    const blocks = this.activeBlocks();
    if (day === null || blocks === null || !this.canEdit())
      return;

    const index = toBlockViews(blocks).findIndex(view => view.start < minutes && minutes < view.end);
    if (index >= 0)
      this._draft()?.splitBlock(day, index, minutes);
  }

  protected async copyAsync(): Promise<void> {
    const day = this.activeDay();
    const draft = this._draft();
    if (day === null || draft === null || !this.canEdit())
      return;

    const ref = this._sheets.open<CopyDaysSheetComponent, Weekday[], CopyDaysSheetData>(CopyDaysSheetComponent, {
      data: { source: day },
      ariaLabelledBy: COPY_SHEET_TITLE_ID,
    });
    const chosen = await this._sheets.closedAsync(ref);
    if (chosen === undefined || chosen.length === 0)
      return;

    const changed = draft.copyDay(day, chosen);
    if (changed.length === 0)
      return;

    // "Can be undone until saved" (FR-519): the toast offers it while nothing else was edited since.
    const version = draft.version();
    this._toast.show({
      message: this.s.copied(changed.map(target => this._format.dayShort(target)).join(', ')),
      action: {
        label: this.s.copyUndo,
        handler: () => {
          if (draft.version() === version)
            draft.undo();
        },
      },
    });
  }

  protected undo(): void {
    if (this.canEdit())
      this._draft()?.undo();
  }

  // Cancel (S-03): discarding unsaved edits asks first (IR-11, same dialog text as the leave guard).
  protected async cancelAsync(): Promise<void> {
    const draft = this._draft();
    if (!draft?.isDirty())
      return;

    const confirmed = await this._dialogs.confirmAsync({
      title: this.common.discardChangesTitle,
      message: this.common.discardChangesMessage,
      confirmLabel: this.common.discard,
      cancelLabel: this.common.keepEditing,
      destructive: true,
    });
    if (confirmed) {
      draft.discard();
      this._conflict.set(undefined);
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
    const result = await this._api.setScheduleAsync(this.id(), draft.days(), expectedRevision);
    this._saving.set(false);

    if (result.ok && result.value.schedule !== null) {
      this._conflict.set(undefined);
      this._invalid.set(null);
      this.applyLoaded(result.value.schedule);
      this._toast.show({ message: this.s.saved, tone: 'neutral' });
      this.showWeek();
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
    this.applyLoaded(current);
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
    this.applyLoaded(result.value.schedule);
    void this.loadPresenceAsync(id);
  }

  // Quiet and best effort: a failure leaves the block sheet's presence option shown with the generic hint.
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

  private applyLoaded(schedule: Schedule): void {
    this._schedule.set(schedule);
    const draft = this._draft();
    if (draft === null)
      this._draft.set(new ScheduleDraft(schedule.days));
    else
      draft.reset(schedule.days);

    this._loadState.set('ready');
  }
}
