import { EN_STRINGS } from '../../core/strings/en/en';
import { makeRoomState } from '../../core/testing/fixtures';
import { formatDuration, formatTarget, spokenTarget } from './room-format';
import { allZonesUnavailable, isReadingStale, pendingToneForTarget, roomGlyph, roomStatus, roomTone } from './room-status';

const NOW = Date.parse('2026-11-22T10:00:00Z');
const CONTEXT = { unit: '°C' as const, timeZone: 'UTC', now: NOW };
const IN_90_MIN = '2026-11-22T11:30:00Z';

describe('FR-516 / IR-15 / IR-17 display formatting', () => {
  it('shows °C targets at the 0.5 step and Off, and °F rounded for display', () => {
    expect(formatTarget(23, '°C', EN_STRINGS)).toBe('23°');
    expect(formatTarget(22.5, '°C', EN_STRINGS)).toBe('22.5°');
    expect(formatTarget(23, '°C', EN_STRINGS, 'fixed')).toBe('23.0°');
    expect(formatTarget('off', '°C', EN_STRINGS)).toBe('Off');
    expect(formatTarget(null, '°C', EN_STRINGS)).toBe('—');
    expect(formatTarget(71.6, '°F', EN_STRINGS)).toBe('72°');
  });

  it('speaks a target as "23 degrees"', () => {
    expect(spokenTarget(23, '°C', EN_STRINGS)).toBe('23 degrees');
    expect(spokenTarget('off', '°C', EN_STRINGS)).toBe('Off');
  });

  it('uses short duration forms', () => {
    expect(formatDuration(45, EN_STRINGS)).toBe('45 min');
    expect(formatDuration(60, EN_STRINGS)).toBe('1 h');
    expect(formatDuration(90, EN_STRINGS)).toBe('1 h 30 min');
  });
});

