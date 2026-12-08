/**
 * Fixtures of the presence (geofencing) group (package p5, ADR-021).
 *
 * Builds on the settings group's `world` (it restores settings and room fields after each test) and adds
 * `presence`: moves the two seed persons by writing their device trackers through REST, configures the
 * participants through `heatwise/settings/set`, reads the live global state, and after each test puts the
 * persons home, the house mode on Home and the participants back to none.
 */
import { test as base } from './settings-rooms-backup';
import { waitUntil } from '../lib/ha-env';
import type { HaApi } from './options';
import { APPROACH_ZONE, PERSONS, TRACKER_ATTRS, TRACKER_STATE, type PersonKey, type Whereabouts } from '../lib/sim-data';

export { expect } from './settings-rooms-backup';

export interface GlobalState {
  mode: 'home' | 'away' | 'off';
  mode_source: string;
  house_presence: 'home' | 'arriving' | 'away' | 'unknown';
  reason_text_key: string | null;
  phones: { device_id: string; name: string; state?: string }[];
}

/** What a person entity reports for a whereabouts: the tracker state is copied (home / zone name / not_home). */
const PERSON_STATE: Record<Whereabouts, string> = TRACKER_STATE;

export class Presence {
  constructor(private readonly _ha: HaApi) {}

  /** Moves a person (tracker state through REST) and waits until the person entity follows. */
  async move(who: PersonKey, where: Whereabouts): Promise<void> {
    const p = PERSONS[who];
    await this._ha.rest.setEntityState(p.tracker, TRACKER_STATE[where], TRACKER_ATTRS[where]);
    await waitUntil(`${p.person} to be ${where}`, async () => (await this._ha.rest.state(p.person))?.state === PERSON_STATE[where], 20_000, 250);
    // The zone entity lists the persons inside it (what Heatwise reads for the approach zone).
    const inZone = where === 'near';
    await waitUntil(`${APPROACH_ZONE.entityId} persons for ${who}`, async () => {
      const persons = ((await this._ha.rest.state(APPROACH_ZONE.entityId))?.attributes['persons'] ?? []) as string[];
      return persons.includes(p.person) === inZone;
    }, 20_000, 250);
  }

  async moveAll(where: Whereabouts): Promise<void> {
    for (const who of Object.keys(PERSONS) as PersonKey[]) await this.move(who, where);
  }

  /** Configures presence through the same command the settings page uses. */
  async configure(participants: PersonKey[], extra: Record<string, unknown> = {}): Promise<void> {
    await this._ha.ws.heatwise('settings/set', {
      presence: { participants: participants.map((k) => PERSONS[k].person), approach_zone: APPROACH_ZONE.entityId, ...extra },
    });
  }

  async global(): Promise<GlobalState> {
    return (await this._ha.ws.heatwise<{ global: GlobalState }>('state/get')).global;
  }

  /** Waits for the server's live state to satisfy `check` (presence is event driven, not instant). */
  async waitFor(what: string, check: (g: GlobalState) => boolean): Promise<GlobalState> {
    return waitUntil(what, async () => {
      const g = await this.global();
      return check(g) ? g : false;
    }, 20_000, 250);
  }

  async reset(): Promise<void> {
    await this._ha.ws.heatwise('settings/set', { presence: { participants: [], approach_zone: null } });
    await this._ha.ws.heatwise('mode/set', { mode: 'home' });
    await this.moveAll('home');
  }
}

export const test = base.extend<{ presence: Presence }>({
  presence: async ({ ha, world: _world }, use) => {
    const presence = new Presence(ha);
    await presence.moveAll('home');
    await use(presence);
    await presence.reset();
  },
});
