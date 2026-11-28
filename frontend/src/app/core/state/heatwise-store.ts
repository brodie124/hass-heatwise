import { Injectable, computed, signal } from '@angular/core';
import { TemperatureUnit } from '../api/models/common';
import {
  ConfigChange,
  GlobalState,
  NoticeEvent,
  RoomState,
  Snapshot,
  SnapshotNotice,
  SubscriptionEvent,
  UserFlags,
} from '../api/models/state';
import { CachedDisplayData, cachedToRoomState } from '../cache/snapshot-record';

export type StoreSource = 'none' | 'cache' | 'live';

// Last `config` event: screens that show configuration refetch what the event names (04 § Subscription events).
export interface ConfigChangeSignal extends ConfigChange {
  seq: number;
}

// Snapshot + deltas as signals (05 § Data flow). The server is the source of truth (IR-01): nothing here
// computes targets, ends or reasons. Events arrive through ConnectionService, cached data through SnapshotCache.
@Injectable({ providedIn: 'root' })
export class HeatwiseStore {
  private readonly _rooms = signal<readonly RoomState[]>([]);
  private readonly _global = signal<GlobalState | null>(null);
  private readonly _user = signal<UserFlags | null>(null);
  private readonly _unit = signal<TemperatureUnit>('°C');
  private readonly _timeZone = signal<string | null>(null);
  private readonly _integrationVersion = signal<string | null>(null);
  private readonly _apiVersion = signal<number | null>(null);
  private readonly _configRevision = signal<number | null>(null);
  private readonly _pendingSuggestions = signal(0);
  private readonly _dataReset = signal<Snapshot['data_reset']>(null);
  private readonly _notices = signal<readonly SnapshotNotice[]>([]);
  private readonly _lastNotice = signal<NoticeEvent | null>(null);
  private readonly _configChange = signal<ConfigChangeSignal | null>(null);
  private readonly _source = signal<StoreSource>('none');
  private readonly _receivedAt = signal<number | null>(null);
  private readonly _noRecentData = signal(false);
  private _configSeq = 0;
  private readonly _suggestionsChange = signal(0);

  public readonly noRecentData = this._noRecentData.asReadonly();

  public readonly rooms = this._rooms.asReadonly();
  public readonly global = this._global.asReadonly();
  public readonly user = this._user.asReadonly();
  public readonly unit = this._unit.asReadonly();
  public readonly timeZone = this._timeZone.asReadonly();
  public readonly integrationVersion = this._integrationVersion.asReadonly();
  public readonly apiVersion = this._apiVersion.asReadonly();
  public readonly configRevision = this._configRevision.asReadonly();
  public readonly pendingSuggestions = this._pendingSuggestions.asReadonly();
  public readonly dataReset = this._dataReset.asReadonly();
  public readonly notices = this._notices.asReadonly();
  public readonly lastNotice = this._lastNotice.asReadonly();
  public readonly configChange = this._configChange.asReadonly();
  // Counts every `suggestions` event (04 § events), also one whose `pending_count` did not change: a prompt can change in
  // place (for example "New thermostat" becomes "add to a room?" once the device is in an area), so a screen that shows
  // the prompts reloads on this, not on the count.
  public readonly suggestionsChange = this._suggestionsChange.asReadonly();
  public readonly source = this._source.asReadonly();
  // When the shown data was received from the server (ST-03 "Last updated").
  public readonly receivedAt = this._receivedAt.asReadonly();

  // Rooms in the admin-defined order (S-01).
  public readonly orderedRooms = computed(() => [
    ...this._rooms(),
  ].sort((a, b) => a.sort_order - b.sort_order));
  public readonly hasData = computed(() => this._source() !== 'none');
  public readonly userKnown = computed(() => this._user() !== null);
  public readonly isAdmin = computed(() => this._user()?.is_admin === true);
  // HA read-only users see every control disabled with "View only" (FR-529).
  public readonly canControl = computed(() => this._user()?.can_control === true);
  public readonly roomsWithOverride = computed(() => this._rooms().filter(room => room.override !== null));
  public readonly hasOverride = computed(() => this.roomsWithOverride().length > 0);

  public roomById(roomId: string): RoomState | undefined {
    return this._rooms().find(room => room.room_id === roomId);
  }

