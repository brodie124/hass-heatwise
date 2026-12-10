/*
 * Period model of the redesigned Schedule screen (pure TypeScript, no Angular, no UI).
 *
 * The backend stores per-day contiguous BLOCKS (`{start, target | 'off', respect_presence?}`, each running until the
 * next block starts). The redesigned screen shows heating PERIODS and treats Off as the gap between them. This module
 * is the mapping between the two, plus small read helpers. Periods are never stored: the canonical state of the
 * editor stays `ScheduleDays` (blocks), and every edit converts the day to periods, edits, and converts back.
 *
 * Public API
 *   Period                      { start, end, target, respectPresence }; minutes since midnight, end is exclusive (<= 1440).
 *   PERIOD_DAY_END              1440 (24:00).
 *   blocksToPeriods(blocks)     Drops 'off' blocks; each remaining block is one period ending where the next block
 *                               starts (24:00 for the last). Neighbouring heating blocks stay separate periods.
 *   periodsToBlocks(periods)    Inserts an 'off' block at 00:00 when the first period starts later, and at every period
 *                               end that is not directly followed by another period. `respect_presence` is omitted when
 *                               true. An empty day is `[{start:'00:00', target:'off'}]`.
 *                               blocks -> periods -> blocks is the identity for normalised data.
 *   normaliseBlocks(blocks)     periodsToBlocks(blocksToPeriods(blocks)).
 *   resolveDaysInput(input)     Expands the `copy:<day>` shorthand of `ScheduleDaysInput` into real blocks.
 *   periodGaps(periods)         The Off ranges `{start, end}` between/around periods (what the bar draws as gaps).
 *   periodsEqual(a, b)          Structural equality (presence compared as a boolean).
 *   totalMinutes(periods)       Heating minutes of the day.
 *   formatDuration(minutes)     "14 h 30 min", "2 h", "45 min".
 *   formatHeatingTotal(periods) formatDuration of the total, or "Off all day" for an empty day.
 *   formatTime(minutes)         "07:30" (24:00 allowed, unlike the wire format).
 *   temperatureBand(target)     'frost' (<=12) | 'eco' (<=18) | 'comfort' (<22) | 'warm' (>=22) | 'off'.
 *   clampPeriodTarget(target)   Rounds to 0.5 and clamps to TARGET_MIN..TARGET_MAX (5..25).
 *
 * Strings: the only English here is the unit text of the two duration formatters ("h", "min", "Off all day"), because a
 * formatter is the natural place for it; everything else returns data/enums.
 */
import { Weekday } from '../../../core/api/models/common';
import { ScheduleBlock, ScheduleDays, ScheduleDaysInput } from '../../../core/api/models/config';
import { WEEKDAYS } from '../../../core/api/models/common';
import { DAY_MINUTES, TARGET_STEP, clamp, parseTime, toWireTime } from './time';

export const PERIOD_DAY_END = DAY_MINUTES;
export const TARGET_MIN = 5;
export const TARGET_MAX = 25;
// The target a new period starts with (README: "2 h at 19°").
export const DEFAULT_PERIOD_TARGET = 19;

export interface Period {
  // Minutes since midnight, on the 15-minute grid for edited data.
  start: number;
  // Minutes since midnight; 1440 = 24:00. Always > start.
  end: number;
  // Heating periods are never Off; Off is the gap between periods.
  target: number;
  // False = heats to its target even while the house is Away ("Only when someone's home" is on when this is true).
  respectPresence: boolean;
}

export interface MinuteRange {
  start: number;
  end: number;
}

export type TemperatureBand = 'frost' | 'eco' | 'comfort' | 'warm' | 'off';

export function blocksToPeriods(blocks: readonly ScheduleBlock[]): Period[] {
  const timed = blocks
    .map(block => ({ block, start: parseTime(block.start) }))
    .filter(entry => !Number.isNaN(entry.start))
    .sort((a, b) => a.start - b.start);

  const periods: Period[] = [];
  timed.forEach((entry, i) => {
    const end = i + 1 < timed.length ? timed[i + 1].start : PERIOD_DAY_END;
    if (entry.block.target === 'off' || end <= entry.start)
      return;

    periods.push({
      start: entry.start,
      end,
      target: entry.block.target,
      respectPresence: entry.block.respect_presence !== false,
    });
  });

  return periods;
}

