import { Snapshot } from '../api/models/state';
import {
  CacheSession,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_SCHEMA,
  buildRecord,
  cachedToRoomState,
  evaluateRecord,
} from './snapshot-record';
import { makeRoomState } from '../testing/fixtures';

const SESSION: CacheSession = { hassUrl: 'https://ha.example', userId: 'user-1' };
const NOW = 1_800_000_000_000;

function snapshot(): Pick<
  Snapshot,
  'global' | 'rooms' | 'user' | 'unit' | 'time_zone' | 'integration_version' | 'api_version'
> {
  return {
    global: {
      mode: 'home',
      mode_source: 'manual',
      changed_at: '2026-11-22T10:00:00Z',
      house_presence: 'home',
      reason_text_key: null,
      phones: [],
    },
    rooms: [
      makeRoomState('r1', 'Living room'),
    ],
    user: { id: 'user-1', is_admin: true, can_control: true },
    unit: '°C',
    time_zone: 'Europe/London',
    integration_version: '1.0.0',
    api_version: 1,
  };
}

describe('FR-525 offline snapshot cache rules', () => {
  it('shows a fresh record of the same HA URL and user', () => {
    const record = buildRecord(SESSION, snapshot(), {}, NOW - 1000);
    expect(evaluateRecord(record, SESSION, NOW)).toEqual({ status: 'ok', record });
  });

  it('shows values up to 7 days old and treats older ones as expired', () => {
    const edge = buildRecord(SESSION, snapshot(), {}, NOW - SNAPSHOT_MAX_AGE_MS);
    expect(evaluateRecord(edge, SESSION, NOW).status).toBe('ok');

    const old = buildRecord(SESSION, snapshot(), {}, NOW - SNAPSHOT_MAX_AGE_MS - 1);
    expect(evaluateRecord(old, SESSION, NOW)).toEqual({ status: 'expired', receivedAt: old.receivedAt });
  });

  it('isolates by HA URL: another origin is discarded, never shown', () => {
    const record = buildRecord(SESSION, snapshot(), {}, NOW);
    expect(evaluateRecord(record, { ...SESSION, hassUrl: 'https://other.example' }, NOW).status).toBe('discard');
  });

  it('isolates by HA user: another user is discarded, never shown', () => {
    const record = buildRecord(SESSION, snapshot(), {}, NOW);
    expect(evaluateRecord(record, { ...SESSION, userId: 'user-2' }, NOW).status).toBe('discard');
  });

  it('discards a record with an unknown schema number', () => {
    const record = { ...buildRecord(SESSION, snapshot(), {}, NOW), schema: SNAPSHOT_SCHEMA + 1 };
    expect(evaluateRecord(record, SESSION, NOW).status).toBe('discard');
  });

  it('discards garbage and reports an empty cache for nothing stored', () => {
    expect(evaluateRecord('garbage', SESSION, NOW).status).toBe('discard');
    expect(evaluateRecord(null, SESSION, NOW).status).toBe('empty');
  });

  it('stores display data only: no tokens, no entity ids, no export or picker data', () => {
    const record = buildRecord(SESSION, snapshot(), {}, NOW);
    const serialised = JSON.stringify(record);

    expect(serialised).not.toMatch(/token/i);
    expect(serialised).not.toContain('climate.living_room');
    expect(record.data.rooms[0]?.zones).toEqual([
      { name: 'Living room TRV', available: true },
    ]);
    expect(Object.keys(record.data).sort()).toEqual([
      'api_version',
      'global',
      'integration_version',
      'rooms',
      'schedules',
      'time_zone',
      'unit',
      'user',
    ]);
  });

  it('turns a cached room back into a read-only RoomState', () => {
    const record = buildRecord(SESSION, snapshot(), {}, NOW);
    const room = cachedToRoomState(record.data.rooms[0]);

    expect(room.name).toBe('Living room');
    expect(room.zones[0]?.available).toBe(true);
    expect(room.entities.climate).toBe('');
  });
});
