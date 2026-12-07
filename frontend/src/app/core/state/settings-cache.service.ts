import { Injectable, computed, signal } from '@angular/core';
import { Room, Settings } from '../api/models/config';

// The last results of the settings-area reads (settings, rooms list, room by id), so a settings page opened a second
// time renders them at once and revalidates quietly instead of flashing a skeleton. Settings-scoped: the navigation
// service clears it as soon as the user leaves the settings section. Not persisted, and never the source of truth:
// pages always revalidate against the server.
@Injectable({ providedIn: 'root' })
export class SettingsCacheService {
  private readonly _settings = signal<Settings | null>(null);
  private readonly _rooms = signal<readonly Room[] | null>(null);
  private readonly _roomsWithArchived = signal<readonly Room[] | null>(null);
  private readonly _roomsById = signal<ReadonlyMap<string, Room>>(new Map());

  public readonly settings = this._settings.asReadonly();
  // The active rooms (`rooms/list` without archived).
  public readonly rooms = this._rooms.asReadonly();
  // Active and archived rooms (`rooms/list` with `include_archived`).
  public readonly roomsWithArchived = this._roomsWithArchived.asReadonly();
  public readonly hasAnything = computed(
    () => this._settings() !== null || this._rooms() !== null || this._roomsById().size > 0,
  );

  public room(roomId: string): Room | null {
    return this._roomsById().get(roomId) ?? null;
  }

  public setSettings(settings: Settings): void {
    this._settings.set(settings);
  }

  public setRooms(rooms: readonly Room[], includeArchived: boolean): void {
    if (includeArchived)
      this._roomsWithArchived.set(rooms);
    else
      this._rooms.set(rooms);

    this._roomsById.update(map => {
      const next = new Map(map);
      for (const room of rooms)
        next.set(room.id, room);

      return next;
    });
  }

  // A room was changed (updated, restored): replace it everywhere it is held. The lists are only patched, never
  // extended, so a list the room does not belong to stays as it was.
  public setRoom(room: Room): void {
    this._roomsById.update(map => new Map(map).set(room.id, room));
    const patch = (rooms: readonly Room[] | null): readonly Room[] | null =>
      rooms === null ? null : rooms.map(existing => (existing.id === room.id ? room : existing));
    this._rooms.update(patch);
    this._roomsWithArchived.update(patch);
  }

  // The set of rooms changed (created, archived, restored, purged, reordered): the lists are stale and are dropped,
  // so the next read shows a loading state only if nothing else is held. Cached single rooms stay until revalidated.
  public invalidateRooms(): void {
    this._rooms.set(null);
    this._roomsWithArchived.set(null);
  }

  public invalidateRoom(roomId: string): void {
    this._roomsById.update(map => {
      const next = new Map(map);
      next.delete(roomId);
      return next;
    });
  }

  public clear(): void {
    this._settings.set(null);
    this._rooms.set(null);
    this._roomsWithArchived.set(null);
    this._roomsById.set(new Map());
  }
}