describe('FR-516 / FR-514 status line from server state (05 § Per-room states)', () => {
  it('following the schedule names the target, the next change and the target after it', () => {
    const room = makeRoomState('r1', 'Living room', {
      effective_target: 21,
      next_change: { at: '2026-11-22T22:00:00Z', target: 18 },
    });
    const status = roomStatus(room, EN_STRINGS, CONTEXT);
    expect(status.headline).toBe('Following schedule');
    expect(status.detail).toContain('21° until');
    expect(status.detail).toContain('then 18°');
  });

  it('an Off block says when it ends', () => {
    const room = makeRoomState('r1', 'Living room', {
      effective_target: 'off',
      next_change: { at: '2026-11-22T12:30:00Z', target: 20 },
    });
    expect(roomStatus(room, EN_STRINGS, CONTEXT).headline).toContain('Off until');
  });

  it('global Off and frost protection use the server reason', () => {
    expect(roomStatus(makeRoomState('r1', 'A', { reason: 'global_off' }), EN_STRINGS, CONTEXT).headline).toBe(
      'Heating is off for the whole home',
    );
    expect(
      roomStatus(makeRoomState('r1', 'A', { reason: 'frost_floor', effective_target: 10 }), EN_STRINGS, CONTEXT)
        .headline,
    ).toBe('Raised to frost protection (10°)');
  });

  it.each([
    [
      'manual',
      'Manual',
    ],
    [
      'manual_in_ha',
      'Manual – set in Home Assistant',
    ],
    [
      'manual_on_device',
      'Manual – set on device',
    ],
    [
      'manual_found_on_device',
      'Manual – found on device',
    ],
  ] as const)('labels a %s override and its end condition', (labelKey, headline) => {
    const room = makeRoomState('r1', 'A', {
      reason: 'override',
      override: {
        source: 'app',
        sub_source: null,
        label_key: labelKey,
        target: 23,
        end_type: 'until_next_block',
        ends_at: '2026-11-22T22:00:00Z',
      },
      next_change: { at: '2026-11-22T22:00:00Z', target: 18 },
    });
    const status = roomStatus(room, EN_STRINGS, CONTEXT);
    expect(status.headline).toBe(headline);
    expect(status.detail).toContain('until');
    expect(status.detail).toContain('then 18°');
  });

  it('states the end of a fixed duration and of until-resumed overrides', () => {
    const override = (end_type: 'fixed_duration' | 'until_resumed', ends_at: string | null) =>
      makeRoomState('r1', 'A', {
        override: { source: 'app', sub_source: null, label_key: 'manual', target: 23, end_type, ends_at },
      });
    expect(roomStatus(override('fixed_duration', IN_90_MIN), EN_STRINGS, CONTEXT).detail).toBe('for 1 h 30 min');
    expect(roomStatus(override('until_resumed', null), EN_STRINGS, CONTEXT).detail).toBe('until you resume');
  });

  it('boost shows the time left', () => {
    const room = makeRoomState('r1', 'A', {
      reason: 'boost',
      override: {
        source: 'boost',
        sub_source: null,
        label_key: 'boost',
        target: 25,
        end_type: 'fixed_duration',
        ends_at: '2026-11-22T10:24:00Z',
      },
    });
    expect(roomStatus(room, EN_STRINGS, CONTEXT).headline).toBe('Boost · 24 min left');
  });

  it('reports unavailable thermostats, all or some, and a disabled room', () => {
    const zone = (available: boolean) => ({ ...makeRoomState('r1', 'A').zones[0], available });
    const all = makeRoomState('r1', 'A', { reason: 'unavailable', zones: [
      zone(false),
      zone(false),
    ] });
    expect(allZonesUnavailable(all)).toBe(true);
    expect(roomStatus(all, EN_STRINGS, CONTEXT).headline).toBe('Thermostat not responding');

    const some = makeRoomState('r1', 'A', { zones: [
      zone(false),
      zone(true),
    ] });
    expect(allZonesUnavailable(some)).toBe(false);
    expect(roomStatus(some, EN_STRINGS, CONTEXT).notes).toContain('1 of 2 thermostats not responding');

    const disabled = makeRoomState('r1', 'A', { enabled: false, reason: 'disabled' });
    expect(roomStatus(disabled, EN_STRINGS, CONTEXT).headline).toBe('This room is disabled');
  });

  it('says how old a reading is once it is older than 60 minutes', () => {
    const fresh = makeRoomState('r1', 'A', { current_temperature_at: '2026-11-22T09:30:00Z' });
    const stale = makeRoomState('r1', 'A', { current_temperature_at: '2026-11-22T08:30:00Z' });
    expect(isReadingStale(fresh, NOW)).toBe(false);
    expect(isReadingStale(stale, NOW)).toBe(true);
    expect(roomStatus(stale, EN_STRINGS, CONTEXT).notes).toContain('Last reading 1 h 30 min ago');
    expect(roomStatus(fresh, EN_STRINGS, CONTEXT).notes).toEqual([]);
  });
});

