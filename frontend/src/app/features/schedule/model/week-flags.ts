/*
 * "This week" row flags of the redesigned Schedule screen.
 *
 * Public API
 *   weekFlags(days, type)   For each weekday: { noHeating, differs }.
 *                           noHeating: the day has no heating periods (all Off).
 *                           differs:   Repeat is not 'each' and the day no longer matches the FIRST day of its group.
 *   weekBands(days)         The temperature bands in use anywhere in the week (for the legend), in band order.
 */
import { WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleDays } from '../../../core/api/models/config';
import { blocksEqual } from './day-ops';
import { RepeatType, groupIndexOf, repeatGroups } from './repeat';
import { TemperatureBand, blocksToPeriods, temperatureBand } from './periods';

export interface DayFlags {
  noHeating: boolean;
  differs: boolean;
}

export function weekFlags(days: ScheduleDays, type: RepeatType): Record<Weekday, DayFlags> {
  const groups = repeatGroups(type);
  const flags = {} as Record<Weekday, DayFlags>;
  for (const day of WEEKDAYS) {
    const first = groups[groupIndexOf(type, day)].days[0];
    flags[day] = {
      noHeating: blocksToPeriods(days[day]).length === 0,
      differs: type !== 'each' && !blocksEqual(days[day], days[first]),
    };
  }

  return flags;
}

const BAND_ORDER: readonly TemperatureBand[] = [
  'frost',
  'eco',
  'comfort',
  'warm',
];

export function weekBands(days: ScheduleDays): TemperatureBand[] {
  const used = new Set<TemperatureBand>();
  for (const day of WEEKDAYS) {
    for (const period of blocksToPeriods(days[day]))
      used.add(temperatureBand(period.target));
  }

  return BAND_ORDER.filter(band => used.has(band));
}
