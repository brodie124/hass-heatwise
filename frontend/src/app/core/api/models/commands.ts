import { OverrideEnd, OverridePolicy, Target, TemperatureUnit, Uuid } from './common';
import {
  EntityCandidates,
  PresenceCandidates,
  ImportMode,
  ImportRemap,
  ImportSummary,
  Room,
  RoomSensors,
  RoomZone,
  Schedule,
  ScheduleDaysInput,
  Settings,
  Suggestion,
} from './config';
import { GlobalState, RoomEntityMap, RoomState, Snapshot, UserFlags } from './state';

// Params and results of the MVP commands in 04 § Catalogue. P2 and Backlog commands are not modelled.

export interface InfoResult {
  integration_version: string;
  api_version: number;
  min_client_api_version: number;
  ha_version: string;
  phases: string[];
  user: UserFlags & { name: string };
  unit: TemperatureUnit;
  time_zone: string;
}

// Results that contain temperatures also carry `unit` (04 § Conventions); the values are already in that unit.
export interface RoomsListResult {
  rooms: Room[];
  unit?: TemperatureUnit;
}

export interface RoomGetResult {
  room: Room;
  schedule: Schedule;
  entities: RoomEntityMap;
  unit?: TemperatureUnit;
}

export interface RoomCreateParams {
  name: string;
  zones: { entity_id: string; profile?: RoomZone['profile'] }[];
  sensors?: Partial<RoomSensors>;
  area_id?: string | null;
  override_policy?: OverridePolicy;
  away_temp?: number | null;
  presence_enabled?: boolean;
  window_enabled?: boolean;
  preheat_enabled?: boolean;
  schedule?: ScheduleDaysInput;
  from_suggestion_id?: string;
}

// Any updatable field of a room (partial).
export type RoomUpdateFields = Partial<
  Pick<
    Room,
    | 'name'
    | 'enabled'
    | 'area_id'
    | 'zones'
    | 'zone_write_mode'
    | 'primary_zone'
    | 'sensors'
    | 'override_policy'
    | 'away_temp'
    | 'presence_enabled'
    | 'window_enabled'
    | 'preheat_enabled'
    | 'preheat_level'
  >
>;

export interface RoomResult {
  room: Room;
  unit?: TemperatureUnit;
}

export interface RoomRestoreResult {
  room: Room;
  dropped_zones: string[];
  unit?: TemperatureUnit;
}

export interface ScheduleResult {
  schedule: Schedule | null;
  unit?: TemperatureUnit;
}

export interface RoomStateResult {
  room_state: RoomState;
}

export interface ResumeAllResult {
  resumed: Uuid[];
}

export interface GlobalStateResult {
  global_state: GlobalState;
}

export interface SettingsResult {
  settings: Settings;
  unit?: TemperatureUnit;
}

export type NoticeId = 'data_reset' | 'tado_settings';
// Notices that can be shown again (`heatwise/notices/reset`).
export type ResettableNoticeId = 'tado_settings';

export interface SuggestionsListResult {
  pending: Suggestion[];
  ignored_count: number;
}

// `room?` of suggestions/accept: create params with defaults pre-filled.
export type SuggestionAcceptParams =
  { suggestion_id: string; room_id: Uuid } | { suggestion_id: string; room?: Partial<RoomCreateParams> };

export interface SuggestionsPendingResult {
  pending: Suggestion[];
}

export interface ImportParams {
  document: unknown;
  mode: ImportMode;
  entity_map?: Record<string, string | null>;
  dry_run: boolean;
}

export interface ImportDryRunResult {
  summary: ImportSummary;
  remap_required: ImportRemap[];
  warnings: string[];
}

export interface ImportRunResult {
  summary: ImportSummary;
}

export type SnapshotResult = Snapshot;
export type CandidatesResult = EntityCandidates;
export type PresenceCandidatesResult = PresenceCandidates;
export type OverrideTarget = Target;
export type OverrideEndParam = OverrideEnd;
