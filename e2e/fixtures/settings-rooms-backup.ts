/**
 * Fixtures of the settings/rooms/setup/backup group (package p6).
 *
 * `world` gives the tests the real server state through the documented WebSocket commands and puts it
 * back after every test that mutated it. Restore ladder (cheapest first), because `env:reset` costs
 * about 35 s and the journeys run in nine projects:
 *
 *   1. diff restore  - delete/purge rooms the test made, restore archived baseline rooms, put changed room
 *                      fields, order, schedules and settings back, un-ignore dismissed suggestions;
 *   2. import        - `heatwise/import` (replace) of the baseline export, when baseline rooms are gone;
 *   3. hard reset    - `env:reset` (snapshot restore + restart), also what tests that restart HA, edit the
 *                      Store or remove the config entry ask for with `world.requireHardReset()`.
 *
 * After the restore the state is compared with the baseline; anything left over escalates to the next rung.
 */
import { test as base } from './index';
import type { HaApi } from './options';
import type { HaEnv } from '../lib/ha-env';
import { resetInstance } from '../scripts/env-reset';

/** `env:reset` from inside a test (HARNESS-BUG-1 is fixed in lib/runtime.ts: it also works in the runner). */
async function hardReset(_env: HaEnv): Promise<void> {
  await resetInstance();
}

export { expect } from './index';

export interface RoomZone {
  entity_id: string;
  profile: string;
}
export interface Room {
  id: string;
  name: string;
  enabled: boolean;
  sort_order: number;
  area_id: string | null;
  zones: RoomZone[];
  zone_write_mode: string;
  primary_zone: string | null;
  sensors: { temperature: string | null; humidity: string | null; window_contacts: string[] };
  schedule_id: string;
  fallback_schedule_id: string | null;
  override_policy: { type: string; duration_min?: number };
  away_temp: number | null;
  presence_enabled: boolean;
  window_enabled: boolean;
  preheat_enabled: boolean;
  preheat_level: string;
  revision: number;
  deleted_at: string | null;
}
export interface Suggestion {
  id: string;
  entity_id: string;
  area_id: string | null;
  kind: 'new_room' | 'add_to_room';
  target_room_id: string | null;
  device_name: string;
  area_name: string | null;
}
export type Settings = Record<string, Record<string, unknown>>;
export interface ExportDocument {
  format: string;
  format_version: number;
  exported_at: string;
  exported_by_integration_version: string;
  settings: Settings;
  rooms: Record<string, Record<string, unknown>>;
  schedules: Record<string, Record<string, unknown>>;
}

