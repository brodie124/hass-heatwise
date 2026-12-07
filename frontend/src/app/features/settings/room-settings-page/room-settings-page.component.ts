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
import { conflictCurrent, isUnauthorized } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { OverridePolicy } from '../../../core/api/models/common';
import { Room } from '../../../core/api/models/config';
import { HasUnsavedChanges } from '../../../core/guards/unsaved-changes.guard';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { SettingsCacheService } from '../../../core/state/settings-cache.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  BannerComponent,
  ButtonComponent,
  EmptyStateComponent,
  PageHeaderComponent,
  SkeletonComponent,
  ToastService,
} from '../../../shared/ui';
import { PolicyForm, samePolicy } from '../model/policy-form';
import { MappedViolations, mapSettingViolations, policyChoiceLabel } from '../model/settings-model';
import { PolicyFieldsComponent } from '../policy-fields/policy-fields.component';

type LoadState = 'loading' | 'ready' | 'failed' | 'missing';

// A server rejection stays visible until the policy is edited again.
interface Rejection {
  policy: string;
  mapped: MappedViolations;
}

// S-05b Room settings (05 § S-05 table, FR-218, IR-13, NAV-09). MVP: the override policy only. The P2/P3 fields
// (away temperature, window detection, preheat) and the Tado fallback schedule editor are hidden in this build
// (design decision), not shown disabled. Saved with `heatwise/rooms/update` and `expected_revision`.
@Component({
  selector: 'hw-room-settings-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    EmptyStateComponent,
    PageHeaderComponent,
    PolicyFieldsComponent,
    SkeletonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-settings-page.component.html',
  styleUrl: './room-settings-page.component.less',
})
export class RoomSettingsPageComponent implements HasUnsavedChanges {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _toast = inject(ToastService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _loadState = signal<LoadState>('loading');
  private readonly _room = signal<Room | null>(null);
  // Wrapped because a stored policy of `null` (use household default) is a real value; `null` here = not loaded.
  private readonly _saved = signal<{ policy: OverridePolicy | null } | null>(null);
  private readonly _saving = signal(false);
  private readonly _householdDefault = signal<OverridePolicy | null>(null);
  private readonly _rejection = signal<Rejection | null>(null);
  // `undefined`: no conflict. `null`: conflict without the current room in the error data.
  private readonly _conflict = signal<Room | null | undefined>(undefined);
  private _loadedFor: string | null = null;
  // The room id the form currently shows (cached or loaded); differs from `_loadedFor` while a load is in flight.
  private _shownFor: string | null = null;

  protected readonly s = inject(STRINGS).settings;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly policy = new PolicyForm();

  // Bound from the route parameter `:id` (router withComponentInputBinding).
  public readonly id = input<string>('');

  public get unsavedChangesKey(): string {
    return `room-settings:${this.id()}`;
  }

  protected readonly backUrl = APP_PATHS.settings;
  protected readonly loadState = this._loadState.asReadonly();
  protected readonly saving = this._saving.asReadonly();
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly inheritCurrent = computed(() => {
    const current = this._householdDefault();
    return current === null ? null : policyChoiceLabel(current, this.s);
  });
  protected readonly heading = computed(() => {
    const room = this._room();
    return room === null ? this.s.roomTitle : this.s.roomHeading(room.name);
  });
  protected readonly isDirty = computed(() => {
    const saved = this._saved();
    return saved !== null && !samePolicy(this.policy.value(), saved.policy);
  });
  // IR-08: Save is disabled whenever the controls are not live.
  protected readonly canSave = computed(
    () => this.isAdmin() && this.live() && this.isDirty() && this.policy.valid() && !this._saving(),
  );
  protected readonly hasConflict = computed(() => this._conflict() !== undefined);
  protected readonly violations = computed(() => {
    const rejection = this._rejection();
    return rejection !== null && rejection.policy === JSON.stringify(this.policy.value()) ? rejection.mapped : null;
  });
  protected readonly durationError = computed(() => this.violations()?.fields['duration'] ?? null);
  protected readonly generalViolations = computed(() => this.violations()?.general ?? []);

  constructor() {
    // Load when the id changes and the connection is live (a read needs a connection; 05 UI states).
    effect(() => {
      const id = this.id();
      const live = this.live();
      untracked(() => {
        // A second visit renders the cached room at once; the load below revalidates quietly.
        this.showCached(id);
        if (live && this._loadedFor !== id)
          void this.loadAsync(id);
      });
    });

    effect(() => {
      const dirty = this.isDirty();
      const key = this.unsavedChangesKey;
      untracked(() => this._unsaved.setDirty(key, dirty));
    });

    effect(() => this.policy.setDisabled(this._saving() || !this.isAdmin()));
    inject(DestroyRef).onDestroy(() => this._unsaved.setDirty(this.unsavedChangesKey, false));
  }

  protected retry(): void {
    this._loadedFor = null;
    void this.loadAsync(this.id());
  }

  protected showLatest(): void {
    const current = this._conflict();
    this._conflict.set(undefined);
    if (current === undefined || current === null)
      this.retry();
    else
      this.applyRoom(current);
  }

  protected async saveAsync(): Promise<void> {
    const room = this._room();
    if (!this.canSave() || room === null)
      return;

    this._saving.set(true);
    const sent = this.policy.toValue();
    const result = await this._api.updateRoomAsync(room.id, { override_policy: sent }, room.revision);
    this._saving.set(false);

    if (result.ok) {
      this._cache.setRoom(result.value.room);
      this._conflict.set(undefined);
      this._rejection.set(null);
      this.applyRoom(result.value.room);
      this._toast.show({ message: this.s.roomSaved, tone: 'neutral' });
      return;
    }

    const error = result.error;
    switch (error.code) {
      case 'revision_conflict':
        this._conflict.set(conflictCurrent<Room>(error));
        return;
      case 'invalid_setting':
        // The form stays; the violations show next to their fields until the policy is edited again.
        this._rejection.set({
          policy: JSON.stringify(sent),
          mapped: mapSettingViolations(
            error,
            {
              duration_min: 'duration',
              'override_policy.duration_min': 'duration',
            },
            this.s,
          ),
        });
        return;
      default:
        // IR-14: `unauthorized` is shown and never retried.
        this._toast.show({
          message: isUnauthorized(error) ? this.errors.unauthorized : this.errors.forCode(error.code),
          tone: 'alert',
        });
    }
  }

  private showCached(id: string): void {
    const room = this._cache.room(id);
    if (room === null || this._shownFor === id)
      return;

    const settings = this._cache.settings();
    if (settings !== null)
      this._householdDefault.set(settings.general.default_override_policy);

    this.applyRoom(room);
    this._loadState.set('ready');
  }

  private async loadAsync(id: string): Promise<void> {
    this._loadedFor = id;
    // Already showing this room (cached or loaded): revalidate without a loading state.
    const quiet = this._shownFor === id;
    if (!quiet)
      this._loadState.set('loading');
    const [
      result,
      settings,
    ] = await Promise.all([
      this._api.getRoomAsync(id),
      this._api.getSettingsAsync(),
    ]);
    if (this.id() !== id)
      return;

    if (settings.ok) {
      this._cache.setSettings(settings.value.settings);
      this._householdDefault.set(settings.value.settings.general.default_override_policy);
    }

    if (result.ok) {
      this._cache.setRoom(result.value.room);
      // Never clobber a draft: with unsaved edits (or a save in flight) the fresh copy is only cached.
      if (!quiet || (!this.isDirty() && !this._saving()))
        this.applyRoom(result.value.room);

      this._loadState.set('ready');
      return;
    }

    this._loadedFor = null;
    if (quiet && result.error.code !== 'room_not_found')
      return;

    this._cache.invalidateRoom(id);
    this._loadState.set(result.error.code === 'room_not_found' ? 'missing' : 'failed');
  }

  private applyRoom(room: Room): void {
    this._shownFor = room.id;
    this._room.set(room);
    this._saved.set({ policy: room.override_policy });
    this.policy.load(room.override_policy);
    this._rejection.set(null);
  }
}
