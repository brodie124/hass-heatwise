import { IsoTimestamp, OverridePolicy, Target, Uuid, Violation, Weekday } from './common';
import { RoomEntityMap } from './state';

// 04 § rooms map / schedules map / settings object (display unit applied by the server).
export interface RoomZone {
  entity_id: string;
  profile: 'tado_homekit' | 'generic';
}

export interface RoomSensors {
  temperature: string | null;
  humidity: string | null;
  window_contacts: string[];
}

export interface Room {
  id: Uuid;
  name: string;
  enabled: boolean;
  sort_order: number;
  area_id: string | null;
  zones: RoomZone[];
  zone_write_mode: 'all' | 'primary';
  primary_zone: string | null;
  sensors: RoomSensors;
  schedule_id: Uuid;
  fallback_schedule_id: Uuid | null;
  // `null` = use the household default (follows later changes to `general.default_override_policy`).
  override_policy: OverridePolicy | null;
  away_temp: number | null;
  presence_enabled: boolean;
  window_enabled: boolean;
  preheat_enabled: boolean;
  preheat_level: 'eco' | 'balance' | 'comfort';
  revision: number;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
  deleted_at: IsoTimestamp | null;
}

export interface ScheduleBlock {
  start: string; // "HH:MM"
  target: Target;
  // Missing means true: the block is capped at the away temperature while the house is Away. Only ever sent as false.
  respect_presence?: boolean;
}

export type ScheduleDays = Record<Weekday, ScheduleBlock[]>;

// `schedules/set` accepts the "copy:<day>" shorthand per day.
export type ScheduleDaysInput = Record<Weekday, ScheduleBlock[] | `copy:${Weekday}`>;

export interface Schedule {
  id: Uuid;
  room_id: Uuid;
  kind: 'room' | 'fallback';
  days: ScheduleDays;
  revision: number;
  updated_at: IsoTimestamp;
  updated_by_user_id: string | null;
  deleted_at: IsoTimestamp | null;
}

export interface ScheduleViolation extends Violation {
  day: Weekday;
  index: number;
}

// A type alias (not an interface) so `SettingsPatch` treats the section as a partial-able record.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type PresenceSettings = {
  source: 'ha_person';
  auto_mode: boolean;
  participants: string[];
  approach_zone: string | null;
  approach_timeout_min: number;
};

export interface PresenceCandidatePerson {
  entity_id: string;
  name: string;
  state: string;
}

export interface PresenceCandidateZone {
  entity_id: string;
  name: string;
  radius_m: number;
}

// `heatwise/presence/candidates` (admin): the UI filters zone.home out of `zones`.
export interface PresenceCandidates {
  persons: PresenceCandidatePerson[];
  zones: PresenceCandidateZone[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPresenceCandidates(value: unknown): value is PresenceCandidates {
  if (!isRecord(value) || !Array.isArray(value['persons']) || !Array.isArray(value['zones']))
    return false;

  return value['persons'].every(
    person =>
      isRecord(person)
      && typeof person['entity_id'] === 'string'
      && typeof person['name'] === 'string'
      && typeof person['state'] === 'string',
  )
  && value['zones'].every(
    zone =>
      isRecord(zone)
      && typeof zone['entity_id'] === 'string'
      && typeof zone['name'] === 'string'
      && typeof zone['radius_m'] === 'number',
  );
}

// MVP slice of the settings object (04 § settings object). P2/P3 sections are carried through untyped.
export interface Settings {
  general: {
    temp_min: number;
    temp_max: number;
    frost_protection_temp: number;
    off_strategy: 'hvac_off' | 'frost_setpoint';
    default_override_policy: OverridePolicy;
    boost_temp: number;
    boost_duration_min: number;
    archive_retention_days: number;
    new_device_repairs_issue: boolean;
    statistics_sensors: boolean;
    default_schedule: ScheduleDaysInput;
    // 5.0-21.0 in steps of 0.5, default 16 (05 § S-05c).
    away_temp_default: number;
    [key: string]: unknown;
  };
  // ADR-021: presence comes from HA `person` entities; `source` is read-only.
  presence: PresenceSettings;
  detection: Record<string, unknown>;
  lease: {
    mode: 'renew_same' | 'renew_nudge' | 'aligned' | 'disabled';
    timer_min: number;
    interval_min: number;
    jitter_min: number;
    nudge_delta_c: number;
    nudge_hold_s: number;
    aligned_write_delay_s: number;
    failure_issue_after: number;
  };
  writes: Record<string, unknown>;
  [section: string]: unknown;
}

export type SettingsPatch = {
  [Section in keyof Settings]?: Settings[Section] extends Record<string, unknown>
    ? Partial<Settings[Section]>
    : Settings[Section];
};

export interface Suggestion {
  id: string;
  entity_id: string;
  entity_name: string | null;
  device_name: string | null;
  area_id: string | null;
  area_name: string | null;
  kind: 'new_room' | 'add_to_room';
  target_room_id: Uuid | null;
  detected_at: IsoTimestamp;
}

export interface EntityCandidate {
  entity_id: string;
  name: string;
  device_name: string | null;
  area_id: string | null;
  area_name: string | null;
  platform: string;
  [key: string]: unknown;
}

export interface ClimateCandidate extends EntityCandidate {
  suggested_profile: 'tado_homekit' | 'generic';
  assigned_room_id: Uuid | null;
}

export interface AreaRef {
  area_id: string;
  name: string;
}

export interface EntityCandidates {
  climates: ClimateCandidate[];
  temperature_sensors: EntityCandidate[];
  humidity_sensors: EntityCandidate[];
  window_contacts: EntityCandidate[];
  areas: AreaRef[];
}

export interface ImportRemap {
  entity_id: string;
  role: string;
  candidates: string[];
}

export type ImportSummary = Record<string, unknown>;

export type ImportMode = 'replace' | 'merge' | 'copy';

export type RoomEntitiesMap = RoomEntityMap;
