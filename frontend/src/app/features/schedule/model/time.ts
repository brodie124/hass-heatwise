import { WEEKDAYS, Weekday } from '../../../core/api/models/common';

// Schedule grid constants (04 § settings object: 15-minute grid; 09 SCH-4: minimum block length = one grid step).
export const GRID_MINUTES = 15;
export const DAY_MINUTES = 24 * 60;
export const MIN_BLOCK_MINUTES = GRID_MINUTES;
// 09 SCH-1: a day has 1 to 24 blocks. The editor stops offering splits at 24 so it cannot build an invalid day.
export const MAX_BLOCKS_PER_DAY = 24;
// IR-04: 0.5 degree step for every schedule target.
export const TARGET_STEP = 0.5;

export function snapToGrid(minutes: number): number {
  return Math.round(minutes / GRID_MINUTES) * GRID_MINUTES;
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

// "HH:MM" (wire format, HA local time) to minutes since midnight. Returns NaN for anything malformed.
export function parseTime(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (match === null)
    return Number.NaN;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours > 23 || minutes > 59 ? Number.NaN : hours * 60 + minutes;
}

// Minutes since midnight to the wire format "HH:MM" (a block start; 24:00 is never a start, 09 SCH-4).
export function toWireTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

// Monday = 0 ... Sunday = 6 (the order of WEEKDAYS).
export function weekdayIndex(day: Weekday): number {
  return WEEKDAYS.indexOf(day);
}

export function isWeekday(value: unknown): value is Weekday {
  return typeof value === 'string' && (WEEKDAYS as readonly string[]).includes(value);
}

// IR-17: the first day of the week follows the browser locale. `Intl.Locale#getWeekInfo()` (or the older
// `weekInfo` property) gives 1 = Monday ... 7 = Sunday; where the browser has neither, a short list of regions
// that start the week on Sunday or Saturday is used.
const SUNDAY_REGIONS = new Set([
  'US',
  'CA',
  'MX',
  'BR',
  'JP',
  'KR',
  'TW',
  'HK',
  'IN',
  'IL',
  'PH',
  'ZA',
  'AU',
  'AR',
  'CO',
  'PE',
  'VE',
  'SA',
  'TH',
]);
const SATURDAY_REGIONS = new Set([
  'AE',
  'AF',
  'BH',
  'DZ',
  'EG',
  'IQ',
  'IR',
  'JO',
  'KW',
  'LY',
  'OM',
  'QA',
  'SD',
  'SY',
]);

interface WeekInfoLocale {
  getWeekInfo?: () => { firstDay: number };
  weekInfo?: { firstDay: number };
}

export function firstWeekday(locale: string): Weekday {
  try {
    const intlLocale = new Intl.Locale(locale) as Intl.Locale & WeekInfoLocale;
    const info = typeof intlLocale.getWeekInfo === 'function' ? intlLocale.getWeekInfo() : intlLocale.weekInfo;
    if (info !== undefined && info.firstDay >= 1 && info.firstDay <= 7)
      return WEEKDAYS[info.firstDay - 1];

    const region = intlLocale.maximize().region ?? '';
    if (SATURDAY_REGIONS.has(region))
      return 'sat';

    return SUNDAY_REGIONS.has(region) ? 'sun' : 'mon';
  } catch {
    return 'mon';
  }
}

// The seven weekdays starting at `first` (S-03: "starting on the locale's first day of the week").
export function orderedWeekdays(first: Weekday): Weekday[] {
  const start = weekdayIndex(first);
  return WEEKDAYS.map((_day, i) => WEEKDAYS[(start + i) % 7]);
}

export interface HaNow {
  day: Weekday;
  minutes: number;
}

// Current weekday and time of day in HA's time zone (IR-16): never the device's. `timeZone` is the IANA name from
// the snapshot; null falls back to the device zone until the snapshot is there.
export function haNow(timeZone: string | null, at: Date = new Date()): HaNow {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone ?? undefined,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
  } catch {
    return haNow(null, at);
  }
  const part = (type: string): string => parts.find(p => p.type === type)?.value ?? '';
  const day = part('weekday').toLowerCase().slice(0, 3);
  return {
    day: isWeekday(day) ? day : 'mon',
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}
