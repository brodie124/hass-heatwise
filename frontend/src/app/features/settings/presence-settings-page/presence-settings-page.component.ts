import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { map, startWith } from 'rxjs';
import { isUnauthorized } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { PresenceCandidates, PresenceSettings, Settings } from '../../../core/api/models/config';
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
  CheckboxComponent,
  EmptyStateComponent,
  PageHeaderComponent,
  SelectComponent,
  SelectOption,
  SkeletonComponent,
  TextFieldComponent,
  ToastService,
  ToggleComponent,
} from '../../../shared/ui';
import {
  APPROACH_TIMEOUT_RANGE,
  MappedViolations,
  mapSettingViolations,
  wholeNumberInRange,
} from '../model/settings-model';

type LoadState = 'loading' | 'ready' | 'failed';

interface Rejection {
  signature: string;
  mapped: MappedViolations;
}

// Settings key -> form control, for `invalid_setting` violations (04 § settings object).
const KEY_TO_CONTROL: Record<string, string> = {
  'presence.approach_timeout_min': 'timeout',
  'presence.approach_zone': 'zone',
  'presence.auto_mode': 'auto',
  'presence.participants': 'participants',
};

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [
    ...a,
  ].sort().join('\u0000') === [
    ...b,
  ].sort().join('\u0000');

