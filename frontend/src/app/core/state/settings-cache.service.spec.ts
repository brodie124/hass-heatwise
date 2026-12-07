import { TestBed } from '@angular/core/testing';
import { makeRoom, makeSettings } from '../../features/settings/testing/spec-helpers';
import { SettingsCacheService } from './settings-cache.service';

describe('settings cache (settings-scoped read cache)', () => {
  let cache: SettingsCacheService;

  beforeEach(() => {
    cache = TestBed.inject(SettingsCacheService);
  });

  it('holds settings and rooms, and a room is found by id after a list is stored', () => {
    cache.setSettings(makeSettings());
    cache.setRooms([
      makeRoom({ id: 'a' }),
      makeRoom({ id: 'b' }),
    ], false);

    expect(cache.settings()).not.toBeNull();
    expect(cache.rooms()?.map(room => room.id)).toEqual([
      'a',
      'b',
    ]);
    expect(cache.roomsWithArchived()).toBeNull();
    expect(cache.room('b')?.id).toBe('b');
    expect(cache.room('zz')).toBeNull();
  });

  it('a written room replaces the cached copy in the by-id map and in the lists', () => {
    cache.setRooms([
      makeRoom({ id: 'a', name: 'Old' }),
    ], true);
    cache.setRoom(makeRoom({ id: 'a', name: 'New' }));

    expect(cache.room('a')?.name).toBe('New');
    expect(cache.roomsWithArchived()?.[0].name).toBe('New');
  });

  it('invalidating rooms drops the lists; invalidating one room drops only that room', () => {
    cache.setRooms([
      makeRoom({ id: 'a' }),
      makeRoom({ id: 'b' }),
    ], false);
    cache.invalidateRoom('a');
    expect(cache.room('a')).toBeNull();
    expect(cache.room('b')).not.toBeNull();

    cache.invalidateRooms();
    expect(cache.rooms()).toBeNull();
  });

  it('clear() empties everything', () => {
    cache.setSettings(makeSettings());
    cache.setRooms([
      makeRoom(),
    ], false);
    cache.clear();

    expect(cache.hasAnything()).toBe(false);
    expect(cache.settings()).toBeNull();
    expect(cache.room('r1')).toBeNull();
  });
});
