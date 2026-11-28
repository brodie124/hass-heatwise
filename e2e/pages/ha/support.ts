/** API-side helpers of the HA group: config entry, areas, Heatwise rooms and Repairs, all through HA's documented APIs. */
import { expect } from '@playwright/test';
import type { HaApi } from '../../fixtures/options';
import { AREAS, ROOM_NAMES } from '../../lib/sim-data';

export interface ConfigEntry {
  entry_id: string;
  domain: string;
  title: string;
  state: string;
  supports_options: boolean;
  supports_reconfigure: boolean;
}

export interface RoomZone {
  entity_id: string;
  profile: string;
}
export interface RoomView {
  id: string;
  name: string;
  area_id: string | null;
  zones: RoomZone[];
  sensors: { temperature: string | null; humidity: string | null; window_contacts: string[] };
  zone_write_mode: string;
}
export interface PendingSuggestion {
  id: string;
  entity_id: string;
  area_id: string | null;
  target_room_id: string | null;
  kind: 'new_room' | 'add_to_room';
  issue_id?: string | null;
  device_name: string;
  area_name: string | null;
}

export async function heatwiseEntries(ha: HaApi): Promise<ConfigEntry[]> {
  const all = await ha.rest.request<ConfigEntry[]>('GET', '/api/config/config_entries/entry');
  return all.filter((e) => e.domain === 'heatwise');
}

/** Deletes the Heatwise config entry (what Settings -> ... -> Delete does), if there is one. */
export async function removeHeatwiseEntry(ha: HaApi): Promise<void> {
  for (const e of await heatwiseEntries(ha)) {
    await ha.rest.request('DELETE', `/api/config/config_entries/entry/${e.entry_id}`);
  }
  expect(await heatwiseEntries(ha)).toEqual([]);
}

/** area name -> area id. */
export async function areaIds(ha: HaApi): Promise<Record<string, string>> {
  const areas = await ha.ws.send<{ area_id: string; name: string }[]>('config/area_registry/list');
  return Object.fromEntries(areas.map((a) => [a.name, a.area_id]));
}

/** Puts every simulated entity into its seed area again (a test may have cleared or moved them). */
export async function restoreSeedAreas(ha: HaApi): Promise<void> {
  const ids = await areaIds(ha);
  for (const [name, entities] of Object.entries(AREAS)) {
    for (const entityId of entities) await ha.ws.assignArea(entityId, ids[name] ?? null);
  }
}

export async function waitHeatwiseLoaded(ha: HaApi): Promise<void> {
  await expect
    .poll(async () => ha.ws.heatwise('info').then(() => true, () => false), { message: 'Heatwise loaded', timeout: 30_000 })
    .toBe(true);
}

/** Creates the entry through the config flow REST API, importing the given area names. */
export async function addHeatwiseEntry(ha: HaApi, importAreas: readonly string[] = ROOM_NAMES): Promise<void> {
  const ids = await areaIds(ha);
  const base = '/api/config/config_entries/flow';
  let step = await ha.rest.request<{ flow_id: string; type: string; step_id?: string }>('POST', base, { handler: 'heatwise' });
  step = await ha.rest.request('POST', `${base}/${step.flow_id}`, {});
  if (step.type === 'form' && step.step_id === 'import_areas') {
    step = await ha.rest.request('POST', `${base}/${step.flow_id}`, { import_area_ids: importAreas.map((n) => ids[n]) });
  }
  expect(step.type).toBe('create_entry');
  await waitHeatwiseLoaded(ha);
}

export async function rooms(ha: HaApi): Promise<RoomView[]> {
  return (await ha.ws.heatwise<{ rooms: RoomView[] }>('rooms/list')).rooms;
}

export async function suggestions(ha: HaApi): Promise<{ pending: PendingSuggestion[]; ignored_count: number }> {
  return ha.ws.heatwise('suggestions/list');
}

/** Fresh state for a test that needs the entry in its seed shape: no entry, seed areas, then a new entry (all areas). */
export async function freshEntry(ha: HaApi, importAreas: readonly string[] = ROOM_NAMES): Promise<void> {
  await removeHeatwiseEntry(ha);
  await restoreSeedAreas(ha);
  await addHeatwiseEntry(ha, importAreas);
}

/** The entity id of a Heatwise entity, resolved through the entity registry by unique_id (never built from names, NFR-103). */
export async function entityIdOf(ha: HaApi, domain: string, uniqueId: string): Promise<string> {
  const reg = await ha.ws.send<{ entity_id: string; platform: string; unique_id: string }[]>('config/entity_registry/list');
  const hit = reg.find((e) => e.platform === 'heatwise' && e.entity_id.startsWith(`${domain}.`) && e.unique_id === uniqueId);
  if (!hit) throw new Error(`no heatwise ${domain} entity with unique_id ${uniqueId}`);
  return hit.entity_id;
}