  public applySnapshot(snapshot: Snapshot, receivedAt: number = Date.now()): void {
    this._rooms.set(snapshot.rooms);
    this._global.set(snapshot.global);
    this._user.set(snapshot.user);
    this._unit.set(snapshot.unit);
    this._timeZone.set(snapshot.time_zone);
    this._integrationVersion.set(snapshot.integration_version);
    this._apiVersion.set(snapshot.api_version);
    this._configRevision.set(snapshot.config_revision);
    this._pendingSuggestions.set(snapshot.pending_suggestions);
    this._dataReset.set(snapshot.data_reset);
    this._notices.set(snapshot.notices);
    this._source.set('live');
    this._receivedAt.set(receivedAt);
  }

  // Last-known data from the offline cache (Booting/Loading dimmed, Unreachable read-only).
  public applyCached(data: CachedDisplayData, receivedAt: number): void {
    if (this._source() === 'live') {
      return;
    }
    this._rooms.set(data.rooms.map(cachedToRoomState));
    this._global.set({
      mode: data.global.mode,
      mode_source: data.global.mode_source,
      changed_at: new Date(receivedAt).toISOString(),
      house_presence: 'unknown',
      reason_text_key: data.global.reason_text_key,
      phones: [],
    });
    this._user.set(data.user);
    this._unit.set(data.unit);
    this._timeZone.set(data.time_zone);
    this._integrationVersion.set(data.integration_version);
    this._apiVersion.set(data.api_version);
    this._source.set('cache');
    this._receivedAt.set(receivedAt);
  }

  public applyEvent(event: SubscriptionEvent, receivedAt: number = Date.now()): void {
    switch (event.type) {
      case 'snapshot':
        this.applySnapshot(event.data, receivedAt);
        break;
      case 'room_state':
        this.applyRoomState(event.data, receivedAt);
        break;
      case 'global_state':
        this._global.set(event.data);
        this._receivedAt.set(receivedAt);
        break;
      case 'config':
        this._configRevision.set(event.data.config_revision);
        this._configSeq += 1;
        this._configChange.set({ ...event.data, seq: this._configSeq });
        break;
      case 'suggestions':
        this._pendingSuggestions.set(event.data.pending_count);
        this._suggestionsChange.update(seq => seq + 1);
        break;
      case 'notice':
        this._lastNotice.set(event.data);
        break;
      case 'device':
        // P2: paired-device events are not handled in MVP.
        break;
    }
  }

  // Replaces one room with a newer server state, also used for the `room_state` of a control command's result.
  public applyRoomState(state: RoomState, receivedAt: number = Date.now()): void {
    const rooms = this._rooms();
    const exists = rooms.some(room => room.room_id === state.room_id);
    this._rooms.set(exists ? rooms.map(room => (room.room_id === state.room_id ? state : room)) : [
      ...rooms,
      state,
    ]);
    this._receivedAt.set(receivedAt);
  }

  // The display data the offline cache stores (05 offline cache); null until a live snapshot arrived.
  public cachePayload(): Pick<
    Snapshot,
    'global' | 'rooms' | 'user' | 'unit' | 'time_zone' | 'integration_version' | 'api_version'
  > | null {
    const global = this._global();
    const user = this._user();
    const timeZone = this._timeZone();
    if (this._source() !== 'live' || global === null || user === null || timeZone === null) {
      return null;
    }
    return {
      global,
      rooms: [
        ...this._rooms(),
      ],
      user,
      unit: this._unit(),
      time_zone: timeZone,
      integration_version: this._integrationVersion() ?? '',
      api_version: this._apiVersion() ?? 0,
    };
  }

  // 05: a cached snapshot older than 7 days is not shown; the UI says "No recent data".
  public markNoRecentData(noRecentData: boolean): void {
    this._noRecentData.set(noRecentData);
  }

  public applyGlobalState(state: GlobalState): void {
    this._global.set(state);
  }

  // Sign-out or user change: nothing of the previous session stays in memory.
  public reset(): void {
    this._rooms.set([]);
    this._global.set(null);
    this._user.set(null);
    this._timeZone.set(null);
    this._integrationVersion.set(null);
    this._apiVersion.set(null);
    this._configRevision.set(null);
    this._pendingSuggestions.set(0);
    this._dataReset.set(null);
    this._notices.set([]);
    this._lastNotice.set(null);
    this._configChange.set(null);
    this._suggestionsChange.set(0);
    this._source.set('none');
    this._receivedAt.set(null);
  }
}
