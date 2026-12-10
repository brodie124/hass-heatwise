import { IconName } from './icon/icons';

// State-colour tones map 1:1 to the design tokens (05 § Visual direction): --hw-<tone> and --hw-<tone>-soft.
export type Tone = 'neutral' | 'heat' | 'cool' | 'comfort' | 'off' | 'manual' | 'alert' | 'stale';

export type OptionValue = string | number | boolean | null;

export interface SelectOption {
  value: OptionValue;
  label: string;
  disabled?: boolean;
  hint?: string;
}

export interface SegmentOption {
  value: OptionValue;
  label: string;
  icon?: IconName;
  disabled?: boolean;
  // Lighter second part of the label ("Weekdays" + "Mon–Fri"). Part of the accessible name.
  detail?: string;
}

export type NavTarget = string | string[];
