/**
 * Fixtures of the home-room group (S-01 Home, S-02 Room detail). Extends the core; never edits it.
 *
 *   world   (auto)  HA-side helpers: resolve rooms and zones, move simulated room temperatures, assert what the
 *                   `climate.*` zone entities received. Puts the home back to "everyone following the schedule,
 *                   not heating, global mode Home" before and after every test, so journeys never depend on order.
 *   home    S-01 page object on the admin page.
 *   openRoom(name, page?)  S-02 page object, opened by URL on the admin page (or the given page).
 */
import { expect, type Page } from '@playwright/test';
import { test as base } from './index';
import type { HaApi } from './options';
import { HomeScreen } from '../pages/home-room/home.page';
import { RoomScreen } from '../pages/home-room/room.page';
import { SEED_SETTLE_S, THERMOSTATS, type RoomName, type SimThermostat } from '../lib/sim-data';

/** The slice of the WS `RoomState` (docs/04 § Subscription events) these journeys read. */
export interface RoomStateLite {
  room_id: string;
  name: string;
  enabled: boolean;
  current_temperature: number | null;
  effective_target: number | 'off' | null;
  scheduled_target: number | 'off';
  reason: string;
  override: {
    source: string;
    sub_source: string | null;
    label_key: string;
    target: number | 'off';
    end_type: 'until_next_block' | 'fixed_duration' | 'until_resumed';
    ends_at: string | null;
  } | null;
  heating: boolean;
  min_target: number;
  max_target: number;
  zones: { entity_id: string; available: boolean; hvac_mode: string; target: number | null; write_state?: string }[];
}

interface SnapshotLite {
  global: { mode: string };
  rooms: RoomStateLite[];
}

/** Climate zones of each seeded room (lib/sim-data.ts). */
export const ZONES: Record<RoomName, readonly SimThermostat[]> = {
  Lounge: [THERMOSTATS.loungeLeft, THERMOSTATS.loungeRight],
  Study: [THERMOSTATS.study],
  Bathroom: [THERMOSTATS.bathroom],
};

/** Room temperature the world starts every test with: above every schedule target, so nothing heats. */
export const COMFORTABLE = 21;

export class World {
  private _settleUntil = 0;

  constructor(readonly ha: HaApi) {}

  /**
   * Makes a zone unavailable (see HaRest.makeUnavailable) and returns the function that restores it. Heatwise ignores a
   * zone for detection.settle_s after it comes back (FR-220; the seed uses the 10 s minimum) and a command in that
   * window is only applied later as a "dirty" automatic write, which the hourly write budget may defer after a long
   * run. There is no signal for the end of the window, so the next reset waits it out (SEED_SETTLE_S + 2 s).
   */
  async makeUnavailable(entityId: string): Promise<() => Promise<void>> {
    const restore = await this.ha.rest.makeUnavailable(entityId);
    return async () => {
      await restore();
      this._settleUntil = Date.now() + (SEED_SETTLE_S + 2) * 1000;
    };
  }

  async snapshot(): Promise<SnapshotLite> {
    return this.ha.ws.heatwise<SnapshotLite>('state/get');
  }

  async room(name: RoomName): Promise<RoomStateLite> {
    const room = (await this.snapshot()).rooms.find((r) => r.name === name);
    if (room === undefined) throw new Error(`Heatwise has no room "${name}"`);
    return room;
  }

  async roomId(name: RoomName): Promise<string> {
    return (await this.room(name)).room_id;
  }

  /** Entity ids of the room's own entities (`climate`, `heating`, ... docs/04 EntityMap), resolved by Heatwise. */
  async roomEntities(name: RoomName): Promise<Record<string, string>> {
    const res = await this.ha.ws.heatwise<{ entities: Record<string, string> }>('rooms/get', { room_id: await this.roomId(name) });
    return res.entities;
  }

  async globalMode(): Promise<string> {
    return (await this.snapshot()).global.mode;
  }

  zones(name: RoomName): readonly SimThermostat[] {
    return ZONES[name];
  }

  /** Moves the simulated room temperature of every zone of the room (input_number -> template sensor). */
  async setTemperature(name: RoomName, value: number): Promise<void> {
    for (const zone of ZONES[name]) await this.ha.rest.setInputNumber(zone.temp, value);
  }

  /** Home Assistant's view of a zone: its hvac mode and target. */
  async zoneState(zone: SimThermostat): Promise<{ mode: string; target: number | null | undefined }> {
    const state = await this.ha.rest.requireState(zone.climate);
    return { mode: state.state, target: state.attributes.temperature };
  }

  /** Every zone of the room is on `heat` with this setpoint in Home Assistant. */
  async expectZonesHeat(name: RoomName, target: number): Promise<void> {
    for (const zone of ZONES[name]) {
      await expect
        .poll(() => this.zoneState(zone), { message: `${zone.climate} in Home Assistant`, timeout: 20_000 })
        .toEqual({ mode: 'heat', target });
    }
  }

