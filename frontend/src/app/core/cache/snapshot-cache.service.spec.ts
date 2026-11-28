import { TestBed } from '@angular/core/testing';
import { SNAPSHOT_BACKEND, SnapshotBackend } from './snapshot-backend';
import { LAST_USER_KEY, SnapshotCacheService } from './snapshot-cache.service';
import { SNAPSHOT_WRITE_INTERVAL_MS, buildRecord } from './snapshot-record';
import { makeSnapshot } from '../testing/fixtures';

class MemoryBackend implements SnapshotBackend {
  public record: unknown = null;
  public writes = 0;

  public read(): Promise<unknown> {
    return Promise.resolve(this.record);
  }

  public write(record: unknown): Promise<void> {
    this.record = record;
    this.writes += 1;
    return Promise.resolve();
  }

  public clear(): Promise<void> {
    this.record = null;
    return Promise.resolve();
  }
}

const SESSION = { hassUrl: 'https://ha.example', userId: 'user-1' };

describe('FR-525 snapshot cache service', () => {
  let backend: MemoryBackend;
  let cache: SnapshotCacheService;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    backend = new MemoryBackend();
    TestBed.configureTestingModule({ providers: [
      { provide: SNAPSHOT_BACKEND, useValue: backend },
    ] });
    cache = TestBed.inject(SnapshotCacheService);
  });

  afterEach(() => vi.useRealTimers());

  it('writes at most once every 10 s and keeps the latest data (trailing write)', async () => {
    const first = makeSnapshot();
    cache.save(SESSION, first);
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.writes).toBe(1);

    cache.save(SESSION, makeSnapshot({ unit: '°F' }));
    cache.save(SESSION, makeSnapshot({ unit: '°F', time_zone: 'Europe/Paris' }));
    await vi.advanceTimersByTimeAsync(SNAPSHOT_WRITE_INTERVAL_MS - 1);
    expect(backend.writes).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(backend.writes).toBe(2);
    expect((backend.record as { data: { time_zone: string } }).data.time_zone).toBe('Europe/Paris');
  });

  it('writes pending data at once when the page is hidden (flush)', async () => {
    cache.save(SESSION, makeSnapshot());
    await vi.advanceTimersByTimeAsync(0);
    cache.save(SESSION, makeSnapshot({ unit: '°F' }));
    expect(backend.writes).toBe(1);

    await cache.flushAsync();

    expect(backend.writes).toBe(2);
  });

  it('loads a record of the same session and rejects (and deletes) one of another user', async () => {
    backend.record = buildRecord(SESSION, makeSnapshot(), {}, Date.now());
    expect((await cache.loadAsync(SESSION)).status).toBe('ok');

    const other = await cache.loadAsync({ ...SESSION, userId: 'user-2' });
    expect(other.status).toBe('discard');
    expect(backend.record).toBeNull();
  });

  it('wipes the record, the remembered user and cached schedules on sign-out', async () => {
    cache.save(SESSION, makeSnapshot());
    await vi.advanceTimersByTimeAsync(0);
    expect(localStorage.getItem(LAST_USER_KEY)).toBe('user-1');

    await cache.clearAsync();

    expect(backend.record).toBeNull();
    expect(localStorage.getItem(LAST_USER_KEY)).toBeNull();
    expect(cache.cachedSchedule('r1')).toBeNull();
  });

  it('does not write a record that was cleared before its trailing write fired', async () => {
    cache.save(SESSION, makeSnapshot());
    await vi.advanceTimersByTimeAsync(0);
    cache.save(SESSION, makeSnapshot({ unit: '°F' }));

    await cache.clearAsync();
    await vi.advanceTimersByTimeAsync(SNAPSHOT_WRITE_INTERVAL_MS * 2);

    expect(backend.record).toBeNull();
  });
});
