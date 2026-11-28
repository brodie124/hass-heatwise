import { Injectable, inject } from '@angular/core';
import { Schedule } from '../api/models/config';
import { Snapshot } from '../api/models/state';
import { localStore, readItem, removeItem, writeItem } from '../platform/safe-storage';
import { SNAPSHOT_BACKEND } from './snapshot-backend';
import {
  CacheEvaluation,
  CacheSession,
  SNAPSHOT_WRITE_INTERVAL_MS,
  buildRecord,
  evaluateRecord,
} from './snapshot-record';

// The HA user of the last live snapshot. Not a secret; it lets Booting show the cached snapshot (isolated by
// hassUrl + user) before any socket exists. The first live snapshot re-checks the user and wipes on a mismatch.
export const LAST_USER_KEY = 'heatwise.lastUserId';

type SnapshotPayload = Pick<
  Snapshot,
  'global' | 'rooms' | 'user' | 'unit' | 'time_zone' | 'integration_version' | 'api_version'
>;

// 05 § Offline cache of last-known state (FR-525).
@Injectable({ providedIn: 'root' })
export class SnapshotCacheService {
  private readonly _backend = inject(SNAPSHOT_BACKEND);

  private _lastWriteAt = 0;
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _pending: (() => Promise<void>) | null = null;
  private _schedules: Record<string, Schedule> = {};

  public lastUserId(): string | null {
    return readItem(localStore(), LAST_USER_KEY);
  }

  public async loadAsync(session: CacheSession): Promise<CacheEvaluation> {
    let raw: unknown;
    try {
      raw = await this._backend.read();
    } catch {
      return { status: 'empty' };
    }
    const evaluation = evaluateRecord(raw, session, Date.now());
    if (evaluation.status === 'discard') {
      await this.clearAsync();
    } else if (evaluation.status === 'ok') {
      this._schedules = { ...evaluation.record.data.schedules };
    }
    return evaluation;
  }

  // Schedules fetched with heatwise/schedules/get are kept for read-only viewing while offline.
  public rememberSchedule(schedule: Schedule): void {
    this._schedules[schedule.room_id] = schedule;
  }

  public cachedSchedule(roomId: string): Schedule | null {
    return this._schedules[roomId] ?? null;
  }

  // Called on every Connected snapshot or delta; writes at most once every 10 s (trailing).
  public save(session: CacheSession, snapshot: SnapshotPayload, receivedAt: number = Date.now()): void {
    writeItem(localStore(), LAST_USER_KEY, session.userId);
    this._pending = () => {
      const record = buildRecord(session, snapshot, this._schedules, receivedAt);
      this._lastWriteAt = Date.now();
      return this._backend.write(record).catch(() => undefined);
    };
    const wait = SNAPSHOT_WRITE_INTERVAL_MS - (Date.now() - this._lastWriteAt);
    if (wait <= 0) {
      void this.flushAsync();
      return;
    }
    this._timer ??= setTimeout(() => void this.flushAsync(), wait);
  }

  // Also called when the page is hidden.
  public async flushAsync(): Promise<void> {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    const pending = this._pending;
    this._pending = null;
    await pending?.();
  }

  // Sign-out, user change, schema change: the cache never outlives the session.
  public async clearAsync(): Promise<void> {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._pending = null;
    this._schedules = {};
    removeItem(localStore(), LAST_USER_KEY);
    try {
      await this._backend.clear();
    } catch {
      // Nothing more can be done; a record for another user is discarded on the next load anyway.
    }
  }
}
