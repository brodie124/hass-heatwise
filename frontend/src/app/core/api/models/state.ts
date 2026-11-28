import { GlobalMode, IsoTimestamp, OverrideEndType, TemperatureUnit, Target, Uuid } from './common';

// 04 § Subscription events.
export type RoomReason =
  | 'schedule'
  | 'override'
  | 'manual_on_device'
  | 'boost'
  | 'away'
  | 'arriving'
  | 'preheat'
  | 'window'
  | 'global_off'
  | 'frost_floor'
  | 'disabled'
  | 'unavailable';

export type OverrideLabelKey = 'manual' | 'manual_on_device' | 'manual_in_ha' | 'manual_found_on_device' | 'boost';

export interface RoomOverride {
  source: 'app' | 'entity' | 'boost' | 'external' | 'reconciled';
  sub_source: string | null;
  label_key: OverrideLabelKey;
  target: Target;
  end_type: OverrideEndType;
  ends_at: IsoTimestamp | null;
}

export type ZoneWriteState = 'ok' | 'pending' | 'failed' | 'deferred';

export interface ZoneState {
  entity_id: string;
  name: string;
  available: boolean;
  hvac_mode: string;
  target: number | null;
  current_temperature: number | null;
  hvac_action: string | null;
  write_state: ZoneWriteState;
  lease_due_at: IsoTimestamp | null;
}

export interface RoomEntityMap {
  climate: string;
  temperature: string;
  target: string;
  heating_demand: string;
  humidity: string;
  window: string;
  override: string;
  heating: string;
}

export interface RoomState {
  room_id: Uuid;
  name: string;
  sort_order: number;
  enabled: boolean;
  current_temperature: number | null;
  current_temperature_at: IsoTimestamp | null;
  humidity: number | null;
  effective_target: Target | null;
  scheduled_target: Target;
  reason: RoomReason;
  override: RoomOverride | null;
  next_change: { at: IsoTimestamp; target: Target } | null;
  preheat: { for_block_at: IsoTimestamp; target: number; started_at: IsoTimestamp } | null;
  window: { state: 'closed' | 'open_pending' | 'open' | 'close_pending' | 'suppressed'; since: IsoTimestamp } | null;
  heating: boolean;
  heating_demand: number;
  min_target: number;
  max_target: number;
  zones: ZoneState[];
  entities: RoomEntityMap;
}

export type HousePresence = 'home' | 'arriving' | 'away' | 'unknown';

export interface GlobalState {
  mode: GlobalMode;
  mode_source: 'manual' | 'presence';
  changed_at: IsoTimestamp;
  house_presence: HousePresence;
  reason_text_key: string | null;
  phones: {
    device_id: Uuid;
    name: string;
    state: string;
    state_since: IsoTimestamp;
    stale: boolean;
  }[];
}

export interface UserFlags {
  id: string;
  name?: string;
  is_admin: boolean;
  can_control: boolean;
}

export interface SnapshotNotice {
  id: string;
  severity: string;
}

export interface Snapshot {
  config_revision: number;
  server_time: IsoTimestamp;
  unit: TemperatureUnit;
  time_zone: string;
  integration_version: string;
  api_version: number;
  user: UserFlags;
  global: GlobalState;
  rooms: RoomState[];
  pending_suggestions: number;
  data_reset: { at: IsoTimestamp; reason: string } | null;
  notices: SnapshotNotice[];
}

export type ConfigChangeKind = 'rooms' | 'schedules' | 'settings' | 'devices';

export interface ConfigChange {
  what: ConfigChangeKind;
  ids: string[];
  config_revision: number;
}

export type NoticeCode =
  | 'write_failed'
  | 'lease_failing'
  | 'reconciled_override'
  | 'tado_fallback_reasserted'
  | 'window_timeout'
  | 'pairing_already_confirmed';

export interface NoticeEvent {
  code: NoticeCode;
  room_id?: Uuid;
  zone?: string;
  device_id?: Uuid;
  at: IsoTimestamp;
  data: Record<string, unknown>;
}

// `device` events are P2 and not handled in MVP.
export type SubscriptionEvent =
  | { type: 'snapshot'; data: Snapshot }
  | { type: 'room_state'; data: RoomState }
  | { type: 'global_state'; data: GlobalState }
  | { type: 'config'; data: ConfigChange }
  | { type: 'suggestions'; data: { pending_count: number } }
  | { type: 'notice'; data: NoticeEvent }
  | { type: 'device'; data: Record<string, unknown> };
