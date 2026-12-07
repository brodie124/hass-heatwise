import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { ApiError, conflictCurrent, isUnauthorized } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { RoomCreateParams, RoomUpdateFields } from '../../../core/api/models/commands';
import { EntityCandidates, Room, Schedule } from '../../../core/api/models/config';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { SettingsCacheService } from '../../../core/state/settings-cache.service';
import {
  BannerComponent,
  ButtonComponent,
  CheckboxComponent,
  DialogService,
  EmptyStateComponent,
  FormFieldComponent,
  OptionValue,
  PageHeaderComponent,
  SelectComponent,
  SelectOption,
  SkeletonComponent,
  TextFieldComponent,
  ToastService,
} from '../../../shared/ui';
import { MAX_NAME_LENGTH, nameInUse } from '../model/room-helpers';

type Phase = 'loading' | 'ready' | 'failed' | 'missing' | 'archived' | 'working' | 'step2-failed';

// A name made of spaces only is empty (04: 1-50 characters after trimming).
function requiredTrimmed(control: { value: unknown }): ValidationErrors | null {
  return typeof control.value === 'string' && control.value.trim().length === 0 ? { required: true } : null;
}

// S-06 Split room (05 § S-06, FR-109, 04 § Operations "Split room"): moves some thermostats (and sensors) of an active
// room into a new room that starts with a copy of the schedule and settings. There is no `rooms/split` command, so the
// page runs the client sequence: step 1 `rooms/update` on the source (with `expected_revision`), step 2 `rooms/create`
// for the new room, step 3 `rooms/update` of `preheat_level` where it is not the default. The name is checked before
// anything starts. If step 2 fails the thermostats are in no room, so the page stays on a persistent notice with Retry
// and Undo (re-adding them to the source room). The Tado fallback schedule copy (`schedules/set` with kind=fallback) is
// a P2 command and is not part of the MVP UI (design decision).
@Component({
  selector: 'hw-split-room-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    CheckboxComponent,
    EmptyStateComponent,
    FormFieldComponent,
    PageHeaderComponent,
    ReactiveFormsModule,
    SelectComponent,
    SkeletonComponent,
    TextFieldComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './split-room-page.component.html',
  styleUrl: './split-room-page.component.less',
})
export class SplitRoomPageComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _dialogs = inject(DialogService);
  private readonly _toast = inject(ToastService);
  private readonly _navigation = inject(NavigationService);

  private readonly _phase = signal<Phase>('loading');
  private readonly _room = signal<Room | null>(null);
  private readonly _schedule = signal<Schedule | null>(null);
  private readonly _candidates = signal<EntityCandidates | null>(null);
  private readonly _otherRooms = signal<readonly Room[]>([]);
  private readonly _moved = signal<readonly string[]>([]);
  private readonly _movedTemperature = signal(false);
  private readonly _movedHumidity = signal(false);
  private readonly _tick = signal(0);
  private readonly _nameConflictFor = signal<string | null>(null);
  private readonly _touched = signal(false);
  // Between step 1 and step 2: the source room as step 1 left it (its revision is needed to undo).
  private readonly _sourceAfter = signal<Room | null>(null);
  private readonly _step2Error = signal<string | null>(null);
  private _loadedFor: string | null = null;

  protected readonly s = inject(STRINGS).rooms;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly maxNameLength = MAX_NAME_LENGTH;
  protected readonly nameErrors = {
    required: this.s.nameRequired,
    maxlength: this.s.nameTooLong(MAX_NAME_LENGTH),
  };

  // Bound from the route parameter `:id` (router withComponentInputBinding).
  public readonly id = input<string>('');

  protected readonly name = new FormControl('', {
    nonNullable: true,
    validators: [
      requiredTrimmed,
      Validators.maxLength(MAX_NAME_LENGTH),
    ],
  });
  protected readonly areaId = new FormControl<OptionValue>(null);

  protected readonly phase = this._phase.asReadonly();
  protected readonly room = this._room.asReadonly();
  protected readonly moved = this._moved.asReadonly();
  protected readonly step2Error = this._step2Error.asReadonly();
  protected readonly backUrl = computed(() => APP_PATHS.manageRoom(this.id()));
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  // IR-08 / DF-03: nothing is sent unless the UI is live and the user is an admin.
  protected readonly canAct = computed(() => this.isAdmin() && this._ui.controlsLive() && this._phase() !== 'working');
  protected readonly frozen = computed(() => this._phase() === 'step2-failed' || this._phase() === 'working');

  protected readonly zones = computed(() => {
    const names = new Map(
      (this._candidates()?.climates ?? []).map(climate => [
        climate.entity_id,
        climate.name,
      ] as const),
    );
    return (this._room()?.zones ?? []).map(zone => ({
      entityId: zone.entity_id,
      name: names.get(zone.entity_id) ?? zone.entity_id,
    }));
  });
  protected readonly movedNames = computed(() =>
    this.zones()
      .filter(zone => this._moved().includes(zone.entityId))
      .map(zone => zone.name)
      .join(', '),
  );
  protected readonly temperatureSensor = computed(() => this.sensorOf('temperature'));
  protected readonly humiditySensor = computed(() => this.sensorOf('humidity'));
  protected readonly areaOptions = computed<SelectOption[]>(() => [
    { value: null, label: this.s.noArea },
    ...(this._candidates()?.areas ?? []).map(area => ({ value: area.area_id, label: area.name })),
  ]);

  protected readonly movedCount = computed(() => this._moved().length);
  protected readonly stayCount = computed(() => (this._room()?.zones.length ?? 0) - this._moved().length);
  protected readonly zonesError = computed<string | null>(() => {
    if (!this._touched())
      return null;

    if (this.movedCount() < 1)
      return this.s.splitMoveMin;

    return this.stayCount() < 1 ? this.s.splitStayMin : null;
  });
  // The name is checked against the active rooms before anything starts (04 § Operations).
  protected readonly nameError = computed<string | null>(() => {
    this._tick();
    const value = this.name.value.trim();
    if (value === '')
      return null;

    const taken = nameInUse(value, this._otherRooms()) || this._nameConflictFor() === value.toLowerCase();
    return taken ? this.s.splitNameTaken : null;
  });
  protected readonly canStart = computed(() => {
    this._tick();
    return (
      this.canAct()
      && this._phase() === 'ready'
      && this.movedCount() >= 1
      && this.stayCount() >= 1
      && this.name.valid
      && this.nameError() === null
    );
  });

  constructor() {
    this.name.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this._tick.update(tick => tick + 1));

    // DF-02: the lists load when the page opens; a read needs a live connection.
    effect(() => {
      const id = this.id();
      const live = this._ui.controlsLive();
      untracked(() => {
        if (live && this._loadedFor !== id)
          void this.loadAsync(id);
      });
    });
  }

  protected retryLoad(): void {
    this._loadedFor = null;
    void this.loadAsync(this.id());
  }

  protected isMoved(entityId: string): boolean {
    return this._moved().includes(entityId);
  }

  protected toggleZone(entityId: string, checked: boolean): void {
    this._touched.set(true);
    const current = this._moved();
    this._moved.set(
      checked ? [
        ...current.filter(id => id !== entityId),
        entityId,
      ] : current.filter(id => id !== entityId),
    );
  }

  protected movedTemperature(): boolean {
    return this._movedTemperature();
  }

  protected movedHumidity(): boolean {
    return this._movedHumidity();
  }

  protected setMovedTemperature(checked: boolean): void {
    this._movedTemperature.set(checked);
  }

  protected setMovedHumidity(checked: boolean): void {
    this._movedHumidity.set(checked);
  }

  // --- The split sequence --------------------------------------------------------------------------------------

  protected async startAsync(): Promise<void> {
    this.name.markAsTouched();
    this._touched.set(true);
    const room = this._room();
    if (room === null || !this.canStart())
      return;

    // 05 S-06: "Move 2 thermostats to the new room Study? It starts with a copy of the schedule and settings of Upstairs."
    const confirmed = await this._dialogs.confirmAsync({
      title: this.s.splitConfirmTitle,
      message: this.s.splitConfirm(this.movedCount(), this.name.value.trim(), room.name),
      confirmLabel: this.s.splitStart,
      cancelLabel: this.common.cancel,
    });
    if (!confirmed || !this.canStart())
      return;

    await this.stepOneAsync(room);
  }

  // Step 2 again after a failure (the name may have been changed to clear a `name_conflict`).
  protected async retryAsync(): Promise<void> {
    const room = this._room();
    if (room === null || this._phase() !== 'step2-failed' || !this.isAdmin() || !this._ui.controlsLive())
      return;

    this.name.markAsTouched();
    if (this.name.invalid)
      return;

    await this.stepTwoAsync(room);
  }

  // Puts the thermostats and sensors back into the source room (04: "Undo (re-adding the zones and sensors to the
  // source room with heatwise/rooms/update)").
  protected async undoAsync(): Promise<void> {
    const room = this._room();
    const after = this._sourceAfter();
    if (
      room === null
      || after === null
      || this._phase() !== 'step2-failed'
      || !this.isAdmin()
      || !this._ui.controlsLive()
    )
      return;

    this._phase.set('working');
    const fields: RoomUpdateFields = {
      zones: room.zones,
      sensors: room.sensors,
      zone_write_mode: room.zone_write_mode,
      primary_zone: room.primary_zone,
    };
    const result = await this._api.updateRoomAsync(room.id, fields, after.revision);
    this.invalidateRooms(room.id);
    if (result.ok) {
      this._room.set(result.value.room);
      this._sourceAfter.set(null);
      this._step2Error.set(null);
      this.resetSelection();
      this._phase.set('ready');
      this._toast.show({ message: this.s.splitUndone, tone: 'neutral' });
      return;
    }

    this._phase.set('step2-failed');
    this._toast.show({
      message: isUnauthorized(result.error) ? this.errors.unauthorized : this.s.splitUndoFailed,
      tone: 'alert',
    });
  }

  // A split changes the set of rooms and the split room itself: whatever the outcome, drop what is cached.
  private invalidateRooms(roomId: string): void {
    this._cache.invalidateRooms();
    this._cache.invalidateRoom(roomId);
  }

  private async stepOneAsync(room: Room): Promise<void> {
    const moved = new Set(this._moved());
    const remaining = room.zones.filter(zone => !moved.has(zone.entity_id));
    // A primary zone that moves leaves the source on "all" (04 § Operations step 1).
    const primaryMoved = room.primary_zone !== null && moved.has(room.primary_zone);
    const fields: RoomUpdateFields = {
      zones: remaining,
      sensors: {
        temperature: this._movedTemperature() ? null : room.sensors.temperature,
        humidity: this._movedHumidity() ? null : room.sensors.humidity,
        window_contacts: room.sensors.window_contacts,
      },
    };
    if (primaryMoved) {
      fields.zone_write_mode = 'all';
      fields.primary_zone = null;
    }

    this._phase.set('working');
    const result = await this._api.updateRoomAsync(room.id, fields, room.revision);
    this.invalidateRooms(room.id);
    if (!result.ok) {
      this._phase.set('ready');
      this.handleStepOneError(result.error);
      return;
    }

    this._sourceAfter.set(result.value.room);
    await this.stepTwoAsync(room);
  }

  private async stepTwoAsync(room: Room): Promise<void> {
    const schedule = this._schedule();
    const moved = new Set(this._moved());
    const newName = this.name.value.trim();
    const params: RoomCreateParams = {
      name: newName,
      zones: room.zones.filter(zone => moved.has(zone.entity_id)),
      area_id: typeof this.areaId.value === 'string' ? this.areaId.value : null,
      // The new room takes a copy of the source's settings (04 § Operations step 2).
      // A room that uses the household default has no policy: omitted, so the new room inherits it too.
      override_policy: room.override_policy ?? undefined,
      away_temp: room.away_temp,
      presence_enabled: room.presence_enabled,
      window_enabled: room.window_enabled,
      preheat_enabled: room.preheat_enabled,
    };
    const temperature = this._movedTemperature() ? room.sensors.temperature : null;
    const humidity = this._movedHumidity() ? room.sensors.humidity : null;
    if (temperature !== null || humidity !== null)
      params.sensors = { temperature, humidity };

    if (schedule !== null)
      params.schedule = schedule.days;

    this._phase.set('working');
    const created = await this._api.createRoomAsync(params);
    this.invalidateRooms(room.id);
    if (!created.ok) {
      this.handleStepTwoError(created.error);
      return;
    }

    // Step 3, only where needed: the preheat level when it is not the default.
    if (room.preheat_level !== 'comfort') {
      const level = await this._api.updateRoomAsync(created.value.room.id, { preheat_level: room.preheat_level });
      if (!level.ok)
        this._toast.show({ message: this.s.splitStep3Failed, tone: 'alert' });
    }

    this._toast.show({ message: this.s.splitDone(created.value.room.name), tone: 'neutral' });
    this._sourceAfter.set(null);
    this._phase.set('ready');
    await this._navigation.goBackAsync(APP_PATHS.manageRooms);
  }

  private handleStepOneError(error: ApiError): void {
    // Nothing was changed: the source room keeps its thermostats.
    if (error.code === 'revision_conflict') {
      const current = conflictCurrent<Room>(error);
      if (current !== null) {
        this._room.set(current);
        this.resetSelection();
      }
      this._toast.show({ message: this.s.splitSourceStale, tone: 'alert' });
      return;
    }

    this._toast.show({
      message: isUnauthorized(error) ? this.errors.unauthorized : this.s.splitStep1Failed,
      tone: 'alert',
    });
  }

  private handleStepTwoError(error: ApiError): void {
    if (error.code === 'name_conflict')
      this._nameConflictFor.set(this.name.value.trim().toLowerCase());

    this._step2Error.set(error.code === 'name_conflict' ? this.s.splitNameTaken : this.errors.forCode(error.code));
    this._phase.set('step2-failed');
  }

  // --- Loading -------------------------------------------------------------------------------------------------

  private async loadAsync(id: string): Promise<void> {
    this._loadedFor = id;
    this._phase.set('loading');
    const [
      room,
      candidates,
      rooms,
    ] = await Promise.all([
      this._api.getRoomAsync(id),
      this._api.getEntityCandidatesAsync(),
      this._api.listRoomsAsync(),
    ]);
    if (!room.ok) {
      this._loadedFor = null;
      this._phase.set(room.error.code === 'room_not_found' ? 'missing' : 'failed');
      return;
    }
    if (!candidates.ok || !rooms.ok) {
      this._loadedFor = null;
      this._phase.set('failed');
      return;
    }

    this._room.set(room.value.room);
    this._schedule.set(room.value.schedule);
    this._candidates.set(candidates.value);
    this._otherRooms.set(rooms.value.rooms);
    this.resetSelection();
    // A split is for active rooms only (05 URL routes).
    this._phase.set(room.value.room.deleted_at === null ? 'ready' : 'archived');
  }

  private resetSelection(): void {
    this._moved.set([]);
    this._movedTemperature.set(false);
    this._movedHumidity.set(false);
    this._touched.set(false);
    this._nameConflictFor.set(null);
    this._tick.update(tick => tick + 1);
  }

  private sensorOf(kind: 'temperature' | 'humidity'): { entityId: string; name: string } | null {
    const entityId = this._room()?.sensors[kind];
    if (entityId === null || entityId === undefined)
      return null;

    const candidates =
      kind === 'temperature'
        ? (this._candidates()?.temperature_sensors ?? [])
        : (this._candidates()?.humidity_sensors ?? []);
    return { entityId, name: candidates.find(candidate => candidate.entity_id === entityId)?.name ?? entityId };
  }
}
