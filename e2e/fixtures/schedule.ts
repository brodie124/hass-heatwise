/**
 * Fixtures of the S-03 schedule-editor group (extension pattern: extends the core, never edits it).
 *
 *   serverSchedule  the Study room's schedule as Home Assistant holds it: seed a known layout through the real
 *                   `heatwise/schedules/set` command before a test, read it back with `schedules/get` to assert a
 *                   save, and have the original restored afterwards (tests create/restore their own state).
 *   schedule        S-03 page object of an admin page for that room.
 *   openSchedule    (role?) => SchedulePage for another signed-in page (second tab, other user).
 */
import type { Page } from '@playwright/test';
import { test as base } from './index';
import type { Role } from '../lib/instance';
import { THERMOSTATS } from '../lib/sim-data';
import type { HaWs } from '../lib/ha-ws';
import { SchedulePage, type DayKey } from '../pages/schedule/schedule.page';

export type Target = number | 'off';
export interface Block {
  start: string;
  target: Target;
}
export type Days = Record<DayKey, Block[]>;
export interface ScheduleDto {
  room_id: string;
  kind: string;
  days: Days;
  revision: number;
  updated_by_user_id?: string | null;
}

export const DAYS: readonly DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEKDAYS: readonly DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
export const WEEKEND: readonly DayKey[] = ['sat', 'sun'];

/** Five blocks: night 17, morning 21, day 17, evening 21, night 17. */
export const STANDARD_DAY: Block[] = [
  { start: '00:00', target: 17 },
  { start: '06:30', target: 21 },
  { start: '08:00', target: 17 },
  { start: '17:00', target: 21 },
  { start: '22:30', target: 17 },
];

/** One block all day: the current block is the same whatever time the test runs. */
export const FLAT_DAY: Block[] = [{ start: '00:00', target: 20 }];

export function week(day: Block[], overrides: Partial<Days> = {}): Days {
  const days = {} as Days;
  for (const key of DAYS) days[key] = (overrides[key] ?? day).map((b) => ({ ...b }));
  return days;
}

/** Weekday key of today in Home Assistant's time zone (the editor's "now" is HA time, IR-16). */
export function today(timeZone: string, at: Date = new Date()): DayKey {
  const name = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(at).toLowerCase().slice(0, 3);
  return name as DayKey;
}

export const STUDY = { name: 'Study', climate: THERMOSTATS.study.climate } as const;

export class ServerSchedule {
  private _original: Days | null = null;

  constructor(
    private readonly _ws: HaWs,
    readonly roomId: string,
  ) {}

  /** The schedule as the integration stores it (`heatwise/schedules/get`). */
  async get(): Promise<ScheduleDto> {
    const { schedule } = await this._ws.heatwise<{ schedule: ScheduleDto }>('schedules/get', { room_id: this.roomId });
    return schedule;
  }

  /** Writes a whole week through the real command (an admin, no revision check). */
  async set(days: Days): Promise<ScheduleDto> {
    this._original ??= (await this.get()).days;
    const { schedule } = await this._ws.heatwise<{ schedule: ScheduleDto }>('schedules/set', { room_id: this.roomId, days });
    return schedule;
  }

  /** The room's live state from `heatwise/state/get` (effective and scheduled target, reason, override). */
  async state(): Promise<RoomStateDto> {
    const snapshot = await this._ws.heatwise<{ rooms: RoomStateDto[] }>('state/get');
    const room = snapshot.rooms.find((r) => r.room_id === this.roomId);
    if (room === undefined) throw new Error('The Study room is missing from the snapshot');
    return room;
  }

  async restore(): Promise<void> {
    if (this._original !== null) {
      await this._ws.heatwise('schedules/set', { room_id: this.roomId, days: this._original });
      this._original = null;
    }
  }
}

export interface RoomStateDto {
  room_id: string;
  effective_target: Target | null;
  scheduled_target: Target;
  reason: string;
  override: { source: string; target: Target; end_type: string } | null;
}

interface RoomDto {
  id: string;
  name: string;
}

export interface ScheduleFixtures {
  serverSchedule: ServerSchedule;
  schedule: SchedulePage;
  /** Another signed-in page on the same room's schedule (a second tab, or another user). */
  openSchedule: (role?: Role) => Promise<SchedulePage>;
}

export const test = base.extend<ScheduleFixtures>({
  serverSchedule: async ({ ha }, use) => {
    const { rooms } = await ha.ws.heatwise<{ rooms: RoomDto[] }>('rooms/list');
    const study = rooms.find((r) => r.name === STUDY.name);
    if (study === undefined) throw new Error('The seed has no Study room');
    const server = new ServerSchedule(ha.ws, study.id);
    await use(server);
    await server.restore();
  },

  schedule: async ({ adminPage, serverSchedule }, use) => {
    await use(new SchedulePage(adminPage, serverSchedule.roomId, STUDY.name));
  },

  openSchedule: async ({ signInAs, serverSchedule }, use) => {
    const open = async (role: Role = 'admin'): Promise<SchedulePage> => {
      const page: Page = await signInAs(role);
      return new SchedulePage(page, serverSchedule.roomId, STUDY.name);
    };
    await use(open);
  },
});

export { expect } from './index';
