/*
 * Period operations (pure, never mutating) for the redesigned Schedule screen. All times are minutes since midnight on
 * the 15-minute grid. Behaviour mirrors the `class Component` logic of docs/design/redesign/screens/ScheduleDifferentEachDay.html.
 *
 * Every operation on one day takes `periods: readonly Period[]` (sorted, non-overlapping) and returns a `PeriodEdit`
 * `{ periods, index }` (a new array; `index` = the period to select afterwards, or null for none), or `null` when the
 * request is not allowed or changes nothing (so callers can skip the history step). Use `editGroup` from `repeat.ts`
 * to run an operation on a Repeat group and write the result to every day of it.
 *
 * Public API
 *   addInLargestGap(periods)             "Add heating period": 2 h at 19° centred in the largest gap (first on a tie),
 *                                        start rounded up to 15 min; null when the largest gap is < 30 min.
 *   addAtTime(periods, minute)           Tap on a gap: 2 h at 19° centred on `minute`, fitted into that gap; null when
 *                                        `minute` is not in a gap or the gap is < 30 min.
 *   periodBounds(periods, i)             {startMin, startMax, endMin, endMax} the edges may take (slider / stepper range).
 *   moveStart(periods, i, minute)        Snaps to 15, clamps to the previous period's end (or 00:00) and end - 15.
 *   moveEnd(periods, i, minute)          Snaps to 15, clamps to start + 15 and the next period's start (or 24:00).
 *   setTarget(periods, i, target)        0.5 steps, 5..25 (clamped), never Off.
 *   stepTarget(periods, i, direction)    setTarget by one 0.5 step.
 *   setRespectPresence(periods, i, v)    v=true is "Only when someone's home" ON (the default; capped at the away temperature
 *                                        while Away); v=false heats to its target even when everyone's away.
 *   canSplit(periods, i)                 Period is >= 30 min (and the day stays within 24 blocks).
 *   defaultSplitAt(periods, i)           Midpoint rounded to 15 (null when not splittable).
 *   splitPoints(periods, i)              Every allowed split time (start+15 .. end-15, step 15).
 *   splitPeriod(periods, i, at?)         Both halves keep target and presence; the FIRST half is selected afterwards.
 *   mergeWithPrevious(periods, i)        Merged period spans previous.start..this.end and keeps THIS period's target and
 *   mergeWithNext(periods, i)            presence; index = the merged period. Null without that neighbour.
 *   mergedRange(periods, i, direction)   {start, end} for the sheet hint ("07:30 – 22:00"), null without a neighbour.
 *   deletePeriod(periods, i)             Removes the period (a gap remains); index null.
 *   copyDayToDays(days, from, to)        Replaces each target day's blocks with the source day's; same object when no
 *                                        change. Works on the whole week (blocks), as Copy is Each-day only.
 *   COPY_SHORTCUTS                       Weekdays / Weekend / All days for the copy sheet's pills.
 *   copyShortcutSelected(shortcut, chosen, source)  Whether the chosen set equals the shortcut minus the source day.
 *
 * `add*`, `split`, `move*` return null instead of building a day that would need more than 24
 * blocks (SCH-1): a move next to a touching period opens a gap, i.e. an extra 'off' block.
 *
 * New periods (add*) default to respectPresence = true ("Only when someone's home" ON), matching the backend default
 * of a missing `respect_presence`. This deliberately differs from the prototype, which creates new periods with h:false.
 */
import { WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleDays } from '../../../core/api/models/config';
import { copyDay } from './day-ops';
import {
  DEFAULT_PERIOD_TARGET,
  PERIOD_DAY_END,
  Period,
  clampPeriodTarget,
  periodGaps,
  periodsToBlocks,
} from './periods';
import { GRID_MINUTES, MAX_BLOCKS_PER_DAY, MIN_BLOCK_MINUTES, TARGET_STEP, clamp, snapToGrid } from './time';

export interface PeriodEdit {
  periods: readonly Period[];
  // Index of the period to select afterwards; null = none.
  index: number | null;
}

export interface PeriodBounds {
  startMin: number;
  startMax: number;
  endMin: number;
  endMax: number;
}

