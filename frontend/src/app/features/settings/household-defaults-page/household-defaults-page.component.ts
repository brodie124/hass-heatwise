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
import { Settings } from '../../../core/api/models/config';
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
  TextFieldComponent,
  ToastService,
} from '../../../shared/ui';
import { PolicyForm, samePolicy } from '../model/policy-form';
import {
  AWAY_RANGE_C,
  BOOST_DURATION_RANGE,
  FROST_RANGE_C,
  MappedViolations,
  formatNumber,
  limitInUnit,
  mapSettingViolations,
  temperatureInRange,
  wholeNumberInRange,
} from '../model/settings-model';
import { PolicyFieldsComponent } from '../policy-fields/policy-fields.component';

type LoadState = 'loading' | 'ready' | 'failed';

interface Rejection {
  values: string;
  mapped: MappedViolations;
}

// Settings key -> form control, for `invalid_setting` violations (04 § settings object).
const KEY_TO_CONTROL: Record<string, string> = {
  'general.frost_protection_temp': 'frost',
  'general.boost_temp': 'boostTemp',
  'general.away_temp_default': 'awayDefault',
  'general.boost_duration_min': 'boostDuration',
  'general.default_override_policy.duration_min': 'duration',
  'general.default_override_policy': 'duration',
};

// Fallback boost range until the settings (temp_min / temp_max) have loaded.
const FALLBACK_TEMP_C = { min: 5, max: 25 } as const;

