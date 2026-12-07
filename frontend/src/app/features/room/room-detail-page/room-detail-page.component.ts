import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { OverrideEnd, Target } from '../../../core/api/models/common';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { RoomCommandService } from '../../../core/state/room-command.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import {
  ButtonComponent,
  EmptyStateComponent,
  IconButtonComponent,
  LinkButtonComponent,
  IconComponent,
  ListRowComponent,
  PageHeaderComponent,
  SkeletonComponent,
  ToastService,
  Tone,
} from '../../../shared/ui';
import { DurationPickerComponent } from '../duration-picker/duration-picker.component';
import { MAX_DURATION_MIN, MIN_DURATION_MIN, normalizeEnd, sameEnd } from '../duration-picker/end-choice';
import { injectNow } from '../now';
import { formatCurrent, formatDuration, formatTarget, formatWhen, minutesUntil, spokenTarget } from '../room-format';
import {
  allZonesUnavailable,
  isBoost,
  isReadingStale,
  isRoomDisabled,
  pendingToneForTarget,
  roomGlyph,
  roomStatus,
  roomTone,
} from '../room-status';
import { TemperatureDialComponent } from '../temperature-dial/temperature-dial.component';

type View = 'loading' | 'missing' | 'room';

// S-02 Room detail (05 § S-02). The dial is the one primary control; the page sends intents only and shows what the
// server reports (IR-01). Every command goes through RoomCommandService: optimistic value, rollback with a toast,
// one command in flight per room (IR-06, IR-07). Controls are disabled unless live (IR-08) and for view-only users.
@Component({
  selector: 'hw-room-detail-page',
  imports: [
    ButtonComponent,
    DurationPickerComponent,
    EmptyStateComponent,
    IconButtonComponent,
    LinkButtonComponent,
    IconComponent,
    ListRowComponent,
    PageHeaderComponent,
    SkeletonComponent,
    TemperatureDialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-detail-page.component.html',
  styleUrl: './room-detail-page.component.less',
})
export class RoomDetailPageComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _commands = inject(RoomCommandService);
  private readonly _ui = inject(UiStateService);
  private readonly _toast = inject(ToastService);
  private readonly _router = inject(Router);
  private readonly _now = injectNow();

  private readonly _userChoice = signal<OverrideEnd | null>(null);
  private readonly _policy = signal<OverrideEnd | null>(null);
  private readonly _boostMinutes = signal<number | null>(null);
  private readonly _archivedName = signal<string | null>(null);
  private readonly _resuming = signal(false);
  private readonly _boosting = signal(false);
  private readonly _restoring = signal(false);
  private _lookedUpFor: string | null = null;
  private _policyFor: string | null = null;
  private _lastOverrideSignature: string | undefined;

  protected readonly s = inject(STRINGS);
  protected readonly paths = APP_PATHS;

  // Bound from the route parameter `:id` (router withComponentInputBinding).
  public readonly id = input<string>('');

  protected readonly room = computed(() => this._store.roomById(this.id()));
  protected readonly unit = this._store.unit;
  protected readonly isAdmin = this._store.isAdmin;
  protected readonly archivedName = this._archivedName.asReadonly();

  protected readonly view = computed<View>(() => {
    if (this.room() !== undefined)
      return 'room';

    return this._store.hasData() ? 'missing' : 'loading';
  });

  // IR-08 / FR-526 / FR-529: live connection and a user who may control.
  protected readonly canAct = computed(() => this._ui.controlsLive() && this._store.canControl());
  protected readonly viewOnly = computed(() => this._store.userKnown() && !this._store.canControl());
  protected readonly roomDisabled = computed(() => {
    const room = this.room();
    return room !== undefined && isRoomDisabled(room);
  });
  protected readonly unavailable = computed(() => {
    const room = this.room();
    return room !== undefined && allZonesUnavailable(room);
  });
  protected readonly boostActive = computed(() => {
    const room = this.room();
    return room !== undefined && isBoost(room);
  });

  // The target shown on the dial: the optimistic value while a command is pending, else the server's (IR-06).
  protected readonly shownTarget = computed<Target | null>(() => {
    const room = this.room();
    if (room === undefined)
      return null;

    return this._commands.optimisticValue<Target>(room.room_id) ?? room.effective_target;
  });
  protected readonly dialDisabled = computed(
    () => !this.canAct() || this.roomDisabled() || this.unavailable() || this.shownTarget() === null,
  );
  // IR-06: the tone of the command in flight for this room (null when idle); the dial pulses in it.
  protected readonly pendingTone = computed<Tone | null>(() => {
    const room = this.room();
    return room === undefined ? null : this._commands.pendingTone(room.room_id);
  });

  protected readonly status = computed(() => {
    const room = this.room();
    if (room === undefined)
      return null;

    return roomStatus(room, this.s, { unit: this.unit(), timeZone: this._store.timeZone(), now: this._now() });
  });
  protected readonly glyph = computed(() => {
    const room = this.room();
    return room === undefined ? null : roomGlyph(room);
  });
  protected readonly statusText = computed(() => {
    const status = this.status();
    return status === null ? null : this.s.room.statusJoin(status.headline, status.detail);
  });
  // The same one-accent-per-state mapping as the home tile (roomTone); a dial that cannot be used because controls are
  // not live, the user may only view or the room is disabled is shown as stale. An unavailable room keeps its alert.
  protected readonly dialTone = computed<Tone>(() => {
    const room = this.room();
    if (room === undefined || !this.canAct() || this.roomDisabled() || this.shownTarget() === null)
      return 'stale';

    return roomTone(room);
  });
  protected readonly currentText = computed(() => {
    const room = this.room();
    return room === undefined ? '' : formatCurrent(room.current_temperature, this.unit(), this.s);
  });
  protected readonly currentSpoken = computed(() => {
    const room = this.room();
    if (room === undefined || room.current_temperature === null)
      return this.s.common.unknownTemperature;

    return spokenTarget(room.current_temperature, this.unit(), this.s);
  });
  protected readonly readingStale = computed(() => {
    const room = this.room();
    return room !== undefined && isReadingStale(room, this._now());
  });
  protected readonly humidityText = computed(() => {
    const room = this.room();
    return room === undefined || room.humidity === null
      ? null
      : this.s.room.humidity(String(Math.round(room.humidity)));
  });

  // IR-16: a note when the browser's time zone differs from Home Assistant's.
  protected readonly timeZoneNote = computed(() => {
    const zone = this._store.timeZone();
    if (zone === null)
      return null;

    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone === zone ? null : this.s.room.timeZoneNote(zone);
    } catch {
      return null;
    }
  });

  // IR-26: the duration picker. Shown only when the dial is usable and boost is not active.
  protected readonly pickerVisible = computed(() => !this.dialDisabled() && !this.boostActive());
  private readonly _overrideChoice = computed(() => this.overrideChoiceAt(this._now()));
  protected readonly choice = computed<OverrideEnd | null>(
    () => this._userChoice() ?? this._overrideChoice() ?? this._policy(),
  );
  protected readonly choiceForSheet = computed<OverrideEnd>(() => this.choice() ?? { type: 'until_next_block' });
  protected readonly chipLabel = computed(() => this.buildChipLabel());
  protected readonly timeZone = computed(() => this._store.timeZone());

  // Issue 2: while a boost is active the control shows the time left (from the server's override end, as the status
  // line does) and cannot be pressed again; it is available again once the boost ends, is resumed or is replaced.
  protected readonly boostLabel = computed(() => {
    const room = this.room();
    if (room !== undefined && this.boostActive()) {
      const endsAt = room.override?.ends_at ?? null;
      return endsAt === null
        ? this.s.room.boostActive
        : this.s.room.boostLeft(formatDuration(minutesUntil(endsAt, this._now()), this.s));
    }

    const minutes = this._boostMinutes();
    return minutes === null ? this.s.room.boost : this.s.room.boostFor(formatDuration(minutes, this.s));
  });
  protected readonly boostDisabled = computed(() => !this.canAct() || this.roomDisabled() || this.boostActive());
  protected readonly hasOverride = computed(() => this.room()?.override != null);
  protected readonly resuming = this._resuming.asReadonly();
  protected readonly boosting = this._boosting.asReadonly();
  protected readonly restoring = this._restoring.asReadonly();

  constructor() {
    // The chip starts at the room policy and follows the override's own end while one is active (IR-26): a change in
    // the override replaces what the user picked.
    effect(() => {
      const room = this.room();
      const signature = room?.override
        ? `${room.override.end_type}|${room.override.ends_at ?? ''}|${room.override.source}`
        : '';
      untracked(() => {
        if (this._lastOverrideSignature !== undefined && this._lastOverrideSignature !== signature)
          this._userChoice.set(null);

        this._lastOverrideSignature = signature;
      });
    });

    // The room policy (rooms/get) and the boost length (settings/get) are read once the connection is live; the
    // policy is read again when the room's configuration changes.
    effect(() => {
      const live = this._ui.controlsLive();
      const hasRoom = this.room() !== undefined;
      const id = this.id();
      const change = this._store.configChange();
      untracked(() => {
        if (!live || !hasRoom)
          return;

        if (this._policyFor !== id || (change?.what === 'rooms' && change.ids.includes(id)))
          void this.loadPolicyAsync(id);

        if (this._boostMinutes() === null)
          void this.loadBoostMinutesAsync();
      });
    });

    // NAV-02: an unknown room id may be an archived room (admins can list those).
    effect(() => {
      const missing = this.view() === 'missing';
      const id = this.id();
      const admin = this.isAdmin();
      const live = this._ui.controlsLive();
      untracked(() => {
        if (missing && admin && live && this._lookedUpFor !== id) {
          this._lookedUpFor = id;
          this._archivedName.set(null);
          void this.lookUpArchivedAsync(id);
        }
      });
    });
  }

  // --- Commands ---------------------------------------------------------------------------------------------

  // The dial or − / + committed a value (IR-02, IR-03).
  protected onCommitted(target: Target): void {
    void this.sendTargetAsync(target, this.endForSend(), false);
  }

  // A duration was picked in the sheet (IR-26). With an override active the current target is sent again with the new
  // end; otherwise it only sets the end of the next change.
  protected onEndChosen(end: OverrideEnd): void {
    const room = this.room();
    this._userChoice.set(end);
    if (room === undefined || room.override === null || isBoost(room) || this.dialDisabled())
      return;

    const target = this.shownTarget();
    if (target !== null)
      void this.sendTargetAsync(target, this.sendableEnd(end), true);
  }

  protected resume(): void {
    const room = this.room();
    if (room === undefined || !this.canAct())
      return;

    this._resuming.set(true);
    void this._commands
      .submit(room.room_id, {
        // Resume heads for the schedule: the neutral tone.
        pendingTone: 'neutral',
        send: () => this._api.resumeRoomAsync(room.room_id),
        onRollback: error => this.showFailure(room.name, error, this.s.room.resumeFailed(room.name)),
      })
      .finally(() => this._resuming.set(false));
  }

  protected boost(): void {
    const room = this.room();
    if (room === undefined || this.boostDisabled())
      return;

    this._boosting.set(true);
    void this._commands
      .submit(room.room_id, {
        pendingTone: 'manual',
        send: () => this._api.startBoostAsync(room.room_id),
        onRollback: error => this.showFailure(room.name, error, this.s.room.boostFailed(room.name)),
      })
      .finally(() => this._boosting.set(false));
  }

  protected goToSettings(): void {
    void this._router.navigateByUrl(APP_PATHS.roomSettings(this.id()));
  }

  protected async restoreAsync(): Promise<void> {
    const name = this._archivedName();
    if (name === null || this._restoring())
      return;

    this._restoring.set(true);
    const result = await this._api.restoreRoomAsync(this.id());
    this._restoring.set(false);
    if (!result.ok) {
      this._toast.show({
        message: this.s.errors.forCode(result.error.code) || this.s.room.restoreFailed,
        tone: 'alert',
      });
      return;
    }

    this._toast.show({ message: this.s.room.restored(name) });
    await this._router.navigateByUrl(APP_PATHS.home);
  }

  // --- Internals --------------------------------------------------------------------------------------------

  private async sendTargetAsync(
    target: Target,
    end: OverrideEnd | undefined,
    resetChoiceOnFail: boolean,
  ): Promise<void> {
    const room = this.room();
    if (room === undefined || !this.canAct())
      return;

    await this._commands.submit(room.room_id, {
      optimistic: target,
      pendingTone: pendingToneForTarget(target),
      send: () => this._api.setOverrideAsync(room.room_id, target, end),
      onRollback: error => {
        if (resetChoiceOnFail)
          this._userChoice.set(null);

        const current = this._store.roomById(room.room_id)?.effective_target ?? null;
        const value = formatTarget(current, this.unit(), this.s);
        this.showFailure(room.name, error, this.s.errors.notSent(room.name, value));
      },
    });
  }

  // IR-06: "Not sent – Living room is still 21°"; specific codes get their own text (04 § Conventions).
  private showFailure(_name: string, error: ApiError, notSent: string): void {
    switch (error.code) {
      case 'invalid_target':
      case 'unauthorized':
      case 'room_disabled':
      case 'room_not_found':
        this._toast.show({ message: `${notSent}. ${this.s.errors.forCode(error.code)}`, tone: 'alert' });
        return;
      default:
        this._toast.show({ message: notSent, tone: 'alert' });
    }
  }

  // IR-26: the end the chip stands for, evaluated now. Omitted when it is the room's default so the server applies the
  // room policy.
  private endForSend(): OverrideEnd | undefined {
    const choice = this._userChoice() ?? this.overrideChoiceAt(Date.now()) ?? null;
    return choice === null ? undefined : this.sendableEnd(choice);
  }

  private sendableEnd(choice: OverrideEnd): OverrideEnd | undefined {
    const policy = this._policy();
    if (policy !== null && sameEnd(choice, policy))
      return undefined;

    return normalizeEnd(choice);
  }

  // The end of the active (non-boost) override as a choice. A fixed duration only has an end time on the wire, so
  // its remaining minutes (15–720) stand for it.
  private overrideChoiceAt(now: number): OverrideEnd | null {
    const room = this.room();
    const override = room?.override ?? null;
    if (room === undefined || override === null || isBoost(room))
      return null;

    switch (override.end_type) {
      case 'until_resumed':
        return { type: 'until_resumed' };
      case 'until_next_block':
        return { type: 'until_next_block' };
      case 'fixed_duration': {
        const remaining =
          override.ends_at === null ? (this._policy()?.duration_min ?? 120) : minutesUntil(override.ends_at, now);
        return {
          type: 'fixed_duration',
          duration_min: Math.min(MAX_DURATION_MIN, Math.max(MIN_DURATION_MIN, Math.round(remaining))),
        };
      }
    }
  }

  private buildChipLabel(): string {
    const room = this.room();
    const choice = this.choice();
    if (room === undefined || choice === null)
      return this.s.room.endPolicyDefault;

    const derived = this._userChoice() === null && this._overrideChoice() !== null;
    const endsAt = room.override?.ends_at ?? null;
    const timeZone = this._store.timeZone();
    const now = this._now();
    switch (choice.type) {
      case 'until_resumed':
        return this.s.room.endUntilIResume;
      case 'until_next_block': {
        const at = derived ? endsAt : (room.next_change?.at ?? null);
        return at === null ? this.s.room.endUntilNext : this.s.room.endUntilTime(formatWhen(at, now, timeZone));
      }
      case 'fixed_duration':
        if (derived && endsAt !== null)
          return this.s.room.endUntilTime(formatWhen(endsAt, now, timeZone));

        return this.s.room.endForDuration(formatDuration(choice.duration_min ?? 0, this.s));
    }
  }

  private async loadPolicyAsync(id: string): Promise<void> {
    this._policyFor = id;
    const result = await this._api.getRoomAsync(id);
    if (!result.ok || this.id() !== id)
      return;

    let policy = result.value.room.override_policy;
    if (policy === null) {
      // "Use household default": the room follows the current household default.
      const settings = await this._api.getSettingsAsync();
      if (!settings.ok || this.id() !== id)
        return;

      policy = settings.value.settings.general.default_override_policy;
    }

    this._policy.set(normalizeEnd(policy));
  }

  private async loadBoostMinutesAsync(): Promise<void> {
    const result = await this._api.getSettingsAsync();
    if (result.ok)
      this._boostMinutes.set(result.value.settings.general.boost_duration_min);
  }

  private async lookUpArchivedAsync(id: string): Promise<void> {
    const result = await this._api.listRoomsAsync(true);
    if (!result.ok || this.id() !== id)
      return;

    const archived = result.value.rooms.find(room => room.id === id && room.deleted_at !== null);
    this._archivedName.set(archived?.name ?? null);
  }
}