// The longest period a new add creates (2 h).
const NEW_PERIOD_MINUTES = 120;
// A gap must hold at least this much to take a new period.
const MIN_ADD_GAP = 30;

function inRange(periods: readonly Period[], index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < periods.length;
}

function fits(periods: readonly Period[]): boolean {
  return periodsToBlocks(periods).length <= MAX_BLOCKS_PER_DAY;
}

function insertSorted(periods: readonly Period[], added: Period): PeriodEdit | null {
  const next = [
    ...periods,
    added,
  ].sort((a, b) => a.start - b.start);
  return fits(next) ? { periods: next, index: next.indexOf(added) } : null;
}

function newPeriod(start: number, end: number): Period {
  return { start, end, target: DEFAULT_PERIOD_TARGET, respectPresence: true };
}

export function addInLargestGap(periods: readonly Period[]): PeriodEdit | null {
  let best = { start: 0, end: 0 };
  for (const gap of periodGaps(periods)) {
    if (gap.end - gap.start > best.end - best.start)
      best = gap;
  }

  const size = best.end - best.start;
  if (size < MIN_ADD_GAP)
    return null;

  const length = Math.min(NEW_PERIOD_MINUTES, size);
  const start = Math.ceil((best.start + (size - length) / 2) / GRID_MINUTES) * GRID_MINUTES;
  const end = Math.min(best.end, start + length);
  return end - start < MIN_BLOCK_MINUTES ? null : insertSorted(periods, newPeriod(start, end));
}

export function addAtTime(periods: readonly Period[], minute: number): PeriodEdit | null {
  const gap = periodGaps(periods).find(candidate => minute >= candidate.start && minute <= candidate.end);
  if (gap === undefined)
    return null;

  const length = Math.min(NEW_PERIOD_MINUTES, gap.end - gap.start);
  if (length < MIN_ADD_GAP)
    return null;

  const start = clamp(Math.round((minute - length / 2) / GRID_MINUTES) * GRID_MINUTES, gap.start, gap.end - length);
  return insertSorted(periods, newPeriod(start, start + length));
}

export function periodBounds(periods: readonly Period[], index: number): PeriodBounds | null {
  if (!inRange(periods, index))
    return null;

  const period = periods[index];
  return {
    startMin: index > 0 ? periods[index - 1].end : 0,
    startMax: period.end - MIN_BLOCK_MINUTES,
    endMin: period.start + MIN_BLOCK_MINUTES,
    endMax: index < periods.length - 1 ? periods[index + 1].start : PERIOD_DAY_END,
  };
}

// Moves and deletes can open a gap between touching periods, which adds an 'off' block. Refuse a result that would
// exceed 24 blocks, unless the day was already over the limit and the edit adds none.
function withinLimit(before: readonly Period[], after: readonly Period[]): boolean {
  const count = periodsToBlocks(after).length;
  return count <= MAX_BLOCKS_PER_DAY || count <= periodsToBlocks(before).length;
}

function replaceAt(periods: readonly Period[], index: number, change: Partial<Period>): PeriodEdit | null {
  const before = periods[index];
  const after = { ...before, ...change };
  if (
    after.start === before.start
    && after.end === before.end
    && after.target === before.target
    && after.respectPresence === before.respectPresence
  )
    return null;

  const next = periods.map((period, i) => (i === index ? after : period));
  return withinLimit(periods, next) ? { periods: next, index } : null;
}

export function moveStart(periods: readonly Period[], index: number, minute: number): PeriodEdit | null {
  const bounds = periodBounds(periods, index);
  return bounds === null
    ? null
    : replaceAt(periods, index, { start: clamp(snapToGrid(minute), bounds.startMin, bounds.startMax) });
}

export function moveEnd(periods: readonly Period[], index: number, minute: number): PeriodEdit | null {
  const bounds = periodBounds(periods, index);
  return bounds === null
    ? null
    : replaceAt(periods, index, { end: clamp(snapToGrid(minute), bounds.endMin, bounds.endMax) });
}

export function setTarget(periods: readonly Period[], index: number, target: number): PeriodEdit | null {
  return inRange(periods, index) ? replaceAt(periods, index, { target: clampPeriodTarget(target) }) : null;
}

