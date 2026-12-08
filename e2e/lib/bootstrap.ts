/**
 * Scripted bootstrap of a fresh Home Assistant (no human steps). Every HA API used here was checked
 * against the HA 2026.11.2 core source in the image:
 *
 *  - Onboarding REST (components/onboarding/views.py): GET /api/onboarding; POST /api/onboarding/users
 *    {name, username, password, client_id, language} -> {auth_code}; POST /auth/token; then, with the
 *    bearer token, POST /api/onboarding/core_config, /integration {client_id, redirect_uri}, /analytics.
 *  - WebSocket (components/config/*): config/auth/create, config/auth_provider/homeassistant/create,
 *    config/area_registry/create, config/entity_registry/update.
 *  - Config flow REST (components/config/config_entries.py): POST /api/config/config_entries/flow
 *    {handler}, then POST /api/config/config_entries/flow/<flow_id>.
 */
import { exchangeCode } from './ha-auth';
import { HaEnv, waitUntil, type HaSession } from './ha-env';
import { HaRest } from './ha-rest';
import { HaWs } from './ha-ws';
import { loadCredentials, type Instance } from './instance';
import {
  ALL_CLIMATES,
  AREAS,
  LOUNGE_HUMIDITY_SENSOR,
  LOUNGE_WINDOW_SENSOR,
  NO_AREA_CLIMATES,
  APPROACH_ZONE,
  PERSONS,
  TRACKER_ATTRS,
  TRACKER_STATE,
  ROOM_NAMES,
  SEED,
  SEED_SETTLE_S,
  THERMOSTATS,
  TADO_ROOM,
} from './sim-data';

type Log = (message: string) => void;

interface OnboardingStep {
  step: string;
  done: boolean;
}

async function postJson<T>(url: string, body: unknown, token?: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${new URL(url).pathname} failed with HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** Completes HA onboarding with the admin credentials; returns an access token of that user. */
async function onboard(inst: Instance, log: Log): Promise<string> {
  const admin = loadCredentials(inst).admin;
  const status = await (await fetch(`${inst.origin}/api/onboarding`)).json() as OnboardingStep[];
  const done = new Set(status.filter((s) => s.done).map((s) => s.step));
  if (done.has('user')) throw new Error('HA is already onboarded: bootstrap needs a fresh config (run env:up, not env:up on a used folder)');
  const clientId = `${inst.origin}/`;
  log('onboarding: creating the admin user');
  const { auth_code } = await postJson<{ auth_code: string }>(`${inst.origin}/api/onboarding/users`, {
    name: 'E2E Admin',
    username: admin.username,
    password: admin.password,
    client_id: clientId,
    language: 'en',
  });
  const tokens = await exchangeCode(inst.origin, clientId, auth_code);
  const bearer = tokens.access_token;
  await postJson(`${inst.origin}/api/onboarding/core_config`, {}, bearer);
  await postJson(`${inst.origin}/api/onboarding/analytics`, {}, bearer);
  await postJson(`${inst.origin}/api/onboarding/integration`, { client_id: clientId, redirect_uri: `${clientId}?auth_callback=1` }, bearer);
  const after = await (await fetch(`${inst.origin}/api/onboarding`)).json() as OnboardingStep[];
  if (!after.every((s) => s.done)) throw new Error('onboarding did not complete all steps');
  return bearer;
}

async function createUsers(ws: HaWs, inst: Instance, log: Log): Promise<void> {
  const creds = loadCredentials(inst);
  log('creating the non-admin and the read-only user');
  const user = await ws.createUser('E2E User', 'system-users');
  await ws.setUserPassword(user, creds.user.username, creds.user.password);
  const ro = await ws.createUser('E2E Read-only', 'system-read-only');
  await ws.setUserPassword(ro, creds.readonly.username, creds.readonly.password);
}

async function waitForSimulatedHome(rest: HaRest): Promise<void> {
  const needed = [
    ...ALL_CLIMATES,
    ...Object.values(THERMOSTATS).map((t) => t.sensor),
    LOUNGE_HUMIDITY_SENSOR,
    LOUNGE_WINDOW_SENSOR,
    APPROACH_ZONE.entityId,
    ...Object.values(PERSONS).map((p) => p.person),
  ];
  await waitUntil('the simulated thermostats and sensors', async () => {
    const states = new Map((await rest.states()).map((s) => [s.entity_id, s.state]));
    const missing = needed.filter((id) => !states.has(id) || states.get(id) === 'unavailable');
    return missing.length === 0 ? true : false;
  }, 120_000, 1000);
}

/** Gives every thermostat its seed target (the template deliberately has none, see its header). */
async function seedTargets(rest: HaRest, log: Log): Promise<void> {
  log('setting the seed targets of the thermostats');
  for (const [entityId, temperature] of Object.entries(SEED.targets)) {
    await rest.setClimateTarget(entityId, temperature);
  }
}

/** Both persons start at home (their device trackers are written through REST; the person follows). */
async function seedPersons(rest: HaRest, log: Log): Promise<void> {
  log('placing the two persons at home');
  for (const p of Object.values(PERSONS)) await rest.setEntityState(p.tracker, TRACKER_STATE.home, TRACKER_ATTRS.home);
}

async function createAreas(ws: HaWs, log: Log): Promise<void> {
  log('creating areas and assigning entities');
  for (const [name, entities] of Object.entries(AREAS)) {
    const areaId = await ws.createArea(name);
    for (const entityId of entities) await ws.assignArea(entityId, areaId);
  }
}

async function addHeatwiseEntry(inst: Instance, bearer: string, ws: HaWs, log: Log): Promise<void> {
  log('adding the Heatwise config entry (user step, import_areas step)');
  const base = `${inst.origin}/api/config/config_entries/flow`;
  const areas = await ws.send<{ area_id: string; name: string }[]>('config/area_registry/list');
  const importIds = areas.filter((a) => ROOM_NAMES.includes(a.name as (typeof ROOM_NAMES)[number])).map((a) => a.area_id);

  let step = await postJson<{ flow_id: string; type: string; step_id?: string }>(base, { handler: 'heatwise' }, bearer);
  if (step.type !== 'form' || step.step_id !== 'user') throw new Error(`unexpected first config flow step: ${step.type}/${step.step_id}`);
  step = await postJson(`${base}/${step.flow_id}`, {}, bearer);
  if (step.type === 'form' && step.step_id === 'import_areas') {
    step = await postJson(`${base}/${step.flow_id}`, { import_area_ids: importIds }, bearer);
  }
  if (step.type !== 'create_entry') throw new Error(`config flow ended with ${step.type}, not create_entry`);
}

/** Heatwise-side seed: the Bathroom zone gets the tado_homekit profile (docs/04 rooms map, zones[].profile). */
async function configureHeatwise(ws: HaWs, log: Log): Promise<void> {
  const { rooms } = await ws.heatwise<{ rooms: { id?: string; room_id?: string; name: string; zones: { entity_id: string; profile: string }[] }[] }>('rooms/list');
  const names = rooms.map((r) => r.name).sort();
  const expected = [...ROOM_NAMES].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error(`expected imported rooms ${expected.join(', ')} but found ${names.join(', ')}`);
  }
  log(`shortening detection.settle_s to ${SEED_SETTLE_S} s (documented minimum; see lib/sim-data.ts)`);
  await ws.heatwise('settings/set', { detection: { settle_s: SEED_SETTLE_S } });
  const tado = rooms.find((r) => r.name === TADO_ROOM)!;
  const roomId = (tado.id ?? tado.room_id)!;
  log(`setting the zone profile of room "${TADO_ROOM}" to tado_homekit`);
  await ws.heatwise('rooms/update', {
    room_id: roomId,
    zones: tado.zones.map((z) => ({ entity_id: z.entity_id, profile: 'tado_homekit' })),
  });
  const { rooms: after } = await ws.heatwise<{ rooms: { name: string; zones: { profile: string }[] }[] }>('rooms/list');
  if (!after.find((r) => r.name === TADO_ROOM)?.zones.every((z) => z.profile === 'tado_homekit')) {
    throw new Error('the Bathroom zone did not get the tado_homekit profile');
  }
}

