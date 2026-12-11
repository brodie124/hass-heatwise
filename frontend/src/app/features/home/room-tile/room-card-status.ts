import { TemperatureUnit } from '../../../core/api/models/common';
import { RoomState } from '../../../core/api/models/state';
import { Strings } from '../../../core/strings/strings';
import { IconName } from '../../../shared/ui';
import { formatTarget } from '../../room/room-format';
import { allZonesUnavailable, isBoost, isRoomDisabled, roomGlyph } from '../../room/room-status';

// What a Home room card says (docs/design/redesign/README.md § Status line, § Room-card states). Presentation of what
// the server reports (IR-01): the server decides the effective target, the override and the next change; the one thing
// worked out here is "heating" = current temperature below the target, which is the design's definition and the only
// thing that turns the card warm.

export type LeadTone = 'heating' | 'primary' | 'tertiary' | 'warning';
export type StatusIcon = 'flame' | 'warning' | 'pending';
export type ChipKind = 'manual' | 'manual-on-device' | 'found-on-device' | 'manual-in-ha' | 'boost';

export interface CardStatus {
  // Bold lead, then the muted rest (the rest starts with a space, or is empty).
  lead: string;
  rest: string;
  leadTone: LeadTone;
  icon: StatusIcon | null;
  // current < target: warm card and flame. Never while a change is pending, unavailable or off.
  heating: boolean;
  // A numeric target is in force (the large current temperature is primary only then).
  hasTarget: boolean;
  pending: boolean;
}

export interface CardChip {
  kind: ChipKind;
  label: string;
  icon: IconName;
  spoken: string;
}

export interface CardContext {
  unit: TemperatureUnit;
  timeZone: string | null;
  now: number;
  // A command for this room is in flight in this client (RoomCommandService): shown as pending as well.
  commandInFlight: boolean;
}

export function isGlobalOff(room: RoomState): boolean {
  return room.reason === 'global_off';
}

// A manual change or Boost is in force on an enabled room: it can be resumed (Resume schedule, "N rooms on manual").
export function hasResumableOverride(room: RoomState): boolean {
  return room.override !== null && !isRoomDisabled(room);
}

export function isReadingPending(room: RoomState, commandInFlight: boolean): boolean {
  return commandInFlight || room.zones.some(zone => zone.write_state === 'pending');
}

function timeZoneOptions(timeZone: string | null): { timeZone?: string } {
  if (timeZone === null)
    return {};

  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    return { timeZone };
  } catch {
    return {};
  }
}

// 24-hour "07:30" in Home Assistant's time zone (copy rules: 24-hour clock with a colon).
export function formatHm(iso: string, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...timeZoneOptions(timeZone),
  }).format(new Date(iso));
}

function dayKey(date: Date, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', ...timeZoneOptions(timeZone) }).format(date);
}

// "22:00" today, "Mon 06:30" on another day.
export function formatUntil(iso: string, now: number, timeZone: string | null): string {
  const clock = formatHm(iso, timeZone);
  const date = new Date(iso);
  if (dayKey(date, timeZone) === dayKey(new Date(now), timeZone))
    return clock;

  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', ...timeZoneOptions(timeZone) }).format(date);
  return `${weekday} ${clock}`;
}

export function cardChip(room: RoomState, strings: Strings): CardChip | null {
  if (isRoomDisabled(room) || allZonesUnavailable(room) || isGlobalOff(room))
    return null;

  const home = strings.home;
  switch (roomGlyph(room)?.kind) {
    case 'manual':
      return { kind: 'manual', label: home.chipManual, icon: 'hand', spoken: home.spokenManual };
    case 'manual-on-device':
      return {
        kind: 'manual-on-device',
        label: home.chipManualOnDevice,
        icon: 'hand',
        spoken: home.spokenManualOnDevice,
      };
    case 'manual-found-on-device':
      return { kind: 'found-on-device', label: home.chipFoundOnDevice, icon: 'hand', spoken: home.spokenFoundOnDevice };
    case 'manual-in-ha':
      return { kind: 'manual-in-ha', label: home.chipManualInHa, icon: 'hand', spoken: home.spokenManualInHa };
    case 'boost':
      return { kind: 'boost', label: home.chipBoost, icon: 'chevron-up-double', spoken: home.spokenBoost };
    default:
      return null;
  }
}

function untilRest(room: RoomState, strings: Strings, context: CardContext): string {
  const override = room.override;
  if (override !== null) {
    if (override.end_type === 'until_resumed')
      return strings.home.restUntilYouChange;

    return override.ends_at === null
      ? ''
      : strings.home.restUntil(formatUntil(override.ends_at, context.now, context.timeZone));
  }

  return room.next_change === null
    ? ''
    : strings.home.restUntil(formatUntil(room.next_change.at, context.now, context.timeZone));
}

export function cardStatus(room: RoomState, strings: Strings, context: CardContext): CardStatus {
  const home = strings.home;
  const plain = { icon: null, heating: false, hasTarget: false, pending: false } as const;

  if (isRoomDisabled(room))
    return { ...plain, lead: home.statusDisabled, rest: '', leadTone: 'tertiary' };

  // Unavailable wins over Off: the room still says Unavailable (HomeEdge).
  if (allZonesUnavailable(room)) {
    const since =
      room.current_temperature_at === null
        ? ''
        : home.restSince(formatHm(room.current_temperature_at, context.timeZone));
    return { ...plain, lead: home.statusUnavailable, rest: since, leadTone: 'warning', icon: 'warning' };
  }

  if (isGlobalOff(room))
    return { ...plain, lead: home.statusHeatingOff, rest: '', leadTone: 'tertiary' };

  const target = room.effective_target;
  if (target === null || target === 'off') {
    if (room.reason === 'away')
      return { ...plain, lead: home.statusOffAway, rest: '', leadTone: 'tertiary' };

    return { ...plain, lead: home.statusOff, rest: untilRest(room, strings, context), leadTone: 'tertiary' };
  }

  const shown = formatTarget(target, context.unit, strings, 'fixed');
  if (isReadingPending(room, context.commandInFlight)) {
    return {
      lead: home.statusSettingTo(shown),
      rest: home.restWaiting,
      leadTone: 'primary',
      icon: 'pending',
      heating: false,
      hasTarget: true,
      pending: true,
    };
  }

  // The server decides whether the room is heating (IR-01: a closed window, preheat or an idle valve say no); the
  // current-below-target check only guards against a stale `heating` flag on a room already at its target.
  const heating = room.heating && room.current_temperature !== null && room.current_temperature < target;
  const icon = heating ? 'flame' : null;
  const base = { icon, heating, hasTarget: true, pending: false } as const;
  const rest = untilRest(room, strings, context);
  if (isBoost(room))
    return { ...base, lead: home.statusBoosting, rest, leadTone: 'heating' };

  return heating
    ? { ...base, lead: home.statusHeatingTo(shown), rest, leadTone: 'heating' }
    : { ...base, lead: home.statusSetTo(shown), rest, leadTone: 'primary' };
}