export function stepTarget(periods: readonly Period[], index: number, direction: -1 | 1): PeriodEdit | null {
  return inRange(periods, index) ? setTarget(periods, index, periods[index].target + direction * TARGET_STEP) : null;
}

export function setRespectPresence(periods: readonly Period[], index: number, respect: boolean): PeriodEdit | null {
  return inRange(periods, index) ? replaceAt(periods, index, { respectPresence: respect }) : null;
}

export function canSplit(periods: readonly Period[], index: number): boolean {
  return (
    inRange(periods, index)
    && periods[index].end - periods[index].start >= 2 * MIN_BLOCK_MINUTES
    && periods.length < MAX_BLOCKS_PER_DAY
    && fits(splitUnchecked(periods, index, periods[index].start + MIN_BLOCK_MINUTES))
  );
}

export function splitPoints(periods: readonly Period[], index: number): number[] {
  if (!canSplit(periods, index))
    return [];

  const points: number[] = [];
  for (
    let at = periods[index].start + MIN_BLOCK_MINUTES;
    at <= periods[index].end - MIN_BLOCK_MINUTES;
    at += GRID_MINUTES
  )
    points.push(at);

  return points;
}

export function defaultSplitAt(periods: readonly Period[], index: number): number | null {
  const points = splitPoints(periods, index);
  if (points.length === 0)
    return null;

  const period = periods[index];
  return clamp(snapToGrid((period.start + period.end) / 2), points[0], points[points.length - 1]);
}

function splitUnchecked(periods: readonly Period[], index: number, at: number): Period[] {
  const period = periods[index];
  return [
    ...periods.slice(0, index),
    { ...period, end: at },
    { ...period, start: at },
    ...periods.slice(index + 1),
  ];
}

export function splitPeriod(periods: readonly Period[], index: number, at?: number): PeriodEdit | null {
  const when = at === undefined ? defaultSplitAt(periods, index) : snapToGrid(at);
  if (when === null || !splitPoints(periods, index).includes(when))
    return null;

  return { periods: splitUnchecked(periods, index, when), index };
}

export function mergedRange(
  periods: readonly Period[],
  index: number,
  direction: -1 | 1,
): { start: number; end: number } | null {
  const other = index + direction;
  if (!inRange(periods, index) || !inRange(periods, other))
    return null;

  return direction === -1
    ? { start: periods[other].start, end: periods[index].end }
    : { start: periods[index].start, end: periods[other].end };
}

function merge(periods: readonly Period[], index: number, direction: -1 | 1): PeriodEdit | null {
  const range = mergedRange(periods, index, direction);
  if (range === null)
    return null;

  const lower = direction === -1 ? index - 1 : index;
  const merged = { ...periods[index], ...range };
  return {
    periods: [
      ...periods.slice(0, lower),
      merged,
      ...periods.slice(lower + 2),
    ],
    index: lower,
  };
}

export function mergeWithPrevious(periods: readonly Period[], index: number): PeriodEdit | null {
  return merge(periods, index, -1);
}

export function mergeWithNext(periods: readonly Period[], index: number): PeriodEdit | null {
  return merge(periods, index, 1);
}

export function deletePeriod(periods: readonly Period[], index: number): PeriodEdit | null {
  if (!inRange(periods, index))
    return null;

  const next = periods.filter((_period, i) => i !== index);
  return withinLimit(periods, next) ? { periods: next, index: null } : null;
}

// Copy replaces each target day with the source day's blocks (no merge); see `copyDay` in day-ops.
export function copyDayToDays(days: ScheduleDays, from: Weekday, to: readonly Weekday[]): ScheduleDays {
  return copyDay(days, from, to);
}

export interface CopyShortcut {
  id: 'weekdays' | 'weekend' | 'all';
  days: readonly Weekday[];
}

export const COPY_SHORTCUTS: readonly CopyShortcut[] = [
  { id: 'weekdays', days: WEEKDAYS.slice(0, 5) },
  { id: 'weekend', days: WEEKDAYS.slice(5) },
  { id: 'all', days: WEEKDAYS },
];

export function copyShortcutSelected(shortcut: CopyShortcut, chosen: readonly Weekday[], source: Weekday): boolean {
  const want = shortcut.days.filter(day => day !== source);
  return want.length === chosen.length && want.every(day => chosen.includes(day));
}
