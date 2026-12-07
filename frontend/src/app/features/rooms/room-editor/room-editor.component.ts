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
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router } from '@angular/router';
import { ApiError, conflictCurrent, isUnauthorized } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { RoomCreateParams, RoomUpdateFields } from '../../../core/api/models/commands';
import { EntityCandidate, EntityCandidates, Room, RoomZone } from '../../../core/api/models/config';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { SettingsCacheService } from '../../../core/state/settings-cache.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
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
  ToggleComponent,
} from '../../../shared/ui';
import { RoomEditorSeed, RoomEditorSeedService } from '../model/room-editor-seed.service';
import {
  MAX_NAME_LENGTH,
  MAX_ZONES,
  MIN_ZONES,
  ZoneChoice,
  ZoneProfile,
  archiveExpiry,
  formatDate,
  groupByArea,
} from '../model/room-helpers';
import {
  ROOM_CONFLICT_MESSAGE_ID,
  ROOM_CONFLICT_TITLE_ID,
  RoomConflictChoice,
  RoomConflictDialogComponent,
} from './room-conflict-dialog.component';

type LoadState = 'loading' | 'ready' | 'failed' | 'missing';

// A name made of spaces only is empty (04: 1-50 characters after trimming).
function requiredTrimmed(control: AbstractControl): ValidationErrors | null {
  return typeof control.value === 'string' && control.value.trim().length === 0 ? { required: true } : null;
}

const asId = (value: OptionValue): string | null => (typeof value === 'string' && value !== '' ? value : null);

