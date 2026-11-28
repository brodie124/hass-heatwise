import { Weekday } from '../../../core/api/models/common';
import {
  ClimateCandidate,
  EntityCandidate,
  EntityCandidates,
  Room,
  Schedule,
  Suggestion,
} from '../../../core/api/models/config';

// Fixtures for the S-06 / S-08 specs (04 § rooms map, § New-device detection, § Candidate discovery).
export function makeRoom(id: string, name: string, overrides: Partial<Room> = {}): Room {
  return {
    id,
    name,
    enabled: true,
    sort_order: 0,
    area_id: null,
    zones: [
      { entity_id: `climate.${id}_a`, profile: 'generic' },
    ],
    zone_write_mode: 'all',
    primary_zone: null,
    sensors: { temperature: null, humidity: null, window_contacts: [] },
    schedule_id: `schedule-${id}`,
    fallback_schedule_id: null,
    override_policy: { type: 'until_next_block' },
    away_temp: null,
    presence_enabled: true,
    window_enabled: true,
    preheat_enabled: false,
    preheat_level: 'comfort',
    revision: 3,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-02T10:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

export function makeClimate(
  entityId: string,
  name: string,
  overrides: Partial<ClimateCandidate> = {},
): ClimateCandidate {
  return {
    entity_id: entityId,
    name,
    device_name: name,
    area_id: null,
    area_name: null,
    platform: 'homekit_controller',
    suggested_profile: 'generic',
    assigned_room_id: null,
    ...overrides,
  };
}

export function makeSensor(entityId: string, name: string): EntityCandidate {
  return { entity_id: entityId, name, device_name: null, area_id: null, area_name: null, platform: 'mqtt' };
}

export function makeCandidates(overrides: Partial<EntityCandidates> = {}): EntityCandidates {
  return {
    climates: [],
    temperature_sensors: [],
    humidity_sensors: [],
    window_contacts: [],
    areas: [],
    ...overrides,
  };
}

export function makeSuggestion(id: string, overrides: Partial<Suggestion> = {}): Suggestion {
  return {
    id,
    entity_id: 'climate.study_trv',
    entity_name: 'Study TRV',
    device_name: 'Study TRV',
    area_id: null,
    area_name: null,
    kind: 'new_room',
    target_room_id: null,
    detected_at: '2026-11-22T09:00:00Z',
    ...overrides,
  };
}

const WEEK: Weekday[] = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
];

export function makeSchedule(roomId: string): Schedule {
  const blocks = [
    { start: '00:00', target: 18 },
    { start: '07:00', target: 21 },
  ];
  return {
    id: `schedule-${roomId}`,
    room_id: roomId,
    kind: 'room',
    days: Object.fromEntries(WEEK.map(day => [
      day,
      blocks,
    ])) as unknown as Schedule['days'],
    revision: 1,
    updated_at: '2026-11-02T10:00:00Z',
    updated_by_user_id: null,
    deleted_at: null,
  };
}
