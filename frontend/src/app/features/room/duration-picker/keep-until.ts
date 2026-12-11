import { OverrideEnd } from '../../../core/api/models/common';

// "Keep this until" row value: which named choice the current end is, for the label ("Next change", "For 2 hours").
export type KeepOption = 'next' | 'hour' | 'two_hours' | 'ever' | 'custom';

export const HOUR_MIN = 60;
export const TWO_HOURS_MIN = 120;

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
