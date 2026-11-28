/**
 * API-side helpers for the entities journeys: room lookup, entity ids through the registry (NFR-103), automation and
 * script management through HA's config API, waiting for the simulated thermostats, restoring the world.
 */
import { expect } from '@playwright/test';
import type { HaApi } from '../../fixtures/options';
import type { HaSession } from '../../lib/ha-env';
import { THERMOSTATS } from '../../lib/sim-data';
import { rooms, type RoomView } from './support';

export interface RegistryEntry {
  entity_id: string;
  platform: string;
  unique_id: string;
  disabled_by: string | null;
  device_id: string | null;
  translation_key?: string | null;
}

export async function heatwiseRegistry(ha: HaApi): Promise<RegistryEntry[]> {
  const all = await ha.ws.send<RegistryEntry[]>('config/entity_registry/list');
  return all.filter((e) => e.platform === 'heatwise');
}

export interface RoomEntities {
  room: RoomView;
  climate: string;
  temperature: string;
  target: string;
  heatingDemand: string;
  humidity: string;
  override: string;
  heating: string;
}

/** Resolves a room's entities by unique_id (room uuid, `<uuid>_temperature`, ...), never by name. */
export async function roomEntities(ha: HaApi, name: string): Promise<RoomEntities> {
  const room = (await rooms(ha)).find((r) => r.name === name);
  if (!room) throw new Error(`no room ${name}`);
  const reg = await heatwiseRegistry(ha);
  const find = (uid: string): string => {
    const hit = reg.find((e) => e.unique_id === uid);
    if (!hit) throw new Error(`no entity with unique_id ${uid}`);
    return hit.entity_id;
  };
  return {
    room,
    climate: find(room.id),
    temperature: find(`${room.id}_temperature`),
    target: find(`${room.id}_target`),
    heatingDemand: find(`${room.id}_heating_demand`),
    humidity: find(`${room.id}_humidity`),
    override: find(`${room.id}_override`),
    heating: find(`${room.id}_heating`),
  };
}

export async function globalModeEntity(ha: HaApi): Promise<string> {
  const hit = (await heatwiseRegistry(ha)).find((e) => e.entity_id.startsWith('select.'));
  if (!hit) throw new Error('no heatwise select entity');
  return hit.entity_id;
}

/** The room climate entity's state with its typed extras. */
export async function roomClimate(ha: HaApi, climate: string) {
  const s = await ha.rest.requireState(climate);
  const a = s.attributes as Record<string, unknown>;
  return {
    state: s.state,
    context: (s as unknown as { context: { user_id: string | null; parent_id: string | null } }).context,
    target: a['temperature'] as number | null,
    action: a['hvac_action'] as string,
    preset: a['preset_mode'] as string,
    reason: a['reason'] as string,
    overrideSource: a['override_source'] as string | null,
    overrideEndsAt: a['override_ends_at'] as string | null,
    scheduledTarget: a['scheduled_target'] as number | null,
    attributes: a,
  };
}

/** The thermostat zones of a room (the simulated generic_thermostat entities). */
export function zonesOf(room: RoomView): string[] {
  return room.zones.map((z) => z.entity_id);
}

export async function zoneTarget(ha: HaApi, zone: string): Promise<{ mode: string; target: number | null; userId: string | null }> {
  const s = await ha.rest.requireState(zone);
  return {
    mode: s.state,
    target: (s.attributes.temperature as number | null | undefined) ?? null,
    userId: (s as unknown as { context: { user_id: string | null } }).context.user_id,
  };
}

/** Waits until every zone shows `target` in heat mode (the write went through Heatwise's queue). */
export async function expectZonesAt(ha: HaApi, zones: string[], target: number): Promise<void> {
  for (const zone of zones) {
    await expect.poll(async () => zoneTarget(ha, zone), { message: `${zone} at ${target}`, timeout: 40_000 }).toMatchObject({ mode: 'heat', target });
  }
}

export async function expectZonesOff(ha: HaApi, zones: string[]): Promise<void> {
  for (const zone of zones) {
    await expect.poll(async () => (await zoneTarget(ha, zone)).mode, { message: `${zone} off`, timeout: 40_000 }).toBe('off');
  }
}

/** Puts Heatwise back: mode Home, every override resumed, zones following the schedule. */
export async function restoreFollowingSchedule(ha: HaApi): Promise<void> {
  const select = await globalModeEntity(ha);
  await ha.rest.callService('select', 'select_option', { entity_id: select, option: 'home' });
  await ha.ws.heatwise('overrides/resume_all');
  for (const r of await rooms(ha)) {
    const e = await roomEntities(ha, r.name);
    const c = await roomClimate(ha, e.climate);
    if (typeof c.scheduledTarget === 'number') await expectZonesAt(ha, zonesOf(r), c.scheduledTarget);
  }
}

/** HA's automation / script editor API (the same one the UI editors use). */
export async function createAutomation(ha: HaApi, id: string, config: Record<string, unknown>): Promise<void> {
  await ha.rest.request('POST', `/api/config/automation/config/${id}`, config);
}
export async function deleteAutomation(ha: HaApi, id: string): Promise<void> {
  await ha.rest.request('DELETE', `/api/config/automation/config/${id}`).catch(() => undefined);
}
export async function createScript(ha: HaApi, id: string, config: Record<string, unknown>): Promise<void> {
  await ha.rest.request('POST', `/api/config/script/config/${id}`, config);
}
export async function deleteScript(ha: HaApi, id: string): Promise<void> {
  await ha.rest.request('DELETE', `/api/config/script/config/${id}`).catch(() => undefined);
}

/** A service call as another role, returning the HTTP status instead of throwing. */
export async function callServiceStatus(session: HaSession, domain: string, service: string, data: Record<string, unknown>): Promise<number> {
  try {
    await session.rest.callService(domain, service, data);
    return 200;
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (typeof status === 'number') return status;
    throw e;
  }
}

export const ALL_ZONES = [THERMOSTATS.loungeLeft, THERMOSTATS.loungeRight, THERMOSTATS.study, THERMOSTATS.bathroom].map((t) => t.climate);
