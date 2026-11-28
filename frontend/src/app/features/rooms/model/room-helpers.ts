import { Room, RoomZone } from '../../../core/api/models/config';

// 04 § `rooms` map: 1-8 zones for an enabled room, name 1-50 characters after trimming.
export const MIN_ZONES = 1;
export const MAX_ZONES = 8;
export const MAX_NAME_LENGTH = 50;

export type ZoneProfile = RoomZone['profile'];

export function activeRooms(rooms: readonly Room[]): Room[] {
  return rooms.filter(room => room.deleted_at === null).sort((a, b) => a.sort_order - b.sort_order);
}

// Newest deletion first.
export function archivedRooms(rooms: readonly Room[]): Room[] {
  return rooms.filter(room => room.deleted_at !== null).sort((a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? ''));
}

// The date a soft-deleted room is purged: deletion plus `general.archive_retention_days` (04 § Operations).
export function archiveExpiry(deletedAt: string, retentionDays: number): Date {
  const expiry = new Date(deletedAt);
  expiry.setUTCDate(expiry.getUTCDate() + retentionDays);
  return expiry;
}

// 04 `rooms` map: room names are unique among active rooms, case-insensitive, after trimming.
export function nameInUse(name: string, rooms: readonly Room[], exceptRoomId: string | null = null): boolean {
  const wanted = name.trim().toLowerCase();
  return rooms.some(
    room => room.deleted_at === null && room.id !== exceptRoomId && room.name.trim().toLowerCase() === wanted,
  );
}

// Moves one id and returns the new order (the list is the full active order, 04 `rooms/reorder`).
export function moveId(ids: readonly string[], from: number, to: number): string[] {
  const next = [
    ...ids,
  ];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) {
    return next;
  }
  const [
    moved,
  ] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function formatDate(iso: string | Date, timeZone: string | null): string {
  const date = typeof iso === 'string' ? new Date(iso) : iso;
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', ...(timeZone === null ? {} : { timeZone }) }).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
  }
}

// An id seen in a candidate list or on a room: enough to show a row.
export interface ZoneChoice {
  entityId: string;
  name: string;
  deviceName: string | null;
  areaId: string | null;
  areaName: string | null;
  suggestedProfile: ZoneProfile;
  // Room the entity already belongs to, when it is not the room being edited.
  assignedRoomId: string | null;
}

export interface ZoneGroup {
  areaName: string | null;
  zones: ZoneChoice[];
}

// Groups by HA area (named areas alphabetically, no area last).
export function groupByArea(zones: readonly ZoneChoice[]): ZoneGroup[] {
  const groups = new Map<string, ZoneGroup>();
  for (const zone of zones) {
    const key = zone.areaId ?? '';
    const group = groups.get(key) ?? { areaName: zone.areaName, zones: [] };
    group.zones.push(zone);
    groups.set(key, group);
  }
  return [
    ...groups.values(),
  ].sort((a, b) => {
    if (a.areaName === null || b.areaName === null) {
      return a.areaName === b.areaName ? 0 : a.areaName === null ? 1 : -1;
    }
    return a.areaName.localeCompare(b.areaName);
  });
}
