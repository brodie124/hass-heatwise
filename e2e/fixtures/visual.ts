/**
 * Fixtures of the visual-baseline group (e2e/tests/visual, package p9). Extends the a11y fixtures (and through them the core,
 * auth/connection, settings and home-room ones); never edits them.
 *
 *   flatWeek    (worker, auto)  every room's schedule is ONE block all day (20 °C) for the whole visual run, put back at the end:
 *                               the target, "until 22:30, then 17°" texts and the current block therefore do not depend on the
 *                               time of day the suite runs. The schedule editor tests set their own week (`look.week`).
 *   look        (test)          deterministic state and pictures: fixed simulated temperatures, fixed browser clock, masks and the
 *                               `snap` / `snapElement` wrappers over `toHaveScreenshot`.
 *   shotPage    (test)          `(role) => Page`: a signed-in page whose clock (Date.now / new Date) is fixed.
 *
 * What drifts and how it is made stable (docs: e2e/README.md § Visual baselines):
 *   - clocks and weekday: `page.clock.setFixedTime` (timers keep running, only Date.now/new Date are fixed);
 *   - time of day on the server: the flat schedule above;
 *   - simulated temperatures and humidity: fixed through `ha.rest` (input_numbers), valves through the thermostat;
 *   - times and "x min left" derived from the SERVER's clock (an override or boost end): masked;
 *   - animations: `toHaveScreenshot` runs with `animations: 'disabled'` (infinite CSS animations are reset to their first
 *     frame); the pending pulse is also shot with `reducedMotion: 'reduce'` where the issue asks for that variant.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { test as base } from './a11y';
import type { HaApi } from './options';
import { LOUNGE_HUMIDITY_INPUT, THERMOSTATS, type RoomName } from '../lib/sim-data';
import { DAYS, FLAT_DAY, STANDARD_DAY, week, type Block, type Days } from './schedule';
import type { Role } from '../lib/instance';

/** A Wednesday, 12:00 in Europe/London (UTC in January): the editor's "today" and "now". */
export const FIXED_NOW = new Date('2026-01-14T12:00:00Z');

/** Room temperatures of the neutral home: above the 20 °C target, so nothing heats. */
export const NEUTRAL_TEMPERATURES: Record<RoomName, number> = { Lounge: 20.5, Study: 21, Bathroom: 21.5 };
export const LOUNGE_HUMIDITY = 45;

/** `now`: another fixed browser time, for texts derived from a server timestamp (see Look.nowFor). */
export type ShotPage = (role?: Role, options?: { now?: Date }) => Promise<Page>;

export interface SnapOptions {
  /** Locators drawn over with a flat colour (anything derived from the server's clock). */
  mask?: Locator[];
  /** The whole scrolling page instead of the viewport (long settings pages). */
  full?: boolean;
}

export class Look {
  private readonly _changedWeeks = new Set<string>();

  constructor(private readonly _ha: HaApi) {}

  /** The neutral home: every room comfortable, fixed temperatures and humidity. */
  async neutral(): Promise<void> {
    for (const name of Object.keys(NEUTRAL_TEMPERATURES) as RoomName[]) {
      for (const zone of zonesOf(name)) await this._ha.rest.setInputNumber(zone.temp, NEUTRAL_TEMPERATURES[name]);
    }
    await this._ha.rest.setInputNumber(LOUNGE_HUMIDITY_INPUT, LOUNGE_HUMIDITY);
  }

  /**
   * The browser time at which an override or boost that ends at `endsAt` (server clock) has exactly `minutesLeft` minutes left:
   * the "28 min left" text is then the same in every run (the absolute end time of day is not, so keep it out of the picture).
   */
  nowFor(endsAt: string, minutesLeft: number): Date {
    return new Date(new Date(endsAt).getTime() - minutesLeft * 60_000);
  }

