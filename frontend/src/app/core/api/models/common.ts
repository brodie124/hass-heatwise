// Shared wire types (04 § Conventions). Times of day are HA-local "HH:MM", timestamps UTC ISO-8601.
export type Uuid = string;
export type IsoTimestamp = string;
export type TemperatureUnit = '°C' | '°F';

// A temperature target: a number in the payload's `unit`, or "off".
export type Target = number | 'off';

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const WEEKDAYS: readonly Weekday[] = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
];

export type OverrideEndType = 'until_next_block' | 'fixed_duration' | 'until_resumed';

// `heatwise/rooms/override/set` `end` (IR-26): duration_min 15-720, only for fixed_duration.
export interface OverrideEnd {
  type: OverrideEndType;
  duration_min?: number;
}

// Room override policy (04 § rooms map).
export type OverridePolicy = OverrideEnd;

// MVP global modes. `away` is P2 and returns phase_disabled, so it is not selectable.
export type GlobalMode = 'home' | 'away' | 'off';
export type SettableGlobalMode = 'home' | 'off';

// `invalid_schedule`: `{ day, index, rule }` with a 0-based block `index` (null for a day-level problem, day "*" for a
// malformed week). `invalid_setting`: `{ key, rule, detail? }`.
export interface Violation {
  day?: Weekday | '*';
  index?: number | null;
  rule: string;
  [key: string]: unknown;
}
