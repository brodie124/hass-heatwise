import { GlobalMode, TemperatureUnit } from '../api/models/common';
import { Schedule } from '../api/models/config';
import { GlobalState, RoomState, Snapshot } from '../api/models/state';

// 05 § Offline cache of last-known state. Pure rules; storage backends live in snapshot-cache.service.ts.
export const SNAPSHOT_SCHEMA = 1;
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const SNAPSHOT_WRITE_INTERVAL_MS = 10_000;

// Reduced display data: no tokens, no pairing payloads, no exports, no history, no picker lists, and no
// entity IDs (the room's `entities` map is not needed to show last-known values).
export interface CachedRoom {
  room_id: string;
  name: string;
  sort_order: number;
  enabled: boolean;
  current_temperature: number | null;
  current_temperature_at: string | null;
  humidity: number | null;
  effective_target: RoomState['effective_target'];
  scheduled_target: RoomState['scheduled_target'];
  reason: RoomState['reason'];
  override: RoomState['override'];
  next_change: RoomState['next_change'];
  heating: boolean;
  min_target: number;
  max_target: number;
  zones: { name: string; available: boolean }[];
}

export interface CachedDisplayData {
  global: { mode: GlobalMode; mode_source: GlobalState['mode_source']; reason_text_key: string | null };
  rooms: CachedRoom[];
  // Schedules last fetched with heatwise/schedules/get, for read-only viewing.
  schedules: Record<string, Schedule>;
  user: { id: string; is_admin: boolean; can_control: boolean };
  unit: TemperatureUnit;
  time_zone: string;
  integration_version: string;
  api_version: number;
}

export interface CachedSnapshotRecord {
  schema: number;
  hassUrl: string;
  userId: string;
  receivedAt: number;
  data: CachedDisplayData;
}

export interface CacheSession {
  hassUrl: string;
  userId: string;
}

export type CacheEvaluation =
  | { status: 'ok'; record: CachedSnapshotRecord }
  | { status: 'empty' }
  | { status: 'expired'; receivedAt: number }
  // 'discard' = unknown schema or a different HA URL / user: the record must be deleted, never shown.
  | { status: 'discard' };

export function roomToCached(room: RoomState): CachedRoom {
  return {
    room_id: room.room_id,
    name: room.name,
    sort_order: room.sort_order,
    enabled: room.enabled,
    current_temperature: room.current_temperature,
    current_temperature_at: room.current_temperature_at,
    humidity: room.humidity,
    effective_target: room.effective_target,
    scheduled_target: room.scheduled_target,
    reason: room.reason,
    override: room.override,
    next_change: room.next_change,
    heating: room.heating,
    min_target: room.min_target,
    max_target: room.max_target,
    zones: room.zones.map(zone => ({ name: zone.name, available: zone.available })),
  };
}

// A cached room as a RoomState for read-only display; fields that are not cached are neutral.
export function cachedToRoomState(room: CachedRoom): RoomState {
  return {
    ...room,
    preheat: null,
    window: null,
    heating_demand: room.heating ? 100 : 0,
    zones: room.zones.map(zone => ({
      entity_id: '',
      name: zone.name,
      available: zone.available,
      hvac_mode: '',
      target: null,
      current_temperature: null,
      hvac_action: null,
      write_state: 'ok' as const,
      lease_due_at: null,
    })),
    entities: {
      climate: '',
      temperature: '',
      target: '',
      heating_demand: '',
      humidity: '',
      window: '',
      override: '',
      heating: '',
    },
  };
}

export function buildRecord(
  session: CacheSession,
  snapshot: Pick<Snapshot, 'global' | 'rooms' | 'user' | 'unit' | 'time_zone' | 'integration_version' | 'api_version'>,
  schedules: Record<string, Schedule>,
  receivedAt: number,
): CachedSnapshotRecord {
  return {
    schema: SNAPSHOT_SCHEMA,
    hassUrl: session.hassUrl,
    userId: session.userId,
    receivedAt,
    data: {
      global: {
        mode: snapshot.global.mode,
        mode_source: snapshot.global.mode_source,
        reason_text_key: snapshot.global.reason_text_key,
      },
      rooms: snapshot.rooms.map(roomToCached),
      schedules,
      user: {
        id: snapshot.user.id,
        is_admin: snapshot.user.is_admin,
        can_control: snapshot.user.can_control,
      },
      unit: snapshot.unit,
      time_zone: snapshot.time_zone,
      integration_version: snapshot.integration_version,
      api_version: snapshot.api_version,
    },
  };
}

export function isCachedSnapshotRecord(value: unknown): value is CachedSnapshotRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v['schema'] === 'number'
    && typeof v['hassUrl'] === 'string'
    && typeof v['userId'] === 'string'
    && typeof v['receivedAt'] === 'number'
    && typeof v['data'] === 'object'
    && v['data'] !== null
  );
}

// Rules: unknown schema -> discard; other HA URL or user -> discard (isolation); older than 7 days -> expired.
export function evaluateRecord(raw: unknown, session: CacheSession, now: number): CacheEvaluation {
  if (raw === null || raw === undefined) {
    return { status: 'empty' };
  }
  if (!isCachedSnapshotRecord(raw) || raw.schema !== SNAPSHOT_SCHEMA) {
    return { status: 'discard' };
  }
  if (raw.hassUrl !== session.hassUrl || raw.userId !== session.userId) {
    return { status: 'discard' };
  }
  if (now - raw.receivedAt > SNAPSHOT_MAX_AGE_MS) {
    return { status: 'expired', receivedAt: raw.receivedAt };
  }
  return { status: 'ok', record: raw };
}