export function periodsToBlocks(periods: readonly Period[]): ScheduleBlock[] {
  const sorted = [
    ...periods,
  ].sort((a, b) => a.start - b.start);
  if (sorted.length === 0)
    return [
      { start: '00:00', target: 'off' },
    ];

  const blocks: ScheduleBlock[] = [];
  if (sorted[0].start > 0)
    blocks.push({ start: '00:00', target: 'off' });

  sorted.forEach((period, i) => {
    blocks.push({
      start: toWireTime(period.start),
      target: period.target,
      ...(period.respectPresence ? {} : { respect_presence: false }),
    });
    const following = sorted[i + 1];
    if (period.end < PERIOD_DAY_END && (following === undefined || following.start > period.end))
      blocks.push({ start: toWireTime(period.end), target: 'off' });
  });

  return blocks;
}

export function normaliseBlocks(blocks: readonly ScheduleBlock[]): ScheduleBlock[] {
  return periodsToBlocks(blocksToPeriods(blocks));
}

// `schedules/set` accepts "copy:<day>" for a day; resolves in weekday order (a copy of an earlier-resolved day works; a copy of itself or of a later copy becomes an empty
// day) so the editor can always work on real blocks.
export function resolveDaysInput(input: ScheduleDaysInput): ScheduleDays {
  const resolved = {} as ScheduleDays;
  for (const day of WEEKDAYS) {
    const value = input[day];
    if (typeof value !== 'string')
      resolved[day] = value.map(block => ({ ...block }));
  }

  for (const day of WEEKDAYS) {
    const value = input[day];
    if (typeof value === 'string') {
      const source = value.slice('copy:'.length) as Weekday;
      const sourceBlocks = resolved[source] as ScheduleBlock[] | undefined;
      resolved[day] = (sourceBlocks ?? [
        { start: '00:00', target: 'off' },
      ]).map(block => ({ ...block }));
    }
  }

  return resolved;
}

export function periodGaps(periods: readonly Period[]): MinuteRange[] {
  const gaps: MinuteRange[] = [];
  let cursor = 0;
  for (const period of [
    ...periods,
  ].sort((a, b) => a.start - b.start)) {
    if (period.start > cursor)
      gaps.push({ start: cursor, end: period.start });

    cursor = period.end;
  }

  if (cursor < PERIOD_DAY_END)
    gaps.push({ start: cursor, end: PERIOD_DAY_END });

  return gaps;
}

export function periodsEqual(a: readonly Period[], b: readonly Period[]): boolean {
  return (
    a.length === b.length
    && a.every(
      (period, i) =>
        period.start === b[i].start
        && period.end === b[i].end
        && period.target === b[i].target
        && period.respectPresence === b[i].respectPresence,
    )
  );
}

export function totalMinutes(periods: readonly Period[]): number {
  return periods.reduce((sum, period) => sum + period.end - period.start, 0);
}

// "14 h 30 min", "2 h", "45 min" (0 gives "0 min").
export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0 && rest === 0)
    return '0 min';

  return [
    hours > 0 ? `${hours} h` : '',
    rest > 0 ? `${rest} min` : '',
  ].filter(part => part !== '').join(' ');
}

export function formatHeatingTotal(periods: readonly Period[]): string {
  return periods.length === 0 ? 'Off all day' : formatDuration(totalMinutes(periods));
}

// "07:30"; accepts 1440 and gives "24:00".
export function formatTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// README: Frost <= 12, Eco 12.5-18, Comfort 18.5-21.5, Warm >= 22 (the prototype's boundaries, for any value).
export function temperatureBand(target: number | 'off'): TemperatureBand {
  if (target === 'off')
    return 'off';

  if (target <= 12)
    return 'frost';

  if (target <= 18)
    return 'eco';

  return target < 22 ? 'comfort' : 'warm';
}

export function clampPeriodTarget(target: number): number {
  return clamp(Math.round(target / TARGET_STEP) * TARGET_STEP, TARGET_MIN, TARGET_MAX);
}
