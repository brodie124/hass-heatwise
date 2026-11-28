import { TestBed } from '@angular/core/testing';
import { makeGlobalState, makeRoomState, makeSnapshot } from '../testing/fixtures';
import { HeatwiseStore } from './heatwise-store';
import { parseSubscriptionEvent } from './subscription-events';
import { buildRecord } from '../cache/snapshot-record';

describe('NFR-514 / FR-514 state store', () => {
  let store: HeatwiseStore;

  beforeEach(() => {
    store = TestBed.inject(HeatwiseStore);
  });

  it('loads the snapshot into signals: rooms in order, role flags, units, time zone', () => {
    store.applySnapshot(
      makeSnapshot({
        user: { id: 'u', is_admin: false, can_control: true },
        unit: '°F',
        time_zone: 'Europe/Berlin',
        rooms: [
          makeRoomState('b', 'Bedroom', { sort_order: 2 }),
          makeRoomState('a', 'Living room', { sort_order: 1 }),
        ],
      }),
    );

    expect(store.source()).toBe('live');
    expect(store.orderedRooms().map(room => room.name)).toEqual([
      'Living room',
      'Bedroom',
    ]);
    expect(store.isAdmin()).toBe(false);
    expect(store.canControl()).toBe(true);
    expect(store.unit()).toBe('°F');
    expect(store.timeZone()).toBe('Europe/Berlin');
  });

  it('applies room_state events to the matching room only', () => {
    store.applySnapshot(makeSnapshot({ rooms: [
      makeRoomState('a', 'A'),
      makeRoomState('b', 'B'),
    ] }));

    store.applyEvent({ type: 'room_state', data: makeRoomState('b', 'B', { effective_target: 18 }) });

    expect(store.roomById('b')?.effective_target).toBe(18);
    expect(store.roomById('a')?.effective_target).toBe(21);
  });

  it('applies global_state, suggestions and notice events', () => {
    store.applySnapshot(makeSnapshot());

    store.applyEvent({ type: 'global_state', data: makeGlobalState({ mode: 'off' }) });
    store.applyEvent({ type: 'suggestions', data: { pending_count: 3 } });
    store.applyEvent({
      type: 'notice',
      data: { code: 'write_failed', room_id: 'r1', at: '2026-11-22T10:00:00Z', data: {} },
    });

    expect(store.global()?.mode).toBe('off');
    expect(store.pendingSuggestions()).toBe(3);
    expect(store.lastNotice()?.code).toBe('write_failed');
  });

  it('STATE-BUG-1: counts every suggestions event, also one with an unchanged pending_count', () => {
    store.applySnapshot(makeSnapshot());
    expect(store.suggestionsChange()).toBe(0);

    store.applyEvent({ type: 'suggestions', data: { pending_count: 1 } });
    store.applyEvent({ type: 'suggestions', data: { pending_count: 1 } });

    expect(store.pendingSuggestions()).toBe(1);
    expect(store.suggestionsChange()).toBe(2);
  });

  it('signals each config event once so screens can refetch what changed', () => {
    store.applySnapshot(makeSnapshot());

    store.applyEvent({ type: 'config', data: { what: 'schedules', ids: [
      'r1',
    ], config_revision: 5 } });
    const first = store.configChange();
    store.applyEvent({ type: 'config', data: { what: 'schedules', ids: [
      'r1',
    ], config_revision: 6 } });

    expect(first?.what).toBe('schedules');
    expect(store.configChange()?.seq).toBe((first?.seq ?? 0) + 1);
    expect(store.configRevision()).toBe(6);
  });

  it('tracks rooms with an override for the "Resume all" row', () => {
    const override = {
      source: 'app' as const,
      sub_source: null,
      label_key: 'manual' as const,
      target: 23,
      end_type: 'until_next_block' as const,
      ends_at: null,
    };
    store.applySnapshot(makeSnapshot({ rooms: [
      makeRoomState('a', 'A', { override }),
      makeRoomState('b', 'B'),
    ] }));
    expect(store.hasOverride()).toBe(true);
    expect(store.roomsWithOverride().length).toBe(1);
  });

  it('does not let cached data overwrite live data (FR-525)', () => {
    const live = makeSnapshot({ rooms: [
      makeRoomState('a', 'Live'),
    ] });
    store.applySnapshot(live);
    const record = buildRecord(
      { hassUrl: 'h', userId: 'u' },
      makeSnapshot({ rooms: [
        makeRoomState('a', 'Cached'),
      ] }),
      {},
      1,
    );

    store.applyCached(record.data, record.receivedAt);

    expect(store.roomById('a')?.name).toBe('Live');
  });

  it('shows cached data as source "cache" until the first live snapshot', () => {
    const record = buildRecord({ hassUrl: 'h', userId: 'u' }, makeSnapshot(), {}, 12345);
    store.applyCached(record.data, record.receivedAt);
    expect(store.source()).toBe('cache');
    expect(store.receivedAt()).toBe(12345);

    store.applySnapshot(makeSnapshot());
    expect(store.source()).toBe('live');
  });

  it('builds the cache payload only from live data', () => {
    expect(store.cachePayload()).toBeNull();
    store.applySnapshot(makeSnapshot());
    expect(store.cachePayload()?.rooms.length).toBe(1);
  });

  it('wipes everything on reset (sign-out)', () => {
    store.applySnapshot(makeSnapshot());
    store.reset();
    expect(store.source()).toBe('none');
    expect(store.rooms()).toEqual([]);
    expect(store.userKnown()).toBe(false);
  });
});

describe('04 § Subscription events envelope', () => {
  it('parses { type, data } and { event, data } and the flat form', () => {
    const room = makeRoomState('a', 'A');
    expect(parseSubscriptionEvent({ type: 'room_state', data: room })).toEqual({ type: 'room_state', data: room });
    expect(parseSubscriptionEvent({ event: 'suggestions', data: { pending_count: 2 } })).toEqual({
      type: 'suggestions',
      data: { pending_count: 2 },
    });
    expect(parseSubscriptionEvent({ type: 'suggestions', pending_count: 2 })).toEqual({
      type: 'suggestions',
      data: { pending_count: 2 },
    });
  });

  it('ignores unknown or malformed events', () => {
    expect(parseSubscriptionEvent({ type: 'future_event', data: {} })).toBeNull();
    expect(parseSubscriptionEvent('nope')).toBeNull();
    expect(parseSubscriptionEvent(null)).toBeNull();
  });
});
