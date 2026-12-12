import { Connection } from 'home-assistant-js-websocket';
import { StorageLike, readItem, writeItem } from '../platform/safe-storage';

// Heatwise was loaded in this browser at least once (written when the version handshake succeeds).
export const SEEN_LOADED_KEY = 'hw.heatwise-seen-loaded';
// How long "we have seen Heatwise before" alone keeps the calm Starting screen after it became unavailable.
export const STARTING_GRACE_MS = 120_000;
// Retry cadence while Starting (NOT_SET_UP_RETRY_MS applies to the real not-set-up screen).
export const STARTING_RETRY_MS = 2_500;

// Config entry states that mean "Home Assistant is on its way to loading this entry".
const LOADING_ENTRY_STATES: ReadonlySet<string> = new Set([
  'not_loaded',
  'setup_in_progress',
  'setup_retry',
]);

export function markSeenLoaded(store: StorageLike | null, now: number): void {
  writeItem(store, SEEN_LOADED_KEY, String(now));
}

// The flag holds the time Heatwise last answered; older than SEEN_LOADED_MAX_AGE_MS it no longer counts.
export const SEEN_LOADED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function hasSeenLoaded(store: StorageLike | null, now: number): boolean {
  const seenAt = Number(readItem(store, SEEN_LOADED_KEY));
  return Number.isFinite(seenAt) && seenAt > 0 && now - seenAt < SEEN_LOADED_MAX_AGE_MS;
}

interface HaConfig {
  state?: unknown;
  components?: unknown;
}

interface HaConfigEntry {
  state?: unknown;
  disabled_by?: unknown;
}

// A signal about Heatwise being on its way: true/false when known, null when HA could not tell us.
async function readHaConfigAsync(connection: Connection): Promise<HaConfig | null> {
  try {
    return await connection.sendMessagePromise<HaConfig>({ type: 'get_config' });
  } catch {
    return null;
  }
}

// `config_entries/get` is admin-only; null when unavailable or forbidden.
async function readEntriesAsync(connection: Connection): Promise<HaConfigEntry[] | null> {
  try {
    const entries = await connection.sendMessagePromise<unknown>({ type: 'config_entries/get', domain: 'heatwise' });
    return Array.isArray(entries) ? (entries as HaConfigEntry[]) : null;
  } catch {
    return null;
  }
}

export interface StartingInputs {
  connection: Connection;
  storage: StorageLike | null;
  // Time since Heatwise was first seen unavailable in this episode.
  unavailableForMs: number;
  now: number;
}

// Decides "starting" vs "not set up" for an unavailable Heatwise, from the strongest signal to the weakest:
//  1. get_config `state` (HA core: NOT_RUNNING / STARTING / RUNNING / STOPPING ...) is not RUNNING: no time limit;
//  2. HA is running: (admin) its config entry is being set up / not loaded yet, or loaded while `heatwise` is in
//     `components`; (non-admin, no entry access) `heatwise` in `components`; all only within the grace period; for an
//     admin no entry, or a disabled one, means really not set up;
//  3. memory: loaded in this browser within the last 7 days and still within the grace period.
export async function isHeatwiseStartingAsync(input: StartingInputs): Promise<boolean> {
  const config = await readHaConfigAsync(input.connection);
  if (typeof config?.state === 'string' && config.state !== 'RUNNING') {
    return true;
  }
  const withinGrace = input.unavailableForMs < STARTING_GRACE_MS;
  // An admin can read the config entry, which is the better signal: Home Assistant keeps `heatwise` in `components`
  // after its entry was disabled or unloaded, so `components` alone would show "starting" for a disabled entry.
  const entries = await readEntriesAsync(input.connection);
  if (entries !== null) {
    const live = entries.filter(entry => entry.disabled_by == null);
    if (live.length === 0) {
      return false;
    }
    if (live.some(entry => typeof entry.state === 'string' && LOADING_ENTRY_STATES.has(entry.state))) {
      return withinGrace;
    }
    // Loaded (or failed) entry: only the component list can still say "on its way".
    return withinGrace && Array.isArray(config?.components) && config.components.includes('heatwise')
      && live.every(entry => entry.state === 'loaded');
  }
  if (Array.isArray(config?.components) && config.components.includes('heatwise')) {
    return withinGrace;
  }
  return withinGrace && hasSeenLoaded(input.storage, input.now);
}
