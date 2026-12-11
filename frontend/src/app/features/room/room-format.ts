import { TemperatureUnit, Target } from '../../core/api/models/common';
import { Strings } from '../../core/strings/strings';

// Display helpers shared by Home and Room detail. Values and times are shown as the server reports them: the
// unit comes from the snapshot (IR-15), times are HA wall-clock times in HA's time zone (IR-16) with the browser
// locale's 12/24 h format (IR-17). Nothing here computes targets or ends (IR-01).

// One 0.5 °C step in the displayed unit (IR-04). The integration rounds every input to 0.5 °C after conversion.
export function stepSize(unit: TemperatureUnit): number {
  return unit === '°F' ? 0.9 : 0.5;
}

// "20.8" (one decimal) or, with `trim`, "23" / "22.5". °F values are rounded for display (IR-04).
export function formatNumber(value: number, unit: TemperatureUnit, mode: 'fixed' | 'trim' = 'trim'): string {
  if (unit === '°F')
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: mode === 'fixed' ? 1 : 0 }).format(value);

  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: mode === 'fixed' ? 1 : 0,
    maximumFractionDigits: 1,
  }).format(value);
}

// "23°" / "Off" / "—" (unknown).
export function formatTarget(
  target: Target | null | undefined,
  unit: TemperatureUnit,
  strings: Strings,
  mode: 'fixed' | 'trim' = 'trim',
): string {
  if (target === null || target === undefined)
    return strings.common.unknownTemperature;

  if (target === 'off')
    return strings.common.off;

  return `${formatNumber(target, unit, mode)}°`;
}

// Large current temperature on a tile: one decimal place, or "—" when unknown.
export function formatCurrent(value: number | null, unit: TemperatureUnit, strings: Strings): string {
  return value === null ? strings.common.unknownTemperature : `${formatNumber(value, unit, 'fixed')}°`;
}

// Spoken form: "23 degrees" / "Off".
export function spokenTarget(target: Target | null | undefined, unit: TemperatureUnit, strings: Strings): string {
  if (target === null || target === undefined)
    return strings.room.unknownTarget;

  if (target === 'off')
    return strings.common.off;

  return strings.room.degrees(formatNumber(target, unit, 'trim'));
}

// IR-17: "45 min", "1 h", "1 h 30 min".
export function formatDuration(minutes: number, strings: Strings): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60)
    return strings.common.durationMinutes(rounded);

  return strings.common.durationHoursMinutes(Math.floor(rounded / 60), rounded % 60);
}

function zoneOptions(timeZone: string | null): { timeZone?: string } {
  if (timeZone === null)
    return {};

  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return { timeZone };
  } catch {
    return {};
  }
}

// Wall-clock time in HA's time zone, locale 12/24 h (IR-16, IR-17).
export function formatClock(iso: string, timeZone: string | null): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    ...zoneOptions(timeZone),
  }).format(new Date(iso));
}

function dayKey(date: Date, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', ...zoneOptions(timeZone) }).format(date);
}

// "22:00" today, "Mon 06:30" when the moment is on another day (in HA's time zone).
export function formatWhen(iso: string, now: number, timeZone: string | null): string {
  const date = new Date(iso);
  const clock = formatClock(iso, timeZone);
  if (dayKey(date, timeZone) === dayKey(new Date(now), timeZone))
    return clock;

  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', ...zoneOptions(timeZone) }).format(date);
  return `${weekday} ${clock}`;
}

// Minutes from `now` to `iso`; never negative.
export function minutesUntil(iso: string, now: number): number {
  return Math.max(0, (new Date(iso).getTime() - now) / 60_000);
}

// Minutes from `iso` to `now`; never negative.
export function minutesSince(iso: string, now: number): number {
  return Math.max(0, (now - new Date(iso).getTime()) / 60_000);
}

// Design copy: 24-hour clock with a colon ("07:30"), whatever the browser locale (README § Copy).
export function formatClock24(iso: string, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...zoneOptions(timeZone),
  }).format(new Date(iso));
}

// "22:00" today, "Mon 06:30" on another day (in HA's time zone).
export function formatWhen24(iso: string, now: number, timeZone: string | null): string {
  const date = new Date(iso);
  const clock = formatClock24(iso, timeZone);
  if (dayKey(date, timeZone) === dayKey(new Date(now), timeZone))
    return clock;

  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', ...zoneOptions(timeZone) }).format(date);
  return `${weekday} ${clock}`;
}
