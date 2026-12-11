/**
 * Fixtures of the accessibility group (e2e/tests/a11y). Extends the core; never edits it.
 *
 *   probe(page)   A11yProbe of any page (axe, targets, Tab walk, focus trap, animations)
 *   scene         puts Home Assistant into the states the tiles show (heating, manual, off, unavailable, disabled) and puts the
 *                 home back after the test (HomeWorld.reset), so journeys never depend on order
 *   ids           room ids by name ("Lounge", "Study", "Bathroom")
 *   plus the fixtures of the auth-connection group (`pages`, `freezer`) and of the settings group (`world`: soft-delete
 *   rooms, restore ladder), merged.
 */
import { mergeTests, type Page } from '@playwright/test';
import { test as authTest } from './auth-connection';
import { World as HomeWorld } from './home-room';
import { test as settingsTest } from './settings-rooms-backup';
import type { HaApi } from './options';
import { THERMOSTATS, type RoomName } from '../lib/sim-data';
import { A11yProbe } from '../pages/a11y/probe';

/** Home Assistant states that give each tile tone (docs/05 § S-01, coverage/home-room.md). */
export class Scene {
  private _touched = false;
  private readonly _restores: (() => Promise<void>)[] = [];
  private readonly _disabled: string[] = [];

  constructor(
    private readonly _ha: HaApi,
    private readonly _world: HomeWorld,
  ) {}

  get world(): HomeWorld {
    return this._world;
  }

  async roomId(name: RoomName): Promise<string> {
    return this._world.roomId(name);
  }

  /** The room's valve is on: heat tint and a flame labelled "heating". */
  async heating(name: RoomName = 'Study'): Promise<void> {
    this._touched = true;
    await this._world.setTemperature(name, 14);
    const zone = this._world.zones(name)[0];
    if (zone === undefined) throw new Error(`no zone for ${name}`);
    await this._poll(async () => (await this._ha.rest.requireState(zone.valve)).state === 'on', `${name} valve on`);
    // and Heatwise has seen it: the card's flame follows the server's `heating`, which can trail the valve right after a restart
    await this._poll(async () => (await this._world.room(name)).heating, `${name} heating in Heatwise`);
    // and the thermostats hold the target Heatwise wants: until they do the card says "Setting to X waiting for the thermostat"
    await this._poll(async () => {
      const room = await this._world.room(name);
      return room.zones.length > 0 && room.zones.every((zone) => zone.target === room.effective_target && zone.write_state !== 'pending');
    }, `${name} thermostats on the target`);
  }

  /** An override with an end: manual tint and the Manual glyph. */
  async manual(name: RoomName = 'Lounge', target = 22): Promise<void> {
    this._touched = true;
    // Warm enough not to heat, so the tile is manual and not heat
    await this._world.setTemperature(name, 26);
    await this._ha.ws.heatwise('rooms/override/set', {
      room_id: await this._world.roomId(name),
      target,
      end: { type: 'fixed_duration', duration_min: 60 },
    });
  }

  /** An Off override: off tint. */
  async off(name: RoomName = 'Study'): Promise<void> {
    this._touched = true;
    await this._ha.ws.heatwise('rooms/override/set', { room_id: await this._world.roomId(name), target: 'off' });
  }

  /** The room's thermostat stops responding: alert tint. */
  async unavailable(name: RoomName = 'Study'): Promise<void> {
    this._touched = true;
    const zone = this._world.zones(name)[0];
    if (zone === undefined) throw new Error(`no zone for ${name}`);
    this._restores.push(await this._world.makeUnavailable(zone.climate));
  }

  /** The room is disabled: greyed stale tile. */
  async disabled(name: RoomName = 'Bathroom'): Promise<void> {
    this._touched = true;
    const id = await this._world.roomId(name);
    await this._ha.ws.heatwise('rooms/update', { room_id: id, enabled: false });
    this._disabled.push(id);
  }

  /** A boost on the room (manual tint, Boost glyph). */
  async boost(name: RoomName = 'Study'): Promise<void> {
    this._touched = true;
    await this._world.setTemperature(name, 26);
    await this._ha.ws.heatwise('rooms/boost/start', { room_id: await this._world.roomId(name) });
  }

  /** The test changes the home through the UI: put it back at the end. */
  touch(): void {
    this._touched = true;
  }

  /** Puts everything back. */
  async restore(): Promise<void> {
    for (const id of this._disabled.splice(0)) await this._ha.ws.heatwise('rooms/update', { room_id: id, enabled: true });
    for (const restore of this._restores.splice(0)) await restore();
    if (this._touched) await this._world.reset();
    this._touched = false;
  }

  private async _poll(check: () => Promise<boolean>, what: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error(`timed out waiting for: ${what}`);
  }
}

/** Climate entity of a seeded room (first zone). */
export function climateOf(name: RoomName): string {
  switch (name) {
    case 'Lounge':
      return THERMOSTATS.loungeLeft.climate;
    case 'Study':
      return THERMOSTATS.study.climate;
    case 'Bathroom':
      return THERMOSTATS.bathroom.climate;
  }
}

interface A11yFixtures {
  probe: (page: Page) => A11yProbe;
  scene: Scene;
  ids: Record<RoomName, string>;
}

const merged = mergeTests(authTest, settingsTest);

export const test = merged.extend<A11yFixtures>({
  // eslint-disable-next-line no-empty-pattern
  probe: async ({}, use) => {
    await use((page) => new A11yProbe(page));
  },

  scene: async ({ ha }, use) => {
    const scene = new Scene(ha, new HomeWorld(ha));
    await use(scene);
    await scene.restore();
  },

  ids: async ({ ha }, use) => {
    const { rooms } = await ha.ws.heatwise<{ rooms: { id: string; name: string }[] }>('rooms/list');
    const byName = (name: string): string => {
      const room = rooms.find((r) => r.name === name);
      if (room === undefined) throw new Error(`Heatwise has no room "${name}"`);
      return room.id;
    };
    await use({ Lounge: byName('Lounge'), Study: byName('Study'), Bathroom: byName('Bathroom') });
  },
});

export { expect } from './index';
