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
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, ValidationErrors } from '@angular/forms';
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
  SelectComponent,
  SelectOption,
  SkeletonComponent,
  TextFieldComponent,
  ToastService,
} from '../../../shared/ui';
import {
  LEASE_LIMITS,
  MappedViolations,
  decimalInRange,
  mapSettingViolations,
  wholeNumberInRange,
} from '../model/settings-model';

type LoadState = 'loading' | 'ready' | 'failed';
type Lease = Settings['lease'];
type LeaseMode = Lease['mode'];

interface LeaseValues {
  mode: string | null;
  timer: number | null;
  interval: number | null;
  jitter: number | null;
  nudgeDelta: number | null;
  nudgeHold: number | null;
  alignedDelay: number | null;
  failure: number | null;
}

interface Rejection {
  values: string;
  mapped: MappedViolations;
}

// Form control -> `lease.*` key (04 § settings object). Also maps `invalid_setting` violations back to fields.
const CONTROL_TO_KEY = {
  mode: 'mode',
  timer: 'timer_min',
  interval: 'interval_min',
  jitter: 'jitter_min',
  nudgeDelta: 'nudge_delta_c',
  nudgeHold: 'nudge_hold_s',
  alignedDelay: 'aligned_write_delay_s',
  failure: 'failure_issue_after',
} as const satisfies Record<keyof LeaseValues, keyof Lease>;

const KEY_TO_CONTROL: Record<string, string> = Object.fromEntries(
  Object.entries(CONTROL_TO_KEY).map(([
    control,
    key,
  ]) => [
    `lease.${key}`,
    control,
  ]),
);

const MODES: readonly LeaseMode[] = [
  'renew_same',
  'renew_nudge',
  'aligned',
  'disabled',
];

function isLeaseMode(value: unknown): value is LeaseMode {
  return MODES.includes(value as LeaseMode);
}

// `interval_min` is 30..(timer_min - 20) (04 § settings object, FR-229). Re-checked when the timer changes.
function intervalValidator(control: AbstractControl): ValidationErrors | null {
  const value: unknown = control.value;
  if (value === null || value === '')
    return { required: true };

  const timer: unknown = control.parent?.get('timer')?.value;
  const max = typeof timer === 'number' ? timer - LEASE_LIMITS.interval.timerGap : LEASE_LIMITS.timer.max;
  const ok = typeof value === 'number' && Number.isInteger(value) && value >= LEASE_LIMITS.interval.min && value <= max;
  return ok ? null : { interval: true };
}

// `interval_min - jitter_min >= 25` (04): reported on the jitter field, re-checked when the interval changes.
function jitterValidator(control: AbstractControl): ValidationErrors | null {
  const value: unknown = control.value;
  if (value === null || value === '')
    return { required: true };

  if (
    typeof value !== 'number'
    || !Number.isInteger(value)
    || value < LEASE_LIMITS.jitter.min
    || value > LEASE_LIMITS.jitter.max
  )
    return { jitter: true };

  const interval: unknown = control.parent?.get('interval')?.value;
  if (typeof interval === 'number' && interval - value < LEASE_LIMITS.minSpread)
    return { spread: true };

  return null;
}