  /** A week of the given day shape for one room; the fixture puts the flat all-day week back after the test (`restoreWeeks`). */
  async setWeek(roomId: string, day: Block[]): Promise<void> {
    this._changedWeeks.add(roomId);
    await this._ha.ws.heatwise('schedules/set', { room_id: roomId, days: week(day) });
  }

  /** The five-block week the schedule editor tests use (night 17, morning 21, day 17, evening 21, night 17). */
  async standardWeek(roomId: string): Promise<void> {
    await this.setWeek(roomId, STANDARD_DAY);
  }

  /** Back to the flat all-day week for every room this test gave another week (so no picture depends on an earlier test). */
  async restoreWeeks(): Promise<void> {
    for (const roomId of this._changedWeeks) await this._ha.ws.heatwise('schedules/set', { room_id: roomId, days: week(FLAT_DAY) });
    this._changedWeeks.clear();
  }

  /** The picture of a screen. Waits for webfonts, moves the pointer away and lets Playwright wait for two equal frames. */
  async snap(page: Page, name: string, options: SnapOptions = {}): Promise<void> {
    await settle(page);
    await expect(page).toHaveScreenshot(`${name}.png`, {
      fullPage: options.full ?? false,
      mask: options.mask ?? [],
      maskColor: '#ff00ff',
    });
  }

  /** The picture of one element (a dialog, a banner, a tile). */
  async snapElement(page: Page, locator: Locator, name: string, options: SnapOptions = {}): Promise<void> {
    await settle(page);
    await expect(locator).toHaveScreenshot(`${name}.png`, { mask: options.mask ?? [], maskColor: '#ff00ff' });
  }
}

function zonesOf(name: RoomName): readonly { temp: string }[] {
  switch (name) {
    case 'Lounge':
      return [THERMOSTATS.loungeLeft, THERMOSTATS.loungeRight];
    case 'Study':
      return [THERMOSTATS.study];
    case 'Bathroom':
      return [THERMOSTATS.bathroom];
  }
}

/** Fonts loaded, the pointer parked in a corner (no hover state), and the main region no longer busy. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  // The About section prints the Home Assistant URL, which carries this instance's port (8124, 8125, ...): written as the first instance's so
  // that every instance renders the same picture. Same glyph widths, no other change.
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.textContent !== null && /localhost:\d{4}/.test(node.textContent)) {
        node.textContent = node.textContent.replace(/localhost:\d{4}/g, 'localhost:8124');
      }
    }
  });
  await page.mouse.move(0, 0);
}

interface VisualFixtures {
  look: Look;
  shotPage: ShotPage;
}

interface VisualWorkerFixtures {
  flatWeek: void;
}

export const test = base.extend<VisualFixtures, VisualWorkerFixtures>({
  flatWeek: [
    async ({ env }, use) => {
      const session = await env.session('admin');
      const original = new Map<string, Days>();
      try {
        const { rooms } = await session.ws.heatwise<{ rooms: { id: string }[] }>('rooms/list');
        for (const room of rooms) {
          const { schedule } = await session.ws.heatwise<{ schedule: { days: Days } }>('schedules/get', { room_id: room.id });
          original.set(room.id, schedule.days);
          await session.ws.heatwise('schedules/set', { room_id: room.id, days: week(FLAT_DAY) });
        }
        await use();
      } finally {
        for (const [roomId, days] of original) await session.ws.heatwise('schedules/set', { room_id: roomId, days });
        session.close();
      }
    },
    { scope: 'worker', auto: true },
  ],

  look: async ({ ha, scene, flatWeek: _flatWeek }, use) => {
    void _flatWeek;
    const look = new Look(ha);
    // Every visual test leaves the home at the baseline (World.reset) because the fixed temperatures are changes too.
    scene.touch();
    await look.neutral();
    await use(look);
    await look.restoreWeeks();
  },

  shotPage: async ({ signInAs }, use) => {
    await use(async (role = 'admin', options = {}) => {
      const page = await signInAs(role);
      await page.clock.setFixedTime(options.now ?? FIXED_NOW);
      return page;
    });
  },
});

export { expect } from './a11y';
export { DAYS };
