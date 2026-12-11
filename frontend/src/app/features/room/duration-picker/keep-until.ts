import { OverrideEnd } from '../../../core/api/models/common';
import { MAX_DURATION_MIN, MIN_DURATION_MIN } from './end-choice';

// "Keep this until" (Room.html): the four fixed choices plus Custom, mapped to the backend override `end`.
export type KeepOption = 'next' | 'hour' | 'two_hours' | 'ever' | 'custom';

export const HOUR_MIN = 60;
export const TWO_HOURS_MIN = 120;
// What the Custom stepper starts at (2 h 30 min) until the user has picked a length.
export const DEFAULT_CUSTOM_MIN = 150;

// 5-minute steps below one hour, 15-minute steps from one hour up; going down from exactly 60 steps 5 (55).
export function stepCustom(minutes: number, direction: 1 | -1): number {
  const step = (direction > 0 ? minutes < HOUR_MIN : minutes <= HOUR_MIN) ? 5 : 15;
  return Math.max(MIN_DURATION_MIN, Math.min(MAX_DURATION_MIN, minutes + direction * step));
}

export function optionOf(end: OverrideEnd): KeepOption {
  switch (end.type) {
    case 'until_next_block':
      return 'next';
    case 'until_resumed':
      return 'ever';
    case 'fixed_duration':
      if (end.duration_min === HOUR_MIN)
        return 'hour';

      return end.duration_min === TWO_HOURS_MIN ? 'two_hours' : 'custom';
  }
}

export function endOf(option: KeepOption, customMin: number): OverrideEnd {
  switch (option) {
    case 'next':
      return { type: 'until_next_block' };
    case 'ever':
      return { type: 'until_resumed' };
    case 'hour':
      return { type: 'fixed_duration', duration_min: HOUR_MIN };
    case 'two_hours':
      return { type: 'fixed_duration', duration_min: TWO_HOURS_MIN };
    case 'custom':
      return { type: 'fixed_duration', duration_min: customMin };
  }
}

// The length the Custom stepper starts from: the current end when it is a custom length, else the default.
export function customStart(end: OverrideEnd): number {
  return optionOf(end) === 'custom' && end.duration_min !== undefined ? end.duration_min : DEFAULT_CUSTOM_MIN;
}
