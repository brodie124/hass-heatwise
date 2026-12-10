/*
 * Repeat type and Repeat groups (view-only; not part of the draft's dirty state or undo history).
 *
 * Public API
 *   RepeatType                       'all' (Same every day) | 'split' (Weekdays & weekend) | 'each' (Different each day).
 *   RepeatGroup                      { id, days }: the days edited together. 'all' = one group of 7, 'split' = weekdays
 *                                    (Mon-Fri) and weekend (Sat-Sun), 'each' = seven single-day groups.
 *   repeatGroups(type)               The groups of a type, in display order.
 *   groupIndexOf(type, day)          Index into repeatGroups(type) of the group holding `day` (picking a day / "today").
 *   deriveRepeat(days)               The type a loaded week starts in: all 7 equal -> 'all'; Mon-Fri equal and Sat = Sun ->
 *                                    'split'; otherwise 'each'.
 *   groupDiffers(days, group)        True when the group's days are not all equal ("These days currently differ").
 *   groupPeriods(days, group)        The periods the group shows: its FIRST day's (viewing never changes data).
 *   editGroup(days, group, change)   Runs a period operation on the first day and writes the result to every day of the
 *                                    group, as normalised blocks. Returns { days, index } or null when the operation is a
 *                                    no-op (also null when it would not change any day, so no undo step is recorded).
 *   writeGroup(days, group, periods) Writes periods to every day of the group (for callers that edit periods themselves).
 *
 * `days` is always the canonical `ScheduleDays` (blocks); other days are returned by reference.
 */
import { WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleDays } from '../../../core/api/models/config';
import { blocksEqual } from './day-ops';
import { PeriodEdit } from './period-ops';
import { Period, blocksToPeriods, periodsToBlocks } from './periods';

export type RepeatType = 'all' | 'split' | 'each';

export interface RepeatGroup {
  id: 'all' | 'weekdays' | 'weekend' | Weekday;
  days: readonly Weekday[];
}

const WEEKDAY_DAYS = WEEKDAYS.slice(0, 5);
const WEEKEND_DAYS = WEEKDAYS.slice(5);

export function repeatGroups(type: RepeatType): readonly RepeatGroup[] {
  switch (type) {
    case 'all':
      return [
        { id: 'all', days: WEEKDAYS },
      ];
    case 'split':
      return [
        { id: 'weekdays', days: WEEKDAY_DAYS },
        { id: 'weekend', days: WEEKEND_DAYS },
      ];
    case 'each':
      return WEEKDAYS.map(day => ({ id: day, days: [
        day,
      ] }));
  }
}

export function groupIndexOf(type: RepeatType, day: Weekday): number {
  const index = WEEKDAYS.indexOf(day);
  if (type === 'each')
    return index;

  return type === 'split' && index >= 5 ? 1 : 0;
}

function allEqual(days: ScheduleDays, group: readonly Weekday[]): boolean {
  return group.every(day => blocksEqual(days[day], days[group[0]]));
}

export function deriveRepeat(days: ScheduleDays): RepeatType {
  if (allEqual(days, WEEKDAYS))
    return 'all';

  return allEqual(days, WEEKDAY_DAYS) && allEqual(days, WEEKEND_DAYS) ? 'split' : 'each';
}

export function groupDiffers(days: ScheduleDays, group: RepeatGroup): boolean {
  return !allEqual(days, group.days);
}

export function groupPeriods(days: ScheduleDays, group: RepeatGroup): Period[] {
  return blocksToPeriods(days[group.days[0]]);
}

export function writeGroup(days: ScheduleDays, group: RepeatGroup, periods: readonly Period[]): ScheduleDays {
  const next = { ...days };
  for (const day of group.days)
    next[day] = periodsToBlocks(periods);

  return next;
}

export function editGroup(
  days: ScheduleDays,
  group: RepeatGroup,
  change: (periods: readonly Period[]) => PeriodEdit | null,
): { days: ScheduleDays; index: number | null } | null {
  const edit = change(groupPeriods(days, group));
  if (edit === null)
    return null;

  const next = writeGroup(days, group, edit.periods);
  const changed = group.days.some(day => !blocksEqual(next[day], days[day]));
  return changed ? { days: next, index: edit.index } : null;
}
