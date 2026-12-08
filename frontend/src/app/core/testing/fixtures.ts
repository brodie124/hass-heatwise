import { PresenceCandidates } from '../api/models/config';
import { GlobalState, RoomState, Snapshot } from '../api/models/state';

// Test fixtures shared by core specs and the screen packages' specs.
export function makeRoomState(roomId: string, name: string, overrides: Partial<RoomState> = {}): RoomState {
  return {
    room_id: roomId,
    name,
    sort_order: 0,
    enabled: true,
    current_temperature: 20.8,
    current_temperature_at: '2026-11-22T10:00:00Z',
    humidity: 48,
    effective_target: 21,
    scheduled_target: 21,
    reason: 'schedule',
    override: null,
    next_change: null,
    preheat: null,
    window: null,
    heating: false,
    heating_demand: 0,
    min_target: 5,
    max_target: 25,
    zones: [
      {
        entity_id: 'climate.living_room',
        name: `${name} TRV`,
        available: true,
        hvac_mode: 'heat',
        target: 21,
        current_temperature: 20.8,
        hvac_action: 'idle',
        write_state: 'ok',
        lease_due_at: null,
      },
    ],
    entities: {
      climate: 'climate.heatwise_living_room',
      temperature: 'sensor.heatwise_living_room_temperature',
      target: 'sensor.heatwise_living_room_target',
      heating_demand: 'sensor.heatwise_living_room_demand',
      humidity: 'sensor.heatwise_living_room_humidity',
      window: 'binary_sensor.heatwise_living_room_window',
      override: 'binary_sensor.heatwise_living_room_override',
      heating: 'binary_sensor.heatwise_living_room_heating',
    },
    ...overrides,
  };
}

export function makeGlobalState(overrides: Partial<GlobalState> = {}): GlobalState {
  return {
    mode: 'home',
    mode_source: 'manual',
    changed_at: '2026-11-22T10:00:00Z',
    house_presence: 'home',
    reason_text_key: null,
    phones: [],
    ...overrides,
  };
}

export function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    config_revision: 1,
    server_time: '2026-11-22T10:00:00Z',
    unit: '°C',
    time_zone: 'Europe/London',
    integration_version: '1.0.0',
    api_version: 1,
    user: { id: 'user-1', is_admin: true, can_control: true },
    global: makeGlobalState(),
    rooms: [
      makeRoomState('r1', 'Living room'),
    ],
    pending_suggestions: 0,
    data_reset: null,
    notices: [],
    ...overrides,
  };
}

// `heatwise/presence/candidates` answer: two HA persons (one home, one away) and one approach zone.
export function makePresenceCandidates(overrides: Partial<PresenceCandidates> = {}): PresenceCandidates {
  return {
    persons: [
      { entity_id: 'person.anna', name: 'Anna', state: 'home' },
      { entity_id: 'person.ben', name: 'Ben', state: 'not_home' },
    ],
    zones: [
      { entity_id: 'zone.school', name: 'School', radius_m: 250 },
    ],
    ...overrides,
  };
}