// S-05d Presence (05 § S-05, ADR-021): who counts as a participant (HA `person` entities), the approach zone, the
// automatic-mode toggle and the approach timeout, plus the live status of each participant. The server decides what
// the house presence is (IR-01); this page only edits the settings and shows the reported state. Ring and device
// settings are deferred with the phone-webhook source.
@Component({
  selector: 'hw-presence-settings-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    CheckboxComponent,
    EmptyStateComponent,
    PageHeaderComponent,
    ReactiveFormsModule,
    SelectComponent,
    SkeletonComponent,
    TextFieldComponent,
    ToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './presence-settings-page.component.html',
  styleUrl: './presence-settings-page.component.less',
})
export class PresenceSettingsPageComponent implements HasUnsavedChanges {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _toast = inject(ToastService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _loadState = signal<LoadState>('loading');
  private readonly _saved = signal<PresenceSettings | null>(null);
  private readonly _candidates = signal<PresenceCandidates | null>(null);
  private readonly _candidatesFailed = signal(false);
  private readonly _participants = signal<string[]>([]);
  private readonly _saving = signal(false);
  private readonly _rejection = signal<Rejection | null>(null);
  private _requested = false;

  protected readonly s = inject(STRINGS).settings;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly backUrl = APP_PATHS.settings;

  protected readonly form = new FormGroup({
    auto: new FormControl<boolean>(false, { nonNullable: true }),
    zone: new FormControl<string | null>(null),
    timeout: new FormControl<number | null>(null, {
      validators: [
        wholeNumberInRange(APPROACH_TIMEOUT_RANGE.min, APPROACH_TIMEOUT_RANGE.max, 'timeout'),
      ],
    }),
  });
  private readonly _values = toSignal(
    this.form.valueChanges.pipe(
      map(() => this.form.getRawValue()),
      startWith(this.form.getRawValue()),
    ),
    { initialValue: this.form.getRawValue() },
  );
  private readonly _status = toSignal(this.form.statusChanges.pipe(startWith(this.form.status)), {
    initialValue: this.form.status,
  });

  protected readonly loadState = this._loadState.asReadonly();
  protected readonly saving = this._saving.asReadonly();
  protected readonly participants = this._participants.asReadonly();
  protected readonly candidatesFailed = this._candidatesFailed.asReadonly();
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly locked = computed(() => this._saving() || !this.isAdmin());

  // The people HA offers, plus selected ones that HA no longer lists (so they can be unticked).
  protected readonly persons = computed(() => {
    const listed = this._candidates()?.persons ?? [];
    const known = new Set(listed.map(person => person.entity_id));
    const missing = this._participants()
      .filter(id => !known.has(id))
      .map(id => ({ entity_id: id, name: id, state: 'unknown' }));
    return [
      ...listed,
      ...missing,
    ];
  });
  // zone.home is never offered as the approach zone, whatever the server returns (FR-332). When HA's list could
  // not be loaded, the saved zone stays selectable so it is not silently dropped.
  protected readonly zoneOptions = computed<SelectOption[]>(() => {
    const zones = (this._candidates()?.zones ?? []).filter(zone => zone.entity_id !== 'zone.home');
    const options: SelectOption[] = [
      { value: null, label: this.s.presenceZoneNone },
      ...zones.map(zone => ({
        value: zone.entity_id,
        label: zone.name,
        hint: this.s.presenceZoneRadius(zone.radius_m),
      })),
    ];
    const saved = this._saved()?.approach_zone ?? null;
    if (saved !== null && saved !== 'zone.home' && !zones.some(zone => zone.entity_id === saved))
      options.push({ value: saved, label: saved });

    return options;
  });
  protected readonly houseText = computed(() => {
    switch (this._store.global()?.house_presence) {
      case 'home':
        return this.s.presenceHouseHome;
      case 'arriving':
        return this.s.presenceHouseArriving;
      case 'away':
        return this.s.presenceHouseAway;
      default:
        return this.s.presenceHouseUnknown;
    }
  });
  // Live status of each participant, as reported by the server (`global.phones[]`).
  protected readonly status = computed(() =>
    (this._store.global()?.phones ?? []).map(phone => ({
      id: phone.device_id,
      name: phone.name,
      state: this.s.presenceState(phone.state),
      since: phone.state_since,
      stale: phone.stale,
    })),
  );

  protected readonly patch = computed<Partial<PresenceSettings>>(() => {
    const saved = this._saved();
    const values = this._values();
    const changes: Partial<PresenceSettings> = {};
    if (saved === null)
      return changes;

    if (values.auto !== saved.auto_mode)
      changes.auto_mode = values.auto;

    if (values.zone !== saved.approach_zone)
      changes.approach_zone = values.zone;

    if (values.timeout !== null && values.timeout !== saved.approach_timeout_min)
      changes.approach_timeout_min = values.timeout;

    if (!sameSet(this._participants(), saved.participants))
      changes.participants = this._participants();

    return changes;
  });
  protected readonly isDirty = computed(() => Object.keys(this.patch()).length > 0);
  protected readonly valid = computed(() => this._status() !== 'INVALID');
  // IR-08: Save is disabled whenever the controls are not live.
  protected readonly canSave = computed(
    () => this.isAdmin() && this.live() && this.isDirty() && this.valid() && !this._saving(),
  );
  protected readonly violations = computed(() => {
    const rejection = this._rejection();
    return rejection !== null && rejection.signature === this.signature() ? rejection.mapped : null;
  });
  protected readonly generalViolations = computed(() => this.violations()?.general ?? []);
  protected readonly fieldErrors = computed(() => this.violations()?.fields ?? {});
  protected readonly timeoutErrors = { required: this.s.errPresenceTimeout, timeout: this.s.errPresenceTimeout };

  public readonly unsavedChangesKey = 'presence-settings';

  constructor() {
    // A second visit renders the cached settings at once; the load below revalidates quietly.
    const cached = this._cache.settings();
    if (cached?.presence !== undefined) {
      this.applyPresence(cached.presence);
      this._loadState.set('ready');
    }

    effect(() => {
      const live = this.live();
      untracked(() => {
        if (live && !this._requested)
          void this.loadAsync();
      });
    });

    effect(() => {
      const dirty = this.isDirty();
      untracked(() => this._unsaved.setDirty(this.unsavedChangesKey, dirty));
    });

    effect(() => {
      const locked = this.locked();
      untracked(() => {
        if (locked)
          this.form.disable({ emitEvent: false });
        else
          this.form.enable({ emitEvent: false });
      });
    });
    inject(DestroyRef).onDestroy(() => this._unsaved.setDirty(this.unsavedChangesKey, false));
  }

  protected isSelected(entityId: string): boolean {
    return this._participants().includes(entityId);
  }

  protected toggleParticipant(entityId: string, selected: boolean): void {
    this._participants.update(current => {
      const without = current.filter(id => id !== entityId);
      return selected ? [
        ...without,
        entityId,
      ] : without;
    });
  }

  protected stateText(state: string): string {
    return this.s.presenceState(state);
  }

  protected reloadCandidates(): void {
    this._requested = false;
    void this.loadAsync();
  }

  protected retry(): void {
    this._loadState.set('loading');
    void this.loadAsync();
  }

  protected async saveAsync(): Promise<void> {
    if (!this.canSave())
      return;

    const patch = this.patch();
    const signature = this.signature();
    this._saving.set(true);
    const result = await this._api.setSettingsAsync({ presence: patch });
    this._saving.set(false);

    if (result.ok) {
      this._cache.setSettings(result.value.settings);
      this._rejection.set(null);
      this.applyPresence(result.value.settings.presence);
      this._toast.show({ message: this.s.presenceSaved, tone: 'neutral' });
      return;
    }

    const error = result.error;
    if (error.code === 'invalid_setting') {
      // The form stays; the violations show next to their fields until a value is edited again.
      this._rejection.set({ signature, mapped: mapSettingViolations(error, KEY_TO_CONTROL, this.s) });
      return;
    }

    // IR-14: `unauthorized` is shown and never retried.
    this._toast.show({
      message: isUnauthorized(error) ? this.errors.unauthorized : this.errors.forCode(error.code),
      tone: 'alert',
    });
  }

  private signature(): string {
    return JSON.stringify([
      this._values(),
      [
        ...this._participants(),
      ].sort(),
    ]);
  }

  private async loadAsync(): Promise<void> {
    this._requested = true;
    // Already showing data (cached or loaded): revalidate without a loading state.
    const quiet = this._loadState() === 'ready';
    if (!quiet)
      this._loadState.set('loading');

    const [
      settings,
      candidates,
    ] = await Promise.all([
      this._api.getSettingsAsync(),
      this._api.getPresenceCandidatesAsync(),
    ]);
    // Only the settings are essential: without HA's person/zone list the page still shows the saved choices.
    if (settings.ok) {
      this._cache.setSettings(settings.value.settings);
      this._candidatesFailed.set(!candidates.ok);
      if (candidates.ok)
        this._candidates.set(candidates.value);
      // Never clobber a draft: with unsaved edits (or a save in flight) the fresh copy is only cached.
      if (!quiet || (!this.isDirty() && !this._saving()))
        this.applyPresence(settings.value.settings.presence);

      this._loadState.set('ready');
      return;
    }

    this._requested = false;
    if (!quiet)
      this._loadState.set('failed');
  }

  private applyPresence(presence: Settings['presence']): void {
    this._saved.set(presence);
    this._participants.set([
      ...presence.participants,
    ]);
    this.form.setValue({
      auto: presence.auto_mode,
      zone: presence.approach_zone,
      timeout: presence.approach_timeout_min,
    });
    this.form.markAsPristine();
    this.form.updateValueAndValidity();
  }
}
