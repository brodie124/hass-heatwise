import { OverrideEnd } from '../../../core/api/models/common';

// IR-26 / 04 `heatwise/rooms/override/set` `end`: duration_min 15-720, only for fixed_duration.
export const MIN_DURATION_MIN = 15;
export const MAX_DURATION_MIN = 720;
export const PRESET_DURATIONS_MIN: readonly number[] = [
  60,
  120,
  180,
];

export function isPresetDuration(minutes: number | undefined): boolean {
  return minutes !== undefined && PRESET_DURATIONS_MIN.includes(minutes);
}

export function isValidDuration(minutes: number | null | undefined): minutes is number {
  return (
    typeof minutes === 'number'
    && Number.isInteger(minutes)
    && minutes >= MIN_DURATION_MIN
    && minutes <= MAX_DURATION_MIN
  );
}

// Wire shape: `duration_min` only for fixed_duration.
export function normalizeEnd(end: OverrideEnd): OverrideEnd {
  if (end.type === 'fixed_duration' && end.duration_min !== undefined)
    return { type: 'fixed_duration', duration_min: end.duration_min };

  return { type: end.type };
}

export function sameEnd(a: OverrideEnd, b: OverrideEnd): boolean {
  if (a.type !== b.type)
    return false;

  return a.type !== 'fixed_duration' || a.duration_min === b.duration_min;
}