const ROOM_FIELDS = [
  'name',
  'enabled',
  'area_id',
  'zones',
  'zone_write_mode',
  'primary_zone',
  'sensors',
  'override_policy',
  'away_temp',
  'presence_enabled',
  'window_enabled',
  'preheat_enabled',
  'preheat_level',
] as const;

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export class World {
  private _baseline!: {
    rooms: Room[];
    settings: Settings;
    doc: ExportDocument;
    pending: string[];
    ignoredCount: number;
  };
  private _hard = false;
  private readonly _addedEntries: string[] = [];

  private _ws: HaApi['ws'];
  private _rest: HaApi['rest'];

  constructor(
    private readonly _ha: HaApi,
    private readonly _env: HaEnv,
  ) {
    this._ws = _ha.ws;
    this._rest = _ha.rest;
  }

  /** Opens a fresh admin session: needed after a test restarted Home Assistant (the old socket is gone). */
  async reconnect(): Promise<void> {
    const session = await this._ha.as('admin');
    this._ws = session.ws;
    this._rest = session.rest;
  }

  async heatwiseEntryId(): Promise<string> {
    const entries = await this._rest.request<{ entry_id: string }[]>('GET', '/api/config/config_entries/entry?domain=heatwise');
    const first = entries[0];
    if (!first) throw new Error('no heatwise config entry');
    return first.entry_id;
  }

  // ---- reads (documented commands only) ----

  async rooms(includeArchived = true): Promise<Room[]> {
    return (await this._ws.heatwise<{ rooms: Room[] }>('rooms/list', { include_archived: includeArchived })).rooms;
  }
  async activeRooms(): Promise<Room[]> {
    return (await this.rooms(false)).filter((r) => r.deleted_at === null).sort((a, b) => a.sort_order - b.sort_order);
  }
  async room(name: string, includeArchived = false): Promise<Room> {
    const room = (await this.rooms(includeArchived)).find((r) => r.name === name);
    if (!room) throw new Error(`room "${name}" not found on the server`);
    return room;
  }
  async roomById(id: string): Promise<Room | undefined> {
    return (await this.rooms(true)).find((r) => r.id === id);
  }
  async settings(): Promise<Settings> {
    return (await this._ws.heatwise<{ settings: Settings }>('settings/get')).settings;
  }
  async suggestions(): Promise<{ pending: Suggestion[]; ignored_count: number }> {
    return this._ws.heatwise('suggestions/list');
  }
  async export(includeArchived = false): Promise<ExportDocument> {
    return this._ws.heatwise<ExportDocument>('export', { include_archived: includeArchived });
  }
  async roomEntities(roomId: string): Promise<Record<string, string>> {
    const got = await this._ws.heatwise<{ entities: Record<string, string> }>('rooms/get', { room_id: roomId });
    return got.entities;
  }
  async configRevision(): Promise<number> {
    const snap = await this._ws.heatwise<{ config_revision: number }>('state/get');
    return snap.config_revision;
  }
  /** Entity-registry rows of the integration (platform `heatwise`): `{entity_id, unique_id, ...}`. */
  async heatwiseRegistryEntries(): Promise<{ entity_id: string; unique_id: string; platform: string }[]> {
    const all = await this._ws.send<{ entity_id: string; unique_id: string; platform: string }[]>('config/entity_registry/list');
    return all.filter((e) => e.platform === 'heatwise');
  }

  // ---- lifecycle ----

  async capture(): Promise<void> {
    this._baseline = {
      rooms: await this.rooms(true),
      settings: await this.settings(),
      doc: await this.export(true),
      pending: (await this.suggestions()).pending.map((s) => s.entity_id).sort(),
      ignoredCount: (await this.suggestions()).ignored_count,
    };
  }

  get baselineDocument(): ExportDocument {
    return structuredClone(this._baseline.doc);
  }
  get baselineRooms(): Room[] {
    return this._baseline.rooms;
  }

  /**
   * Adds a climate entity to the running Home Assistant (a UI "Template" helper of type climate, the HA way to
   * add a thermostat at runtime). It has no area. Removed again by `restore()`.
   */
  async addThermostat(name: string): Promise<{ entityId: string; entryId: string }> {
    const post = <T>(path: string, body: unknown): Promise<T> => this._rest.request<T>('POST', path, body);
    const started = await post<{ flow_id: string }>('/api/config/config_entries/flow', { handler: 'template', show_advanced_options: false });
    await post(`/api/config/config_entries/flow/${started.flow_id}`, { next_step_id: 'climate' });
    const done = await post<{ result: { entry_id: string } }>(`/api/config/config_entries/flow/${started.flow_id}`, {
      name,
      hvac_modes: "{{ ['heat', 'off'] }}",
      hvac_mode: "{{ 'heat' }}",
      set_hvac_mode: [{ event: 'e2e_noop' }],
      current_temperature: '{{ 18 }}',
      target_temperature: '{{ 18 }}',
      set_temperature: [{ event: 'e2e_noop' }],
      temperature_unit: '°C',
    });
    const entryId = done.result.entry_id;
    this._addedEntries.push(entryId);
    const entityId = `climate.${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    return { entityId, entryId };
  }

  /** The test changed something only `env:reset` can undo (HA restart, Store edit, config entry removed). */
  requireHardReset(): void {
    this._hard = true;
  }

  async restore(): Promise<'none' | 'diff' | 'import' | 'reset'> {
    if (this._hard) {
      await hardReset(this._env);
      return 'reset';
    }
    await this._removeAddedThermostats();
    try {
      if (await this._matches()) return 'none';
      await this._diffRestore();
      if (await this._matches()) return 'diff';
    } catch {
      // fall through to the next rung
    }
    try {
      await this._ws.heatwise('import', { document: this._baseline.doc, mode: 'replace', dry_run: false });
      await this._purgeStrays();
      await this._diffRestore();
      if (await this._matches()) return 'import';
    } catch {
      // fall through
    }
    await hardReset(this._env);
    return 'reset';
  }

  // ---- internals ----

  private async _matches(): Promise<boolean> {
    const now = await this.rooms(true);
    const base = this._baseline.rooms;
    if (now.length !== base.length) return false;
    for (const b of base) {
      const n = now.find((r) => r.id === b.id);
      if (!n || (n.deleted_at === null) !== (b.deleted_at === null)) return false;
      for (const f of ROOM_FIELDS) if (!sameJson(n[f], b[f])) return false;
      if (b.deleted_at === null && n.sort_order !== b.sort_order) return false;
    }
    if (!sameJson(await this.settings(), this._baseline.settings)) return false;
    const sug = await this.suggestions();
    if (!sameJson(sug.pending.map((s) => s.entity_id).sort(), this._baseline.pending)) return false;
    if (sug.ignored_count !== this._baseline.ignoredCount) return false;
    const doc = await this.export(true);
    return sameJson(doc.schedules, this._baseline.doc.schedules);
  }

  private async _removeAddedThermostats(): Promise<void> {
    if (this._addedEntries.length === 0) return;
    await this._purgeStrays();
    for (const entryId of this._addedEntries.splice(0)) {
      await this._rest.request('DELETE', `/api/config/config_entries/entry/${entryId}`);
    }
  }

  private async _purgeStrays(): Promise<void> {
    const baseIds = new Set(this._baseline.rooms.map((r) => r.id));
    for (const room of await this.rooms(true)) {
      if (baseIds.has(room.id)) continue;
      if (room.deleted_at === null) await this._ws.heatwise('rooms/delete', { room_id: room.id });
      await this._ws.heatwise('rooms/purge', { room_id: room.id });
    }
  }

  private async _diffRestore(): Promise<void> {
    const ws = this._ws;
    await this._purgeStrays();

    // Baseline rooms that are archived now but were active: restore (same UUID, same entities).
    for (const b of this._baseline.rooms) {
      const n = (await this.rooms(true)).find((r) => r.id === b.id);
      if (n && n.deleted_at !== null && b.deleted_at === null) await ws.heatwise('rooms/restore', { room_id: b.id });
      if (n && n.deleted_at === null && b.deleted_at !== null) await ws.heatwise('rooms/delete', { room_id: b.id });
    }

    // Field diffs, in two passes so that a zone moved between rooms never clashes (`zone_in_use`).
    for (const pass of [1, 2]) {
      for (const b of this._baseline.rooms.filter((r) => r.deleted_at === null)) {
        const n = await this.roomById(b.id);
        if (!n) continue;
        const patch: Record<string, unknown> = {};
        for (const f of ROOM_FIELDS) if (!sameJson(n[f], b[f])) patch[f] = b[f];
        if (Object.keys(patch).length === 0) continue;
        if (pass === 1 && patch['zones']) {
          const keep = new Set(b.zones.map((z) => z.entity_id));
          patch['zones'] = n.zones.filter((z) => keep.has(z.entity_id));
          if ((patch['zones'] as RoomZone[]).length === 0) continue;
        }
        await ws.heatwise('rooms/update', { room_id: b.id, ...patch });
      }
    }

    const order = this._baseline.rooms.filter((r) => r.deleted_at === null).sort((a, b) => a.sort_order - b.sort_order);
    const current = await this.activeRooms();
    if (!sameJson(current.map((r) => r.id), order.map((r) => r.id))) {
      await ws.heatwise('rooms/reorder', { room_ids: order.map((r) => r.id) });
    }

    const settings = await this.settings();
    const patch: Settings = {};
    for (const group of Object.keys(this._baseline.settings)) {
      if (group === 'unit' || group === 'detection' || group === 'writes') continue;
      if (!sameJson(settings[group], this._baseline.settings[group])) patch[group] = this._baseline.settings[group]!;
    }
    if (Object.keys(patch).length > 0) await ws.heatwise('settings/set', patch);

    for (const [id, schedule] of Object.entries(this._baseline.doc.schedules)) {
      const room = this._baseline.rooms.find((r) => r.schedule_id === id);
      if (!room || room.deleted_at !== null) continue;
      const doc = await this.export(false);
      if (!sameJson(doc.schedules[id]?.['days'], schedule['days'])) {
        await ws.heatwise('schedules/set', { room_id: room.id, days: schedule['days'] });
      }
    }

    await this._restoreSuggestions();
  }

  /** Dismissed or accepted thermostats are offered again when their area changes (04 § Evaluation). */
  private async _restoreSuggestions(): Promise<void> {
    await this._ws.heatwise('suggestions/rescan', {});
    for (const entity of this._baseline.pending) {
      const present = (await this.suggestions()).pending.some((s) => s.entity_id === entity);
      if (present) continue;
      await this._ws.assignArea(entity, 'study');
      await this._ws.assignArea(entity, null);
    }
    // The registry events are debounced by 5 s (04 § Event sources).
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const sug = await this.suggestions();
      if (sameJson(sug.pending.map((s) => s.entity_id).sort(), this._baseline.pending) && sug.ignored_count === this._baseline.ignoredCount) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

export const test = base.extend<{ world: World }>({
  world: async ({ ha, env }, use, testInfo) => {
    const world = new World(ha, env);
    await world.capture();
    await use(world);
    const rung = await world.restore();
    if (rung !== 'none') testInfo.annotations.push({ type: 'restore', description: rung });
  },
});
