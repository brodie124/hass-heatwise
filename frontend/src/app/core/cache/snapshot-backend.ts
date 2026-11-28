import { InjectionToken } from '@angular/core';
import { localStore, readItem, removeItem, writeItem } from '../platform/safe-storage';

// One record, in IndexedDB database `heatwise`, object store `snapshot` (05 offline cache). When IndexedDB is
// unavailable the same record goes to localStorage key `heating.snapshot`.
export const SNAPSHOT_DB = 'heatwise';
export const SNAPSHOT_STORE = 'snapshot';
export const SNAPSHOT_KEY = 'current';
export const SNAPSHOT_LOCAL_STORAGE_KEY = 'heating.snapshot';

export interface SnapshotBackend {
  read(): Promise<unknown>;
  write(record: unknown): Promise<void>;
  clear(): Promise<void>;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export class IndexedDbSnapshotBackend implements SnapshotBackend {
  private _db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this._db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(SNAPSHOT_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(SNAPSHOT_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    });
    return this._db;
  }

  public async read(): Promise<unknown> {
    const db = await this.open();
    return promisify(db.transaction(SNAPSHOT_STORE).objectStore(SNAPSHOT_STORE).get(SNAPSHOT_KEY));
  }

  public async write(record: unknown): Promise<void> {
    const db = await this.open();
    await promisify(db.transaction(SNAPSHOT_STORE, 'readwrite').objectStore(SNAPSHOT_STORE).put(record, SNAPSHOT_KEY));
  }

  public async clear(): Promise<void> {
    const db = await this.open();
    await promisify(db.transaction(SNAPSHOT_STORE, 'readwrite').objectStore(SNAPSHOT_STORE).clear());
  }
}

export class LocalStorageSnapshotBackend implements SnapshotBackend {
  public read(): Promise<unknown> {
    const raw = readItem(localStore(), SNAPSHOT_LOCAL_STORAGE_KEY);
    try {
      return Promise.resolve(raw === null ? null : (JSON.parse(raw) as unknown));
    } catch {
      return Promise.resolve(null);
    }
  }

  public write(record: unknown): Promise<void> {
    writeItem(localStore(), SNAPSHOT_LOCAL_STORAGE_KEY, JSON.stringify(record));
    return Promise.resolve();
  }

  public clear(): Promise<void> {
    removeItem(localStore(), SNAPSHOT_LOCAL_STORAGE_KEY);
    return Promise.resolve();
  }
}

export function createDefaultBackend(): SnapshotBackend {
  return typeof indexedDB === 'undefined' ? new LocalStorageSnapshotBackend() : new IndexedDbSnapshotBackend();
}

// Tests (and any future backend) provide this token.
export const SNAPSHOT_BACKEND = new InjectionToken<SnapshotBackend>('hw.snapshot-backend', {
  providedIn: 'root',
  factory: createDefaultBackend,
});