describe('FR-510 status glyph priority (05 § S-01)', () => {
  const override = (label_key: 'manual' | 'manual_in_ha' | 'manual_on_device' | 'manual_found_on_device' | 'boost') =>
    ({ source: 'app', sub_source: null, label_key, target: 23, end_type: 'until_next_block', ends_at: null }) as const;

  it('shows no glyph while following the schedule', () => {
    expect(roomGlyph(makeRoomState('r1', 'A'))).toBeNull();
  });

  it('maps override labels to the manual, on-device and boost glyphs', () => {
    expect(roomGlyph(makeRoomState('r1', 'A', { override: override('manual') }))?.icon).toBe('hand');
    expect(roomGlyph(makeRoomState('r1', 'A', { override: override('manual_in_ha') }))?.icon).toBe('hand');
    expect(roomGlyph(makeRoomState('r1', 'A', { override: override('manual_on_device') }))?.icon).toBe('hand-dial');
    expect(roomGlyph(makeRoomState('r1', 'A', { override: override('manual_found_on_device') }))?.icon).toBe(
      'hand-dial',
    );
    expect(roomGlyph(makeRoomState('r1', 'A', { override: override('boost') }))?.icon).toBe('chevron-up-double');
  });

  it('puts unavailable first and on-device before boost', () => {
    const zone = { ...makeRoomState('r1', 'A').zones[0], available: false };
    expect(roomGlyph(makeRoomState('r1', 'A', { zones: [
      zone,
    ], override: override('manual') }))?.kind).toBe(
      'unavailable',
    );
    expect(roomGlyph(makeRoomState('r1', 'A', { override: override('manual_on_device') }))?.kind).toBe(
      'manual-on-device',
    );
  });

  it('does not show window or preheat glyphs (P3)', () => {
    const room = makeRoomState('r1', 'A', {
      reason: 'preheat',
      window: { state: 'open', since: '2026-11-22T09:00:00Z' },
      preheat: { for_block_at: '2026-11-22T11:00:00Z', target: 21, started_at: '2026-11-22T10:00:00Z' },
    });
    expect(roomGlyph(room)).toBeNull();
  });
});

describe('IR-23 one tone per room state, shared by tile and dial', () => {
  const zoneDown = { ...makeRoomState('r1', 'A').zones[0], available: false };
  const override = (label_key: 'manual' | 'boost') =>
    ({ source: 'app', sub_source: null, label_key, target: 23, end_type: 'until_next_block', ends_at: null }) as const;
  const manual = override('manual');

  it('maps every state to its single accent', () => {
    expect(roomTone(makeRoomState('r1', 'A'))).toBe('neutral');
    expect(roomTone(makeRoomState('r1', 'A', { heating: true }))).toBe('heat');
    expect(roomTone(makeRoomState('r1', 'A', { effective_target: 'off', reason: 'global_off' }))).toBe('off');
    expect(roomTone(makeRoomState('r1', 'A', { override: manual, reason: 'override' }))).toBe('manual');
    expect(roomTone(makeRoomState('r1', 'A', { override: override('boost'), reason: 'boost' }))).toBe('manual');
    expect(roomTone(makeRoomState('r1', 'A', { enabled: false, reason: 'disabled' }))).toBe('stale');
    expect(roomTone(makeRoomState('r1', 'A', { zones: [
      zoneDown,
    ], reason: 'unavailable' }))).toBe('alert');
  });

  it('puts heating before manual and off, disabled and unavailable before heating', () => {
    expect(roomTone(makeRoomState('r1', 'A', { heating: true, override: manual }))).toBe('heat');
    expect(roomTone(makeRoomState('r1', 'A', { heating: true, enabled: false, reason: 'disabled' }))).toBe('stale');
    expect(roomTone(makeRoomState('r1', 'A', { heating: true, zones: [
      zoneDown,
    ] }))).toBe('alert');
    expect(roomTone(makeRoomState('r1', 'A', { effective_target: 'off', override: manual }))).toBe('off');
  });

  it('IR-06: a command heads for off when it sets Off and manual otherwise', () => {
    expect(pendingToneForTarget('off')).toBe('off');
    expect(pendingToneForTarget(21)).toBe('manual');
  });
});

describe('FR-303 / FR-313 away and arriving status (05 § Per-room states)', () => {
  it('Away names the away target', () => {
    const room = makeRoomState('r1', 'Study', { reason: 'away', effective_target: 16 });
    const status = roomStatus(room, EN_STRINGS, CONTEXT);
    expect(status.headline).toBe('Away · 16°');
    expect(status.detail).toBeNull();
  });

  it('Arriving says someone is on the way home and that the room follows the schedule', () => {
    const room = makeRoomState('r1', 'Study', { reason: 'arriving' });
    const status = roomStatus(room, EN_STRINGS, CONTEXT);
    expect(status.headline).toBe('Someone is on the way home');
    expect(status.detail).toBe('following schedule');
  });
});