  /** Every zone of the room is turned off in Home Assistant. */
  async expectZonesOff(name: RoomName): Promise<void> {
    for (const zone of ZONES[name]) {
      await expect
        .poll(async () => (await this.zoneState(zone)).mode, {
          message: `${zone.climate} hvac mode in Home Assistant`,
          timeout: 20_000,
        })
        .toBe('off');
    }
  }

  /** Waits until Heatwise reports the room's override (or none) the way a journey expects. */
  async expectOverride(name: RoomName, expected: Partial<NonNullable<RoomStateLite['override']>> | null): Promise<RoomStateLite> {
    let latest!: RoomStateLite;
    await expect
      .poll(
        async () => {
          latest = await this.room(name);
          return expected === null ? latest.override : latest.override === null ? null : pick(latest.override, expected);
        },
        { message: `Heatwise override of ${name}`, timeout: 20_000 },
      )
      .toEqual(expected);
    return latest;
  }

  /**
   * Back to the baseline: global mode Home, no overrides, every room following its schedule and written to
   * its zones, all simulated rooms comfortable (not heating) and no zone unavailable.
   */
  async reset(): Promise<void> {
    const settleLeft = this._settleUntil - Date.now();
    if (settleLeft > 0) await new Promise((resolve) => setTimeout(resolve, settleLeft));
    this._settleUntil = 0;
    await this.ha.ws.heatwise('settings/set', { general: { boost_duration_min: 30 } });
    if ((await this.globalMode()) !== 'home') await this.ha.ws.heatwise('mode/set', { mode: 'home' });
    await this.ha.ws.heatwise('overrides/resume_all');
    // Two writes per sensor: a reading only gets a new timestamp when its value changes, and a tile says "Last reading 1 h ago"
    // once the newest reading is older than 60 min (a long run would otherwise age the rooms nobody heated).
    for (const room of Object.keys(ZONES) as RoomName[]) {
      await this.setTemperature(room, COMFORTABLE + 0.1);
      await this.setTemperature(room, COMFORTABLE);
    }
    for (const name of Object.keys(ZONES) as RoomName[]) {
      await this.syncZones(name);
      await expect
        .poll(
          async () => {
            const room = await this.room(name);
            return { override: room.override, reason: room.reason, heating: room.heating };
          },
          { message: `${name} back on its schedule`, timeout: 30_000 },
        )
        .toEqual({ override: null, reason: 'schedule', heating: false });
    }
  }

  /**
   * Every zone of the room on `heat` at the scheduled target. Automatic writes (an override that ended by itself, a
   * schedule boundary) can be deferred by Heatwise's hourly write budget (docs/04 `writes.max_per_zone_per_hour`,
   * zone `write_state: deferred`) after a long run of tests; user-initiated commands are never deferred, so a
   * set-and-resume through the API brings a stuck zone back to the schedule.
   */
  private async syncZones(name: RoomName): Promise<void> {
    const room = await this.room(name);
    const scheduled = room.scheduled_target;
    if (typeof scheduled !== 'number') return;
    const inSync = async (): Promise<boolean> => {
      for (const zone of ZONES[name]) {
        const state = await this.zoneState(zone);
        if (state.mode !== 'heat' || state.target !== scheduled) return false;
      }
      return true;
    };
    for (let i = 0; i < 6; i++) {
      if (await inSync()) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await this.ha.ws.heatwise('rooms/override/set', { room_id: room.room_id, target: scheduled });
    await this.ha.ws.heatwise('rooms/override/resume', { room_id: room.room_id });
    await this.expectZonesHeat(name, scheduled);
  }
}

function pick<T extends object>(source: T, shape: Partial<T>): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(shape) as (keyof T)[]) out[key] = source[key];
  return out;
}

interface HomeRoomFixtures {
  world: World;
  home: HomeScreen;
  openRoom: (name: RoomName, page?: Page) => Promise<RoomScreen>;
}

let baselineChecked = false;

export const test = base.extend<HomeRoomFixtures>({
  world: [
    async ({ ha }, use) => {
      const world = new World(ha);
      // Every test leaves the home at the baseline (the reset after `use`), so only the first test of a worker
      // checks it again beforehand (a previous run or another spec file may have left it differently).
      if (!baselineChecked) {
        await world.reset();
        baselineChecked = true;
      }
      await use(world);
      await world.reset();
    },
    { auto: true },
  ],

  home: async ({ adminPage }, use) => {
    await use(new HomeScreen(adminPage));
  },

  openRoom: async ({ adminPage, world }, use) => {
    await use(async (name, page = adminPage) => {
      const room = new RoomScreen(page, name, await world.roomId(name));
      await room.goto();
      return room;
    });
  },
});

export { expect } from './index';
