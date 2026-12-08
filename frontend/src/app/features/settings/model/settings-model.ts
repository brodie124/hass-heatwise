import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import { ApiError, settingViolations } from '../../../core/api/api-error';
import { OverrideEnd, OverridePolicy, TemperatureUnit } from '../../../core/api/models/common';
import { Violation } from '../../../core/api/models/common';
import { Strings } from '../../../core/strings/strings';

// 04 § settings object: limits of every setting this package edits. Temperatures are °C in 04; the server sends and
// accepts values in HA's display unit, so the limits are converted for display (IR-15, 04 § Conventions).
export const FROST_RANGE_C = { min: 5, max: 12 } as const;
export const AWAY_RANGE_C = { min: 5, max: 21 } as const;
export const APPROACH_TIMEOUT_RANGE = { min: 10, max: 240 } as const;
export const BOOST_DURATION_RANGE = { min: 5, max: 180 } as const;
export const POLICY_DURATION_RANGE = { min: 5, max: 720 } as const;
export const POLICY_DURATION_DEFAULT = 120;

export const LEASE_LIMITS = {
  timer: { min: 60, max: 720 },
  interval: { min: 30, timerGap: 20 },
  jitter: { min: 0, max: 15 },
  minSpread: 25,
  nudgeDelta: { min: 0.1, max: 1 },
  nudgeHold: { min: 2, max: 30 },
  alignedDelay: { min: 0, max: 600 },
  failure: { min: 1, max: 10 },
} as const;

const round1 = (value: number): number => Math.round(value * 10) / 10;

// A fixed °C limit in the display unit (one decimal).
export function limitInUnit(celsius: number, unit: TemperatureUnit): number {
  return unit === '°F' ? round1((celsius * 9) / 5 + 32) : celsius;
}

export function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

// --- validators (client-side range checks mirroring 04; the server stays authoritative) --------------------------

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === '';

export function wholeNumberInRange(min: number, max: number, key: string): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const value: unknown = control.value;
    if (isEmpty(value))
      return { required: true };

    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? null
      : { [key]: true };
  };
}

// °C values move in 0.5 steps; in °F the server rounds to the nearest 0.5 °C, so only the range is checked.
export function temperatureInRange(min: () => number, max: () => number, unit: () => TemperatureUnit): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const value: unknown = control.value;
    if (isEmpty(value))
      return { required: true };

    if (typeof value !== 'number' || Number.isNaN(value))
      return { range: true };

    if (value < min() || value > max())
      return { range: true };

    if (unit() === '°C' && Math.abs(value * 2 - Math.round(value * 2)) > 1e-9)
      return { step: true };

    return null;
  };
}

export function decimalInRange(min: number, max: number, key: string): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const value: unknown = control.value;
    if (isEmpty(value))
      return { required: true };

    if (typeof value !== 'number' || Number.isNaN(value) || value < min || value > max)
      return { [key]: true };

    // One decimal place.
    return Math.abs(value * 10 - Math.round(value * 10)) > 1e-9 ? { [key]: true } : null;
  };
}

// --- override policy ------------------------------------------------------------------------------------------

export interface PolicyFormValue {
  type: OverrideEnd['type'];
  duration_min: number | null;
}

export function policyToForm(policy: OverridePolicy): PolicyFormValue {
  return {
    type: policy.type,
    duration_min: policy.type === 'fixed_duration' ? (policy.duration_min ?? POLICY_DURATION_DEFAULT) : null,
  };
}

// MVP has no `always_revert` (design decision, FR-219 retired): anything else falls back to the next block.
export function policyFromForm(value: PolicyFormValue): OverridePolicy {
  if (value.type === 'fixed_duration')
    return { type: 'fixed_duration', duration_min: value.duration_min ?? POLICY_DURATION_DEFAULT };

  return { type: value.type };
}

export function policySummary(policy: OverridePolicy, s: Strings['settings']): string {
  switch (policy.type) {
    case 'fixed_duration':
      return s.policyValueFixedDuration(policy.duration_min ?? POLICY_DURATION_DEFAULT);
    case 'until_resumed':
      return s.policyValueUntilResumed;
    default:
      return s.policyValueUntilNextBlock;
  }
}

// The wording of a policy as a choice ("Until next schedule change"), used for the inherited-default labels.
export function policyChoiceLabel(policy: OverridePolicy, s: Strings['settings']): string {
  switch (policy.type) {
    case 'fixed_duration':
      return s.policyCurrentFixedDuration(policy.duration_min ?? POLICY_DURATION_DEFAULT);
    case 'until_resumed':
      return s.policyUntilResumed;
    default:
      return s.policyUntilNextBlock;
  }
}

// Index row value of a room: its own policy, or "Household default · <what the default currently is>" when it has none.
export function roomPolicySummary(
  policy: OverridePolicy | null,
  householdDefault: OverridePolicy | null,
  s: Strings['settings'],
): string {
  if (policy !== null)
    return policySummary(policy, s);

  return householdDefault === null ? s.policyInherit : s.policyValueInherited(policyChoiceLabel(householdDefault, s));
}

// --- server violations (04: `invalid_setting` carries data.violations[]; the item shape is only specified as
//     `rule`, so a setting key is read defensively from `key` / `setting` / `field` / `path`) ------------------

const KEY_FIELDS = [
  'key',
  'setting',
  'field',
  'path',
] as const;

export function violationKey(violation: Violation): string | null {
  for (const name of KEY_FIELDS) {
    const value = violation[name];
    if (typeof value === 'string' && value !== '')
      return value.replace(/^settings\./, '');
  }

  return null;
}

export interface MappedViolations {
  // control name -> message
  fields: Record<string, string>;
  // violations that could not be placed on a field
  general: string[];
}

// Maps `invalid_setting` violations to form controls. `keyToControl` maps a settings key (`general.boost_temp`, or
// `duration_min` for a policy) to the control name; every other violation becomes a general line.
export function mapSettingViolations(
  error: ApiError,
  keyToControl: Record<string, string>,
  s: Strings['settings'],
): MappedViolations {
  const mapped: MappedViolations = { fields: {}, general: [] };
  for (const violation of settingViolations(error)) {
    const key = violationKey(violation);
    const control = key === null ? undefined : keyToControl[key];
    if (control === undefined)
      mapped.general.push(s.serverViolation(violation.rule));
    else
      mapped.fields[control] = s.serverFieldViolation(violation.rule);
  }

  return mapped;
}