// S-05c Household defaults (05 § S-05, FR-011, FR-012, FR-215, FR-218, FR-241): frost protection temperature,
// default away temperature (S-05c), boost target and duration, default override policy for new rooms.
// The phone allow-list is not part of this build. Values are in HA's display unit; ranges are 04's °C limits converted (IR-15).
@Component({
  selector: 'hw-household-defaults-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    EmptyStateComponent,
    PageHeaderComponent,
    PolicyFieldsComponent,
    ReactiveFormsModule,
    SkeletonComponent,
    TextFieldComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './household-defaults-page.component.html',
  styleUrl: './household-defaults-page.component.less',
})
export class HouseholdDefaultsPageComponent implements HasUnsavedChanges {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _toast = inject(ToastService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _loadState = signal<LoadState>('loading');
  private readonly _saved = signal<Settings['general'] | null>(null);
  private readonly _saving = signal(false);
  private readonly _rejection = signal<Rejection | null>(null);
  private _requested = false;

  protected readonly s = inject(STRINGS).settings;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly backUrl = APP_PATHS.settings;
  protected readonly unitLabel = computed(() => this._store.unit() ?? '°C');
  protected readonly frostMin = computed(() => limitInUnit(FROST_RANGE_C.min, this.unitLabel()));
  protected readonly frostMax = computed(() => limitInUnit(FROST_RANGE_C.max, this.unitLabel()));
  // Boost range: temp_min..temp_max from the stored settings (display unit).
  protected readonly boostMin = computed(
    () => this._saved()?.temp_min ?? limitInUnit(FALLBACK_TEMP_C.min, this.unitLabel()),
  );
  protected readonly boostMax = computed(
    () => this._saved()?.temp_max ?? limitInUnit(FALLBACK_TEMP_C.max, this.unitLabel()),
  );

  protected readonly awayMin = computed(() => limitInUnit(AWAY_RANGE_C.min, this.unitLabel()));
  protected readonly awayMax = computed(() => limitInUnit(AWAY_RANGE_C.max, this.unitLabel()));

  protected readonly policy = new PolicyForm();
  protected readonly form = new FormGroup({
    frost: new FormControl<number | null>(null, {
      validators: [
        temperatureInRange(
          () => this.frostMin(),
          () => this.frostMax(),
          () => this.unitLabel(),
        ),
      ],
    }),
    boostTemp: new FormControl<number | null>(null, {
      validators: [
        temperatureInRange(
          () => this.boostMin(),
          () => this.boostMax(),
          () => this.unitLabel(),
        ),
      ],
    }),
    awayDefault: new FormControl<number | null>(null, {
      validators: [
        temperatureInRange(
          () => this.awayMin(),
          () => this.awayMax(),
          () => this.unitLabel(),
        ),
      ],
    }),
    boostDuration: new FormControl<number | null>(null, {
      validators: [
        wholeNumberInRange(BOOST_DURATION_RANGE.min, BOOST_DURATION_RANGE.max, 'range'),
      ],
    }),
  });
  private readonly _values = toSignal(
    // `valueChanges` leaves out disabled controls (the form is disabled for non-admins and while saving), which would
    // read every field as changed; the raw value is always the full draft.
    this.form.valueChanges.pipe(
      map(() => this.form.getRawValue()),
      startWith(this.form.getRawValue()),
    ),
    {
      initialValue: this.form.getRawValue(),
    },
  );
  private readonly _formValid = toSignal(this.form.statusChanges.pipe(startWith(this.form.status)), {
    initialValue: this.form.status,
  });

  protected readonly loadState = this._loadState.asReadonly();
  protected readonly saving = this._saving.asReadonly();
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly live = computed(() => this._ui.controlsLive());
  // The changes against the stored values, as the partial `general` patch to send.
  protected readonly patch = computed<Partial<Settings['general']>>(() => {
    const saved = this._saved();
    const values = this._values();
    const changes: Partial<Settings['general']> = {};
    if (saved === null)
      return changes;

    if (values.frost !== null && values.frost !== saved.frost_protection_temp)
      changes.frost_protection_temp = values.frost;

    if (values.boostTemp !== null && values.boostTemp !== saved.boost_temp)
      changes.boost_temp = values.boostTemp;

    if (values.awayDefault !== null && values.awayDefault !== saved.away_temp_default)
      changes.away_temp_default = values.awayDefault;

    if (values.boostDuration !== null && values.boostDuration !== saved.boost_duration_min)
      changes.boost_duration_min = values.boostDuration;

    if (!samePolicy(this.policy.policy(), saved.default_override_policy))
      changes.default_override_policy = this.policy.policy();

    return changes;
  });
  protected readonly isDirty = computed(() => Object.keys(this.patch()).length > 0);
  protected readonly valid = computed(() => this._formValid() !== 'INVALID' && this.policy.valid());
  // IR-08: Save is disabled whenever the controls are not live.
  protected readonly canSave = computed(
    () => this.isAdmin() && this.live() && this.isDirty() && this.valid() && !this._saving(),
  );
  protected readonly violations = computed(() => {
    const rejection = this._rejection();
    return rejection !== null && rejection.values === this.signature() ? rejection.mapped : null;
  });
  protected readonly generalViolations = computed(() => this.violations()?.general ?? []);
  protected readonly fieldErrors = computed(() => this.violations()?.fields ?? {});

  protected readonly frostHint = computed(() =>
    this.s.frostHint(formatNumber(this.frostMin()), formatNumber(this.frostMax()), this.unitLabel()),
  );
  protected readonly boostTempHint = computed(() =>
    this.s.boostTempHint(formatNumber(this.boostMin()), formatNumber(this.boostMax()), this.unitLabel()),
  );
  protected readonly awayHint = computed(() =>
    this.s.awayDefaultHint(formatNumber(this.awayMin()), formatNumber(this.awayMax()), this.unitLabel()),
  );
  protected readonly rangeErrors = computed(() => {
    const unit = this.unitLabel();
    return {
      away: {
        required: this.s.errRange(formatNumber(this.awayMin()), formatNumber(this.awayMax()), unit),
        range: this.s.errRange(formatNumber(this.awayMin()), formatNumber(this.awayMax()), unit),
        step: this.s.errStep,
      },
      frost: {
        required: this.s.errRange(formatNumber(this.frostMin()), formatNumber(this.frostMax()), unit),
        range: this.s.errRange(formatNumber(this.frostMin()), formatNumber(this.frostMax()), unit),
        step: this.s.errStep,
      },
      boost: {
        required: this.s.errRange(formatNumber(this.boostMin()), formatNumber(this.boostMax()), unit),
        range: this.s.errRange(formatNumber(this.boostMin()), formatNumber(this.boostMax()), unit),
        step: this.s.errStep,
      },
    };
  });
  protected readonly boostDurationErrors = {
    required: this.s.errBoostDuration,
    range: this.s.errBoostDuration,
  };

  public readonly unsavedChangesKey = 'household-defaults';

  constructor() {
    // A second visit renders the cached settings at once; the load below revalidates quietly.
    const cached = this._cache.settings();
    if (cached !== null) {
      this.applySettings(cached);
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
      const locked = this._saving() || !this.isAdmin();
      untracked(() => {
        if (locked)
          this.form.disable({ emitEvent: false });
        else
          this.form.enable({ emitEvent: false });

        this.policy.setDisabled(locked);
      });
    });
    inject(DestroyRef).onDestroy(() => this._unsaved.setDirty(this.unsavedChangesKey, false));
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
    const result = await this._api.setSettingsAsync({ general: patch });
    this._saving.set(false);

    if (result.ok) {
      this._cache.setSettings(result.value.settings);
      this._rejection.set(null);
      this.applySettings(result.value.settings);
      this._toast.show({ message: this.s.defaultsSaved, tone: 'neutral' });
      return;
    }

    const error = result.error;
    if (error.code === 'invalid_setting') {
      // The form stays; the violations show next to their fields until a value is edited again.
      this._rejection.set({ values: signature, mapped: mapSettingViolations(error, KEY_TO_CONTROL, this.s) });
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
      this.policy.policy(),
    ]);
  }

  private async loadAsync(): Promise<void> {
    this._requested = true;
    // Already showing data (cached or loaded): revalidate without a loading state.
    const quiet = this._loadState() === 'ready';
    if (!quiet)
      this._loadState.set('loading');

    const result = await this._api.getSettingsAsync();
    if (result.ok) {
      this._cache.setSettings(result.value.settings);
      // Never clobber a draft: with unsaved edits (or a save in flight) the fresh copy is only cached.
      if (!quiet || (!this.isDirty() && !this._saving()))
        this.applySettings(result.value.settings);

      this._loadState.set('ready');
      return;
    }

    this._requested = false;
    if (!quiet)
      this._loadState.set('failed');
  }

  private applySettings(settings: Settings): void {
    const general = settings.general;
    this._saved.set(general);
    this.form.setValue({
      frost: general.frost_protection_temp,
      boostTemp: general.boost_temp,
      awayDefault: general.away_temp_default,
      boostDuration: general.boost_duration_min,
    });
    this.policy.load(general.default_override_policy);
    this.form.markAsPristine();
    this.form.updateValueAndValidity();
  }
}
