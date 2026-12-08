/**
 * The simulated home: constants shared by bootstrap and tests. Must stay in sync with
 * dev/e2e/config-template/configuration.yaml (a unit test of the harness checks this at bootstrap:
 * env:up fails when an entity listed here is missing in HA).
 */

export interface SimThermostat {
  /** Slug used in entity ids: climate.<key>_thermostat, sensor.<key>_sensor, input_number.<key>_temp. */
  readonly key: string;
  readonly name: string;
  readonly climate: string;
  readonly sensor: string;
  /** input_number that drives the thermostat's "room temperature". */
  readonly temp: string;
  /** input_boolean the thermostat switches (the "boiler valve"). */
  readonly valve: string;
  /** Area name the bootstrap assigns, or null for a thermostat without an area. */
  readonly area: string | null;
}

function thermostat(key: string, name: string, area: string | null): SimThermostat {
  return {
    key,
    name,
    climate: `climate.${key}_thermostat`,
    sensor: `sensor.${key}_sensor`,
    temp: `input_number.${key}_temp`,
    valve: `input_boolean.${key}_valve`,
    area,
  };
}

export const THERMOSTATS = {
  loungeLeft: thermostat('lounge_left', 'Lounge left', 'Lounge'),
  loungeRight: thermostat('lounge_right', 'Lounge right', 'Lounge'),
  study: thermostat('study', 'Study', 'Study'),
  bathroom: thermostat('bathroom', 'Bathroom', 'Bathroom'),
  garage: thermostat('garage', 'Garage', null),
  workshop: thermostat('workshop', 'Workshop', null),
} as const;

/** Extra area-assigned helpers (Lounge). */
export const LOUNGE_HUMIDITY_SENSOR = 'sensor.lounge_humidity_sensor';
export const LOUNGE_HUMIDITY_INPUT = 'input_number.lounge_humidity';
export const LOUNGE_WINDOW_SENSOR = 'binary_sensor.lounge_window';
export const LOUNGE_WINDOW_INPUT = 'input_boolean.lounge_window_open';

/**
 * Presence (geofencing) seed: two persons, each followed by a device tracker the specs write through REST, and
 * the approach zone. `trackerState.near` is the zone's NAME: a tracker inside a zone reports the zone's name
 * and the person copies it (HA zone `persons` attribute, which Heatwise reads).
 */
export const PERSONS = {
  alice: { person: 'person.e2e_alice', tracker: 'device_tracker.e2e_alice_phone', name: 'E2E Alice' },
  bob: { person: 'person.e2e_bob', tracker: 'device_tracker.e2e_bob_phone', name: 'E2E Bob' },
} as const;
export type PersonKey = keyof typeof PERSONS;
export const APPROACH_ZONE = { entityId: 'zone.near_home', name: 'Near home' } as const;
export const TRACKER_STATE = { home: 'home', near: APPROACH_ZONE.name, away: 'not_home' } as const;
export type Whereabouts = keyof typeof TRACKER_STATE;
/**
 * Attributes of each whereabouts. HA's zone `persons` list comes from the person's `in_zones`, which a person copies from
 * its tracker's `in_zones` attribute (a real tracker integration sets it; a REST-written state must say it itself).
 */
export const TRACKER_ATTRS: Record<Whereabouts, Record<string, unknown>> = {
  home: { source_type: 'gps', latitude: 51.5, longitude: -0.12, gps_accuracy: 5, in_zones: ['zone.home'] },
  near: { source_type: 'gps', latitude: 51.545, longitude: -0.12, gps_accuracy: 5, in_zones: [APPROACH_ZONE.entityId] },
  away: { source_type: 'gps', latitude: 51.7, longitude: -0.12, gps_accuracy: 5, in_zones: [] },
};

/** Area name -> entities the bootstrap puts into it. */
export const AREAS: Readonly<Record<string, readonly string[]>> = {
  Lounge: [
    THERMOSTATS.loungeLeft.climate,
    THERMOSTATS.loungeRight.climate,
    THERMOSTATS.loungeLeft.sensor,
    THERMOSTATS.loungeRight.sensor,
    LOUNGE_HUMIDITY_SENSOR,
    LOUNGE_WINDOW_SENSOR,
  ],
  Study: [THERMOSTATS.study.climate, THERMOSTATS.study.sensor],
  Bathroom: [THERMOSTATS.bathroom.climate, THERMOSTATS.bathroom.sensor],
};

/** Room names Heatwise creates from the imported areas (room name = area name, docs/04 § Steps). */
export const ROOM_NAMES = ['Lounge', 'Study', 'Bathroom'] as const;
export type RoomName = (typeof ROOM_NAMES)[number];

/** The room whose zone gets profile `tado_homekit` in bootstrap (docs/04 rooms map, zones[].profile). */
export const TADO_ROOM: RoomName = 'Bathroom';
/** The room with two thermostats (multi-zone room). */
export const MULTI_ZONE_ROOM: RoomName = 'Lounge';

/** Thermostats that have no area: Heatwise offers them as `new_room` suggestions after setup. */
export const NO_AREA_CLIMATES = [THERMOSTATS.garage.climate, THERMOSTATS.workshop.climate] as const;

/** Every climate entity the config template defines. */
export const ALL_CLIMATES = Object.values(THERMOSTATS).map((t) => t.climate);

/** The default state of a freshly bootstrapped/reset instance, for tests that need to assume it. */
export const SEED = {
  /**
   * generic_thermostat target per climate, set by env:up (the template has none) and kept across restarts.
   * The rooms start at the default schedule's daytime target (06:30-22:30 = 20, else 17) so they begin as
   * "Following schedule"; a start outside the day block makes Heatwise reconcile them (FR-231..232).
   */
  targets: {
    [THERMOSTATS.loungeLeft.climate]: 20,
    [THERMOSTATS.loungeRight.climate]: 20,
    [THERMOSTATS.study.climate]: 20,
    [THERMOSTATS.bathroom.climate]: 20,
    [THERMOSTATS.garage.climate]: 10,
    [THERMOSTATS.workshop.climate]: 10,
  },
} as const;

/**
 * Heatwise's `detection.settle_s` in the seed (documented minimum is 10, default 60). Right after every
 * Home Assistant start a room is "not reconciled" for this long and control commands are only queued in
 * memory (docs/04 and 09, FR-233): a restart test that stops HA too early loses them. Heatwise exposes no
 * "reconciled" signal over the WS contract, so the harness shortens the window in the seed and waits it out
 * after each start (HaEnv.waitReady). See coverage/harness.md OBS-H-04.
 */
export const SEED_SETTLE_S = 10;