// S-05e Tado manual-control timer (05 § S-05, FR-228, FR-229): lease mode and timing (`lease.*`), with the warning that the Tado
// Timer must match the Tado app (08 Tado app settings, item 1). Timing fields that the chosen mode does not use are
// hidden, disabled and not sent. Client-side checks mirror 04's ranges; the server's `invalid_setting` violations
// are mapped to the fields.
@Component({
  selector: 'hw-lease-settings-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    EmptyStateComponent,
    PageHeaderComponent,
    ReactiveFormsModule,
    SelectComponent,
    SkeletonComponent,
    TextFieldComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './lease-settings-page.component.html',
  styleUrl: './lease-settings-page.component.less',
})
export class LeaseSettingsPageComponent implements HasUnsavedChanges {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _toast = inject(ToastService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _loadState = signal<LoadState>('loading');
  private readonly _saved = signal<Lease | null>(null);
  private readonly _saving = signal(false);
  private readonly _rejection = signal<Rejection | null>(null);
  private _requested = false;

  protected readonly s = inject(STRINGS).settings;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly backUrl = APP_PATHS.settings;

  protected readonly modeOptions: SelectOption[] = [
    { value: 'renew_same', label: this.s.leaseModeRenewSame, hint: this.s.leaseModeHintRenewSame },
    { value: 'renew_nudge', label: this.s.leaseModeRenewNudge, hint: this.s.leaseModeHintRenewNudge },
    { value: 'aligned', label: this.s.leaseModeAligned, hint: this.s.leaseModeHintAligned },
    { value: 'disabled', label: this.s.leaseModeDisabled, hint: this.s.leaseModeHintDisabled },
  ];

  protected readonly form = new FormGroup({
    mode: new FormControl<string | null>('renew_same'),
    timer: new FormControl<number | null>(null, {
      validators: [
        wholeNumberInRange(LEASE_LIMITS.timer.min, LEASE_LIMITS.timer.max, 'timer'),
      ],
    }),
    interval: new FormControl<number | null>(null, { validators: [
      intervalValidator,
    ] }),
    jitter: new FormControl<number | null>(null, { validators: [
      jitterValidator,
    ] }),
    nudgeDelta: new FormControl<number | null>(null, {
      validators: [
        decimalInRange(LEASE_LIMITS.nudgeDelta.min, LEASE_LIMITS.nudgeDelta.max, 'nudgeDelta'),
      ],
    }),
    nudgeHold: new FormControl<number | null>(null, {
      validators: [
        wholeNumberInRange(LEASE_LIMITS.nudgeHold.min, LEASE_LIMITS.nudgeHold.max, 'nudgeHold'),
      ],
    }),
    alignedDelay: new FormControl<number | null>(null, {
      validators: [
        wholeNumberInRange(LEASE_LIMITS.alignedDelay.min, LEASE_LIMITS.alignedDelay.max, 'alignedDelay'),
      ],
    }),
    failure: new FormControl<number | null>(null, {
      validators: [
        wholeNumberInRange(LEASE_LIMITS.failure.min, LEASE_LIMITS.failure.max, 'failure'),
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
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly mode = computed<LeaseMode>(() => {
    const mode = this._values().mode;
    return isLeaseMode(mode) ? mode : 'renew_same';
  });
  // Which timing fields the mode uses (09 § Lease pattern): nudge fields for `renew_nudge`, the write delay for
  // `aligned`, and no timing at all when the lease is disabled.
  protected readonly showTiming = computed(() => this.mode() !== 'disabled');
  protected readonly showNudge = computed(() => this.mode() === 'renew_nudge');
  protected readonly showAligned = computed(() => this.mode() === 'aligned');
  protected readonly modeWarning = computed(() => (this.mode() === 'disabled' ? this.s.leaseDisabledWarning : null));

  // The changed, visible fields as the partial `lease` patch to send.
  protected readonly patch = computed<Partial<Lease>>(() => {
    const saved = this._saved();
    const values = this._values();
    const changes: Record<string, unknown> = {};
    if (saved === null)
      return changes;

    const active = this.activeControls();
    for (const control of active) {
      const key = CONTROL_TO_KEY[control];
      const value = values[control];
      if (value !== null && value !== saved[key])
        changes[key] = value;
    }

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
    return rejection !== null && rejection.values === JSON.stringify(this._values()) ? rejection.mapped : null;
  });
  protected readonly generalViolations = computed(() => this.violations()?.general ?? []);
  protected readonly fieldErrors = computed(() => this.violations()?.fields ?? {});

  protected readonly timerErrors = { required: this.s.errLeaseTimer, timer: this.s.errLeaseTimer };
  protected readonly intervalErrors = { required: this.s.errLeaseInterval, interval: this.s.errLeaseInterval };
  protected readonly jitterErrors = {
    required: this.s.errLeaseJitter,
    jitter: this.s.errLeaseJitter,
    spread: this.s.errLeaseSpread,
  };
  protected readonly nudgeDeltaErrors = { required: this.s.errLeaseNudgeDelta, nudgeDelta: this.s.errLeaseNudgeDelta };
  protected readonly nudgeHoldErrors = { required: this.s.errLeaseNudgeHold, nudgeHold: this.s.errLeaseNudgeHold };
  protected readonly alignedDelayErrors = {
    required: this.s.errLeaseAlignedDelay,
    alignedDelay: this.s.errLeaseAlignedDelay,
  };
  protected readonly failureErrors = { required: this.s.errLeaseFailure, failure: this.s.errLeaseFailure };

  public readonly unsavedChangesKey = 'lease-settings';

  constructor() {
    const controls = this.form.controls;
    // Cross-field rules: timer -> interval -> jitter (no cycle).
    controls.timer.valueChanges.subscribe(() => controls.interval.updateValueAndValidity());
    controls.interval.valueChanges.subscribe(() => controls.jitter.updateValueAndValidity());
    controls.mode.valueChanges.subscribe(() => this.syncVisibility());

    // A second visit renders the cached settings at once; the load below revalidates quietly.
    const cached = this._cache.settings();
    if (cached !== null) {
      this.applyLease(cached.lease);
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
        else {
          this.form.enable({ emitEvent: false });
          this.syncVisibility();
        }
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
    const signature = JSON.stringify(this._values());
    this._saving.set(true);
    const result = await this._api.setSettingsAsync({ lease: patch });
    this._saving.set(false);

    if (result.ok) {
      this._cache.setSettings(result.value.settings);
      this._rejection.set(null);
      this.applyLease(result.value.settings.lease);
      this._toast.show({ message: this.s.leaseSaved, tone: 'neutral' });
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

  private activeControls(): (keyof LeaseValues)[] {
    const active: (keyof LeaseValues)[] = [
      'mode',
    ];
    if (this.showTiming())
      active.push('timer', 'interval', 'jitter', 'failure');

    if (this.showNudge())
      active.push('nudgeDelta', 'nudgeHold');

    if (this.showAligned())
      active.push('alignedDelay');

    return active;
  }

  // Fields that the chosen mode does not use are disabled: they are not validated and not sent.
  private syncVisibility(): void {
    const controls = this.form.controls;
    // Read the control, not the mode signal: the group's value signal updates after this control emits.
    const raw = controls.mode.value;
    const mode: LeaseMode = isLeaseMode(raw) ? raw : 'renew_same';
    const set = (control: AbstractControl, on: boolean): void => {
      if (on && control.disabled)
        control.enable({ emitEvent: false });
      else if (!on && control.enabled)
        control.disable({ emitEvent: false });
    };
    const timing = mode !== 'disabled';
    set(controls.timer, timing);
    set(controls.interval, timing);
    set(controls.jitter, timing);
    set(controls.failure, timing);
    set(controls.nudgeDelta, mode === 'renew_nudge');
    set(controls.nudgeHold, mode === 'renew_nudge');
    set(controls.alignedDelay, mode === 'aligned');
    this.form.updateValueAndValidity();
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
        this.applyLease(result.value.settings.lease);

      this._loadState.set('ready');
      return;
    }

    this._requested = false;
    if (!quiet)
      this._loadState.set('failed');
  }

  private applyLease(lease: Lease): void {
    this._saved.set(lease);
    this.form.setValue({
      mode: lease.mode,
      timer: lease.timer_min,
      interval: lease.interval_min,
      jitter: lease.jitter_min,
      nudgeDelta: lease.nudge_delta_c,
      nudgeHold: lease.nudge_hold_s,
      alignedDelay: lease.aligned_write_delay_s,
      failure: lease.failure_issue_after,
    });
    this.syncVisibility();
    this.form.markAsPristine();
  }
}
