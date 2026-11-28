import { makeClimate, makeRoom } from '../testing/room-fixtures';
import {
  ZoneChoice,
  activeRooms,
  archiveExpiry,
  archivedRooms,
  groupByArea,
  moveId,
  nameInUse,
  sameOrder,
} from './room-helpers';

const choice = (entityId: string, areaId: string | null, areaName: string | null): ZoneChoice => {
  const climate = makeClimate(entityId, entityId, { area_id: areaId, area_name: areaName });
  return {
    entityId,
    name: climate.name,
    deviceName: null,
    areaId,
    areaName,
    suggestedProfile: 'generic',
    assignedRoomId: null,
  };
};

describe('FR-103 / FR-522 room helpers', () => {
  it('splits active and archived rooms and orders them', () => {
    const rooms = [
      makeRoom('b', 'B', { sort_order: 2 }),
      makeRoom('a', 'A', { sort_order: 1 }),
      makeRoom('x', 'X', { deleted_at: '2026-11-01T00:00:00Z' }),
      makeRoom('y', 'Y', { deleted_at: '2026-11-05T00:00:00Z' }),
    ];
    expect(activeRooms(rooms).map(room => room.id)).toEqual([
      'a',
      'b',
    ]);
    expect(archivedRooms(rooms).map(room => room.id)).toEqual([
      'y',
      'x',
    ]);
  });

  it('computes the archive expiry as deletion plus the retention days (04 § Operations)', () => {
    expect(archiveExpiry('2026-11-10T08:00:00Z', 30).toISOString()).toBe('2026-12-10T08:00:00.000Z');
  });

  it('treats room names as unique among active rooms, case-insensitively and trimmed (FR-103)', () => {
    const rooms = [
      makeRoom('a', 'Bedroom'),
      makeRoom('x', 'Attic', { deleted_at: '2026-11-01T00:00:00Z' }),
    ];
    expect(nameInUse('  bedroom ', rooms)).toBe(true);
    expect(nameInUse('bedroom', rooms, 'a')).toBe(false);
    expect(nameInUse('attic', rooms)).toBe(false);
  });

  it('moves an id and leaves the order alone for a no-op or out-of-range move', () => {
    expect(moveId([
      'a',
      'b',
      'c',
    ], 0, 2)).toEqual([
      'b',
      'c',
      'a',
    ]);
    expect(moveId([
      'a',
      'b',
      'c',
    ], 1, 1)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(moveId([
      'a',
      'b',
    ], 0, 5)).toEqual([
      'a',
      'b',
    ]);
    expect(sameOrder([
      'a',
      'b',
    ], [
      'a',
      'b',
    ])).toBe(true);
    expect(sameOrder([
      'a',
      'b',
    ], [
      'b',
      'a',
    ])).toBe(false);
  });

  it('groups thermostats by area with the no-area group last', () => {
    const groups = groupByArea([
      choice('c', null, null),
      choice('b', 'z', 'Zeta'),
      choice('a', 'a', 'Alpha'),
      choice('d', 'a', 'Alpha'),
    ]);
    expect(groups.map(group => [
      group.areaName,
      group.zones.length,
    ])).toEqual([
      [
        'Alpha',
        2,
      ],
      [
        'Zeta',
        1,
      ],
      [
        null,
        1,
      ],
    ]);
  });
});