// The room editor body shared by `/settings/rooms/new` and `/settings/rooms/:id` (S-06, FR-104..FR-108, DF-02,
// NAV-09). `roomId` null = create. The candidate lists load when the editor opens and are never kept (DF-02).
// Save sends `rooms/create`, or `rooms/update` with the loaded `revision` as `expected_revision`;
// `revision_conflict` offers Reload / Overwrite. An archived room opens as a read-only restore view.
@Component({
  selector: 'hw-room-editor',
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
    ToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-editor.component.html',
  styleUrl: './room-editor.component.less',
})
export class RoomEditorComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _navigation = inject(NavigationService);
  private readonly _router = inject(Router);
  private readonly _dialogs = inject(DialogService);
  private readonly _toast = inject(ToastService);
  private readonly _seeds = inject(RoomEditorSeedService);

  private readonly _loadState = signal<LoadState>('loading');
  private readonly _room = signal<Room | null>(null);
  private readonly _candidates = signal<EntityCandidates | null>(null);
  private readonly _seed = signal<RoomEditorSeed | null>(null);
  private readonly _selected = signal<readonly string[]>([]);
  private readonly _profiles = signal<Readonly<Record<string, ZoneProfile>>>({});
  private readonly _tick = signal(0);
  private readonly _baseline = signal<string | null>(null);
  private readonly _saving = signal(false);
  private readonly _busy = signal(false);
  private readonly _retentionDays = signal<number | null>(null);
  private readonly _zonesTouched = signal(false);
  private readonly _nameConflictFor = signal<string | null>(null);
  private readonly _zonesErrorFor = signal<{ key: string; message: string } | null>(null);
  private readonly _formError = signal<string | null>(null);
  private _loadedFor: string | null | undefined = undefined;

  protected readonly s = inject(STRINGS).rooms;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly maxNameLength = MAX_NAME_LENGTH;
  protected readonly nameErrors = {
    required: this.s.nameRequired,
    maxlength: this.s.nameTooLong(MAX_NAME_LENGTH),
  };

  // Bound by the page: null creates a room, a UUID edits (or restores) one.
  public readonly roomId = input<string | null>(null);
  // Registry key for the unsaved-changes guard (NAV-09) and the SW-09 deferral.
  public readonly unsavedChangesKey = input.required<string>();

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [
        requiredTrimmed,
        Validators.maxLength(MAX_NAME_LENGTH),
      ],
    }),
    areaId: new FormControl<OptionValue>(null),
    enabled: new FormControl(true, { nonNullable: true }),
    temperatureSensor: new FormControl<OptionValue>(null),
    humiditySensor: new FormControl<OptionValue>(null),
    writeMode: new FormControl<OptionValue>('all'),
    primaryZone: new FormControl<OptionValue>(null),
  });

  protected readonly loadState = this._loadState.asReadonly();
  protected readonly saving = this._saving.asReadonly();
  protected readonly busy = this._busy.asReadonly();
  protected readonly formError = this._formError.asReadonly();
  protected readonly isCreate = computed(() => this.roomId() === null);
  protected readonly room = this._room.asReadonly();
  protected readonly isArchived = computed(() => this._room()?.deleted_at != null);
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly live = computed(() => this._ui.controlsLive());
  // IR-08 / DF-03: nothing is sent unless the UI is live and the user is an admin.
  protected readonly canAct = computed(() => this.isAdmin() && this.live() && !this._saving() && !this._busy());
  protected readonly selected = this._selected.asReadonly();
  protected readonly heading = computed(() => {
    if (this.isCreate())
      return this.s.newTitle;

    return this.isArchived() ? this.s.archivedTitle : this.s.editTitle;
  });
  protected readonly backUrl = APP_PATHS.manageRooms;

  // --- Zones ---------------------------------------------------------------------------------------------------

  protected readonly choices = computed<ZoneChoice[]>(() => {
    const own = this._room();
    const found = new Map<string, ZoneChoice>();
    for (const climate of this._candidates()?.climates ?? []) {
      found.set(climate.entity_id, {
        entityId: climate.entity_id,
        name: climate.name,
        deviceName: climate.device_name,
        areaId: climate.area_id,
        areaName: climate.area_name,
        suggestedProfile: climate.suggested_profile,
        assignedRoomId: climate.assigned_room_id === own?.id ? null : climate.assigned_room_id,
      });
    }
    // A zone the room already has but discovery no longer lists (unavailable, renamed) stays visible and removable.
    for (const zone of own?.zones ?? []) {
      if (!found.has(zone.entity_id)) {
        found.set(zone.entity_id, {
          entityId: zone.entity_id,
          name: zone.entity_id,
          deviceName: null,
          areaId: null,
          areaName: null,
          suggestedProfile: zone.profile,
          assignedRoomId: null,
        });
      }
    }
    return [
      ...found.values(),
    ];
  });
  protected readonly zoneGroups = computed(() => groupByArea(this.choices()));
  protected readonly selectedChoices = computed(() => {
    const byId = new Map(this.choices().map(choice => [
      choice.entityId,
      choice,
    ] as const));
    return this._selected()
      .map(id => byId.get(id))
      .filter((choice): choice is ZoneChoice => choice !== undefined);
  });
  protected readonly zonesLocalError = computed<string | null>(() => {
    if (!this._zonesTouched())
      return null;

    const count = this._selected().length;
    if (count < MIN_ZONES)
      return this.s.zonesMin;

    return count > MAX_ZONES ? this.s.zonesMax(MAX_ZONES) : null;
  });
  protected readonly zonesError = computed<string | null>(() => {
    const local = this.zonesLocalError();
    if (local !== null)
      return local;

    const server = this._zonesErrorFor();
    return server !== null && server.key === this.zonesKey() ? server.message : null;
  });
  protected readonly nameError = computed<string | null>(() => {
    this._tick();
    const conflict = this._nameConflictFor();
    return conflict !== null && conflict === this.form.controls.name.value.trim().toLowerCase()
      ? this.s.nameTaken
      : null;
  });

  // --- Options for the selects ---------------------------------------------------------------------------------

  protected readonly areaOptions = computed<SelectOption[]>(() => {
    const areas = this._candidates()?.areas ?? [];
    const options: SelectOption[] = [
      { value: null, label: this.s.noArea },
      ...areas.map(area => ({ value: area.area_id, label: area.name })),
    ];
    const current = asId(this.form.controls.areaId.value);
    if (current !== null && !areas.some(area => area.area_id === current))
      options.push({ value: current, label: current });

    return options;
  });
  protected readonly temperatureOptions = computed(() =>
    this.sensorOptions(this._candidates()?.temperature_sensors ?? [], this.form.controls.temperatureSensor.value),
  );
  protected readonly humidityOptions = computed(() =>
    this.sensorOptions(this._candidates()?.humidity_sensors ?? [], this.form.controls.humiditySensor.value),
  );
  protected readonly profileOptions: SelectOption[] = [
    { value: 'tado_homekit', label: this.s.profileTado },
    { value: 'generic', label: this.s.profileGeneric },
  ];
  protected readonly writeModeOptions: SelectOption[] = [
    { value: 'all', label: this.s.writeModeAll },
    { value: 'primary', label: this.s.writeModePrimary },
  ];
  protected readonly primaryOptions = computed<SelectOption[]>(() =>
    this.selectedChoices().map(choice => ({ value: choice.entityId, label: choice.name })),
  );
  // Write mode only exists on `rooms/update` (04 `rooms/create` has no zone_write_mode); it matters from two zones on.
  protected readonly showWriteMode = computed(() => !this.isCreate() && this._selected().length >= 2);
  protected readonly primaryMode = computed(() => {
    this._tick();
    return this.form.controls.writeMode.value === 'primary';
  });
  protected readonly primaryError = computed<string | null>(() => {
    this._tick();
    if (!this.showWriteMode() || !this.primaryMode())
      return null;

    const primary = asId(this.form.controls.primaryZone.value);
    return primary !== null && this._selected().includes(primary) ? null : this.s.primaryZoneRequired;
  });

  // --- Dirty state (NAV-09) ------------------------------------------------------------------------------------

  protected readonly current = computed(() => {
    this._tick();
    const profiles = this._profiles();
    const selected = [
      ...this._selected(),
    ].sort();
    return JSON.stringify({
      form: this.form.getRawValue(),
      zones: selected.map(id => [
        id,
        profiles[id] ?? 'generic',
      ]),
    });
  });
  protected readonly isDirty = computed(() => this._baseline() !== null && this.current() !== this._baseline());
  // Creating always allows Save (a pre-filled form is complete as it is); editing needs a change.
  protected readonly canSave = computed(() => this.canAct() && (this.isCreate() || this.isDirty()));
  protected readonly canSplit = computed(
    () => this.canAct() && !this.isCreate() && !this.isArchived() && (this._room()?.zones.length ?? 0) >= 2,
  );

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this._tick.update(tick => tick + 1);
      this.syncPrimaryZone();
    });

    // DF-02: lists load when the editor opens (and again for another room); a read needs a live connection.
    effect(() => {
      const id = this.roomId();
      const live = this.live();
      untracked(() => {
        if (live && this._loadedFor !== id)
          void this.loadAsync(id);
      });
    });

    // Keep the unsaved-changes registry in sync (NAV-09, SW-09 deferral).
    effect(() => {
      const dirty = this.isDirty();
      const key = this.unsavedChangesKey();
      untracked(() => this._unsaved.setDirty(key, dirty));
    });

    inject(DestroyRef).onDestroy(() => this._unsaved.setDirty(this.unsavedChangesKey(), false));
  }

  protected retry(): void {
    this._loadedFor = undefined;
    void this.loadAsync(this.roomId());
  }

  // --- Template helpers ----------------------------------------------------------------------------------------

  protected isSelected(choice: ZoneChoice): boolean {
    return this._selected().includes(choice.entityId);
  }

  // Entities already in another room are disabled with "In Living room" (S-06).
  protected zoneDisabled(choice: ZoneChoice): boolean {
    return !this.canAct() || (choice.assignedRoomId !== null && !this.isSelected(choice));
  }

  protected zoneBlockedBy(choice: ZoneChoice): string | null {
    if (choice.assignedRoomId === null)
      return null;

    const name = this._store.roomById(choice.assignedRoomId)?.name;
    return name === undefined ? this.s.zoneInOtherRoom : this.s.zoneInRoom(name);
  }

  protected profileOf(choice: ZoneChoice): ZoneProfile {
    return this._profiles()[choice.entityId] ?? choice.suggestedProfile;
  }

  protected zoneName(entityId: string): string {
    return this.choices().find(choice => choice.entityId === entityId)?.name ?? entityId;
  }

  protected archivedSummary(): string {
    const room = this._room();
    const deleted = room?.deleted_at;
    if (room === null || deleted === null || deleted === undefined)
      return '';

    const timeZone = this._store.timeZone();
    const days = this._retentionDays();
    return this.s.archivedMessage(
      formatDate(deleted, timeZone),
      days === null ? '–' : formatDate(archiveExpiry(deleted, days), timeZone),
    );
  }

  protected toggleZone(choice: ZoneChoice, checked: boolean): void {
    this._zonesTouched.set(true);
    const current = this._selected();
    if (checked && !current.includes(choice.entityId)) {
      this._selected.set([
        ...current,
        choice.entityId,
      ]);
      if (this._profiles()[choice.entityId] === undefined)
        this._profiles.update(profiles => ({ ...profiles, [choice.entityId]: choice.suggestedProfile }));
    } else if (!checked) {
      this._selected.set(current.filter(id => id !== choice.entityId));
    }
    this._tick.update(tick => tick + 1);
    this.syncPrimaryZone();
  }

  protected setProfile(choice: ZoneChoice, value: OptionValue): void {
    if (value === 'tado_homekit' || value === 'generic') {
      this._profiles.update(profiles => ({ ...profiles, [choice.entityId]: value }));
      this._tick.update(tick => tick + 1);
    }
  }

  // --- Save ----------------------------------------------------------------------------------------------------

  protected async saveAsync(): Promise<void> {
    this.form.markAllAsTouched();
    this._zonesTouched.set(true);
    if (!this.canSave() || this.hasLocalErrors())
      return;

    await this.sendAsync(this._room()?.revision);
  }

  protected async restoreAsync(): Promise<void> {
    const room = this._room();
    if (room === null || !this.canAct())
      return;

    this._busy.set(true);
    const result = await this._api.restoreRoomAsync(room.id);
    this._busy.set(false);
    if (result.ok) {
      this._cache.invalidateRooms();
      this._cache.invalidateRoom(room.id);
      const dropped = result.value.dropped_zones;
      this._toast.show({
        message:
          dropped.length > 0
            ? this.s.restoredDropped(room.name, dropped.map(id => this.zoneName(id)).join(', '))
            : this.s.restored(room.name),
        tone: 'neutral',
      });
      await this._navigation.goBackAsync(this.backUrl);
      return;
    }

    this._toast.show({
      message:
        result.error.code === 'name_conflict' ? this.s.restoreNameConflict(room.name) : this.s.restoreFailed(room.name),
      tone: 'alert',
    });
  }

  protected openSplit(): void {
    const room = this._room();
    if (room !== null && this.canSplit())
      void this._router.navigateByUrl(APP_PATHS.splitRoom(room.id));
  }

  // IR-11: delete room names the object and the consequence, destructive style, never the default focus.
  protected async deleteAsync(): Promise<void> {
    const room = this._room();
    if (room === null || !this.canAct())
      return;

    const settings = await this._api.getSettingsAsync();
    const days = settings.ok ? settings.value.settings.general.archive_retention_days : null;
    const confirmed = await this._dialogs.confirmAsync({
      title: this.s.deleteTitle(room.name),
      message:
        days === null
          ? this.s.deleteMessageNoDays
          : this.s.deleteMessage(
            days,
            formatDate(archiveExpiry(new Date().toISOString(), days), this._store.timeZone()),
          ),
      confirmLabel: this.s.deleteConfirm,
      cancelLabel: this.common.cancel,
      destructive: true,
    });
    if (!confirmed || !this.canAct())
      return;

    this._busy.set(true);
    const result = await this._api.deleteRoomAsync(room.id);
    this._busy.set(false);
    if (result.ok) {
      this._cache.invalidateRooms();
      this._cache.invalidateRoom(room.id);
      this.markClean();
      this._toast.show({ message: this.s.deleted(room.name), tone: 'neutral' });
      await this._navigation.goBackAsync(this.backUrl);
      return;
    }

    this._toast.show({
      message: isUnauthorized(result.error) ? this.errors.unauthorized : this.s.deleteFailed(room.name),
      tone: 'alert',
    });
  }

  private hasLocalErrors(): boolean {
    const count = this._selected().length;
    return this.form.invalid || count < MIN_ZONES || count > MAX_ZONES || this.primaryError() !== null;
  }

  private async sendAsync(expectedRevision: number | undefined): Promise<void> {
    const room = this._room();
    this._formError.set(null);
    this._saving.set(true);

    let name = this.form.controls.name.value.trim();
    let error: ApiError | null = null;
    if (room === null) {
      const result = await this._api.createRoomAsync(this.createParams());
      error = result.ok ? null : result.error;
      name = result.ok ? result.value.room.name : name;
      if (result.ok)
        this._cache.invalidateRooms();
    } else {
      const fields = this.updateFields(room);
      if (Object.keys(fields).length > 0) {
        const result = await this._api.updateRoomAsync(room.id, fields, expectedRevision);
        error = result.ok ? null : result.error;
        name = result.ok ? result.value.room.name : name;
        if (result.ok)
          this._cache.setRoom(result.value.room);
      }
    }
    this._saving.set(false);

    if (error === null) {
      this.markClean();
      this._toast.show({ message: room === null ? this.s.created(name) : this.s.saved(name), tone: 'neutral' });
      await this._navigation.goBackAsync(this.backUrl);
      return;
    }

    await this.handleErrorAsync(error);
  }

  private async handleErrorAsync(error: ApiError): Promise<void> {
    switch (error.code) {
      case 'revision_conflict':
        await this.resolveConflictAsync(conflictCurrent<Room>(error));
        return;
      case 'name_conflict':
        this._nameConflictFor.set(this.form.controls.name.value.trim().toLowerCase());
        return;
      case 'zone_in_use':
        // Someone else took the thermostat meanwhile: show the error and refresh the assignments.
        this._zonesErrorFor.set({ key: this.zonesKey(), message: this.s.zoneInUseError });
        await this.refreshCandidatesAsync();
        return;
      case 'entity_not_eligible':
        this._zonesErrorFor.set({ key: this.zonesKey(), message: this.s.entityNotEligible });
        await this.refreshCandidatesAsync();
        return;
      case 'invalid_format':
      case 'invalid_target':
      case 'invalid_setting':
        this._formError.set(this.s.invalidInput);
        return;
      default:
        // IR-14: `unauthorized` is shown and never retried.
        this._toast.show({
          message: isUnauthorized(error) ? this.errors.unauthorized : this.errors.forCode(error.code),
          tone: 'alert',
        });
    }
  }

  private async resolveConflictAsync(current: Room | null): Promise<void> {
    const ref = this._dialogs.open<RoomConflictDialogComponent, RoomConflictChoice | null>(
      RoomConflictDialogComponent,
      {
        role: 'alertdialog',
        ariaLabelledBy: ROOM_CONFLICT_TITLE_ID,
        ariaDescribedBy: ROOM_CONFLICT_MESSAGE_ID,
        autoFocus: '[data-hw-initial-focus] button',
      },
    );
    const choice = await this._dialogs.closedAsync(ref);
    if (choice === 'reload') {
      await this.reloadAsync(current);
    } else if (choice === 'overwrite') {
      // The user's changes are applied on top of the other version: send with the revision that is current now.
      const revision = current?.revision ?? (await this.currentRevisionAsync());
      if (revision !== null)
        await this.sendAsync(revision);
    }
  }

  private async reloadAsync(current: Room | null): Promise<void> {
    if (current !== null) {
      this._room.set(current);
      this.applyRoom(current);
      return;
    }
    await this.refreshRoomAsync();
  }

  private async currentRevisionAsync(): Promise<number | null> {
    const id = this.roomId();
    if (id === null)
      return null;

    const result = await this._api.getRoomAsync(id);
    return result.ok ? result.value.room.revision : null;
  }

  private async refreshRoomAsync(): Promise<void> {
    const id = this.roomId();
    if (id === null)
      return;

    const result = await this._api.getRoomAsync(id);
    if (result.ok) {
      this._room.set(result.value.room);
      this.applyRoom(result.value.room);
    }
  }

  private async refreshCandidatesAsync(): Promise<void> {
    const result = await this._api.getEntityCandidatesAsync();
    if (result.ok)
      this._candidates.set(result.value);
  }

  // --- Loading -------------------------------------------------------------------------------------------------

  private async loadAsync(id: string | null): Promise<void> {
    this._loadedFor = id;
    this._loadState.set('loading');
    const [
      candidates,
      got,
    ] = await Promise.all([
      this._api.getEntityCandidatesAsync(),
      id === null ? Promise.resolve(null) : this._api.getRoomAsync(id),
    ]);

    // `heatwise/rooms/get` answers room_not_found for an archived room (04: "or archived where an active object is
    // required"), but the route also opens archived rooms as the restore view (05 URL routes, NAV-02). Look the room up
    // in the admin's archive list before calling it missing.
    let room: Room | null = null;
    if (id !== null && got !== null) {
      if (got.ok)
        room = got.value.room;
      else if (got.error.code === 'room_not_found')
        room = await this.findArchivedAsync(id);

      if (room === null) {
        this._loadedFor = undefined;
        this._loadState.set(got.ok === false && got.error.code === 'room_not_found' ? 'missing' : 'failed');
        return;
      }
    }
    if (!candidates.ok) {
      this._loadedFor = undefined;
      this._loadState.set('failed');
      return;
    }

    this._candidates.set(candidates.value);
    if (room === null) {
      this._room.set(null);
      this.applyBlank();
      this.applySeed(this._seeds.take());
      // Create mode: the baseline is the form as it opens, pre-filled or blank, so only the user's own edits count
      // as unsaved changes (NAV-09).
      this._baseline.set(this.current());
    } else {
      this._room.set(room);
      this.applyRoom(room);
      if (room.deleted_at !== null)
        void this.loadRetentionAsync();
    }
    this._loadState.set('ready');
  }

  private async findArchivedAsync(id: string): Promise<Room | null> {
    if (!this._store.isAdmin())
      return null;

    const list = await this._api.listRoomsAsync(true);
    return list.ok ? (list.value.rooms.find(item => item.id === id && item.deleted_at !== null) ?? null) : null;
  }

  private applyBlank(): void {
    this.form.reset({
      name: '',
      areaId: null,
      enabled: true,
      temperatureSensor: null,
      humiditySensor: null,
      writeMode: 'all',
      primaryZone: null,
    });
    this._selected.set([]);
    this._profiles.set({});
    this._zonesTouched.set(false);
    this.resetErrors();
    this._tick.update(tick => tick + 1);
  }

  // A new-thermostat prompt opens the editor pre-filled (S-06): name, area and the thermostat as its zone.
  private applySeed(seed: RoomEditorSeed | null): void {
    this._seed.set(seed);
    if (seed === null)
      return;

    this.form.patchValue({ name: seed.name, areaId: seed.areaId });
    this._selected.set([
      seed.entityId,
    ]);
    const profile = this._candidates()?.climates.find(
      climate => climate.entity_id === seed.entityId,
    )?.suggested_profile;
    this._profiles.set({ [seed.entityId]: profile ?? 'generic' });
    this._tick.update(tick => tick + 1);
  }

  private applyRoom(room: Room): void {
    this.form.reset({
      name: room.name,
      areaId: room.area_id,
      enabled: room.enabled,
      temperatureSensor: room.sensors.temperature,
      humiditySensor: room.sensors.humidity,
      writeMode: room.zone_write_mode,
      primaryZone: room.primary_zone,
    });
    this._selected.set(room.zones.map(zone => zone.entity_id));
    this._profiles.set(Object.fromEntries(room.zones.map(zone => [
      zone.entity_id,
      zone.profile,
    ])));
    this._zonesTouched.set(false);
    this.resetErrors();
    this._tick.update(tick => tick + 1);
    this._baseline.set(this.current());
  }

  private resetErrors(): void {
    this._nameConflictFor.set(null);
    this._zonesErrorFor.set(null);
    this._formError.set(null);
  }

  private markClean(): void {
    this._baseline.set(this.current());
    this._unsaved.setDirty(this.unsavedChangesKey(), false);
  }

  // --- Payloads ------------------------------------------------------------------------------------------------

  private zoneList(): RoomZone[] {
    const profiles = this._profiles();
    return this._selected().map(entityId => ({ entity_id: entityId, profile: profiles[entityId] ?? 'generic' }));
  }

  private createParams(): RoomCreateParams {
    const value = this.form.getRawValue();
    const params: RoomCreateParams = {
      name: value.name.trim(),
      zones: this.zoneList(),
      area_id: asId(value.areaId),
    };
    const temperature = asId(value.temperatureSensor);
    const humidity = asId(value.humiditySensor);
    if (temperature !== null || humidity !== null)
      params.sensors = { temperature, humidity };

    const seed = this._seed();
    if (seed !== null)
      params.from_suggestion_id = seed.suggestionId;

    return params;
  }

  // Only what changed (04 `rooms/update`: any updatable field, partial).
  private updateFields(room: Room): RoomUpdateFields {
    const value = this.form.getRawValue();
    const fields: RoomUpdateFields = {};
    const name = value.name.trim();
    if (name !== room.name)
      fields.name = name;

    if (value.enabled !== room.enabled)
      fields.enabled = value.enabled;

    if (asId(value.areaId) !== room.area_id)
      fields.area_id = asId(value.areaId);

    const zones = this.zoneList();
    const zonesChanged =
      JSON.stringify([
        ...zones,
      ].sort((a, b) => a.entity_id.localeCompare(b.entity_id)))
      !== JSON.stringify(
        [
          ...room.zones,
        ]
          .map(zone => ({ entity_id: zone.entity_id, profile: zone.profile }))
          .sort((a, b) => a.entity_id.localeCompare(b.entity_id)),
      );
    if (zonesChanged)
      fields.zones = zones;

    const multiple = zones.length >= 2;
    const mode = multiple && value.writeMode === 'primary' ? 'primary' : 'all';
    const primary = mode === 'primary' ? asId(value.primaryZone) : null;
    if (mode !== room.zone_write_mode || primary !== room.primary_zone) {
      fields.zone_write_mode = mode;
      fields.primary_zone = primary;
    }

    const temperature = asId(value.temperatureSensor);
    const humidity = asId(value.humiditySensor);
    if (temperature !== room.sensors.temperature || humidity !== room.sensors.humidity)
      fields.sensors = { temperature, humidity, window_contacts: room.sensors.window_contacts };

    return fields;
  }

  // --- Small helpers -------------------------------------------------------------------------------------------

  private zonesKey(): string {
    return [
      ...this._selected(),
    ].sort().join('|');
  }

  // An archived room is purged `general.archive_retention_days` after deletion (04 § Operations).
  private async loadRetentionAsync(): Promise<void> {
    const settings = await this._api.getSettingsAsync();
    if (settings.ok)
      this._retentionDays.set(settings.value.settings.general.archive_retention_days);
  }

  private sensorOptions(candidates: readonly EntityCandidate[], current: OptionValue): SelectOption[] {
    const options: SelectOption[] = [
      { value: null, label: this.s.noSensor },
      ...candidates.map(candidate => ({ value: candidate.entity_id, label: candidate.name })),
    ];
    const id = asId(current);
    if (id !== null && !candidates.some(candidate => candidate.entity_id === id))
      options.push({ value: id, label: id });

    return options;
  }

  // The primary thermostat must stay one of the selected zones.
  private syncPrimaryZone(): void {
    const primary = asId(this.form.controls.primaryZone.value);
    if (primary !== null && !this._selected().includes(primary))
      this.form.controls.primaryZone.setValue(this._selected()[0] ?? null, { emitEvent: false });
  }
}