async function verifySeed(session: HaSession, log: Log): Promise<void> {
  const { rooms } = await session.ws.heatwise<{ rooms: { name: string; zones: unknown[] }[] }>('rooms/list');
  const lounge = rooms.find((r) => r.name === 'Lounge');
  if (!lounge || lounge.zones.length !== 2) throw new Error('the Lounge room must be a two-zone room');
  await waitUntil('new-thermostat suggestions for the thermostats without an area', async () => {
    const res = await session.ws.heatwise<{ pending: { entity_id?: string; zones?: { entity_id: string }[] }[] }>('suggestions/list');
    const text = JSON.stringify(res.pending);
    return NO_AREA_CLIMATES.every((c) => text.includes(c));
  }, 60_000, 1000);
  log('seed verified: 3 rooms (Lounge has 2 zones, Bathroom is tado_homekit), 2 pending new-thermostat suggestions');
}

/** Everything between "container is up" and "snapshot": returns nothing; throws on any problem. */
export async function bootstrapHa(inst: Instance, log: Log): Promise<void> {
  const env = new HaEnv(inst);
  await env.waitForHttp();
  const bearer = await onboard(inst, log);
  const ws = await HaWs.connect(inst.origin, bearer);
  try {
    await createUsers(ws, inst, log);
    const rest = new HaRest(inst.origin, bearer);
    await waitForSimulatedHome(rest);
    await seedTargets(rest, log);
    await seedPersons(rest, log);
    await createAreas(ws, log);
    await addHeatwiseEntry(inst, bearer, ws, log);
  } finally {
    ws.close();
  }
  await env.waitReady();
  const admin = await env.session('admin');
  try {
    await configureHeatwise(admin.ws, log);
    await verifySeed(admin, log);
  } finally {
    admin.close();
  }
}
