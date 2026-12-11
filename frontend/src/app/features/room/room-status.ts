import { Target, TemperatureUnit } from '../../core/api/models/common';
import { RoomState } from '../../core/api/models/state';
import { Strings } from '../../core/strings/strings';
import { IconName, Tone } from '../../shared/ui';
import { formatDuration, formatTarget, formatWhen, formatWhen24, minutesSince, minutesUntil } from './room-format';

// 05 § Per-room states: presentation of what the server reports, nothing recomputed (IR-01, FR-514).

// "Reading stale": the newest reading is older than 60 min.
export const STALE_READING_MINUTES = 60;

export type GlyphKind =
  'unavailable' | 'manual-on-device' | 'manual-found-on-device' | 'boost' | 'manual' | 'manual-in-ha';

export interface RoomGlyph {
  kind: GlyphKind;
  icon: IconName;
  tone: Tone;
}

export interface StatusContext {
  unit: TemperatureUnit;
  timeZone: string | null;
  now: number;
}

export interface RoomStatus {
  // For example "Manual – set on device".
  headline: string;
  // For example "until 22:00 · then 18°".
  detail: string | null;
  // Extra lines (partial outage, stale reading).
  notes: string[];
  tone: Tone;
}

export function isRoomDisabled(room: RoomState): boolean {
  return !room.enabled || room.reason === 'disabled';
}

export function allZonesUnavailable(room: RoomState): boolean {
  return room.reason === 'unavailable' || (room.zones.length > 0 && room.zones.every(zone => !zone.available));
}

export function unavailableZoneCount(room: RoomState): number {
  return room.zones.filter(zone => !zone.available).length;
}

export function isBoost(room: RoomState): boolean {
  return room.override?.label_key === 'boost' || room.reason === 'boost';
}

export function isReadingStale(room: RoomState, now: number): boolean {
  return room.current_temperature_at !== null && minutesSince(room.current_temperature_at, now) > STALE_READING_MINUTES;
}

// Priority 1 unavailable, 3 on-device / found-on-device, 4 boost, 5 manual / manual in HA (05 § S-01). Window (2) and
// preheat (6) are P3 and not shown.
export function roomGlyph(room: RoomState): RoomGlyph | null {
  if (allZonesUnavailable(room))
    return { kind: 'unavailable', icon: 'plug-off', tone: 'alert' };

  const label = room.override?.label_key ?? null;
  if (label === 'manual_on_device' || room.reason === 'manual_on_device')
    return { kind: 'manual-on-device', icon: 'hand-dial', tone: 'manual' };

  if (label === 'manual_found_on_device')
    return { kind: 'manual-found-on-device', icon: 'hand-dial', tone: 'manual' };

  if (isBoost(room))
    return { kind: 'boost', icon: 'chevron-up-double', tone: 'manual' };

  if (label === 'manual_in_ha')
    return { kind: 'manual-in-ha', icon: 'hand', tone: 'manual' };

  if (label === 'manual' || room.override !== null)
    return { kind: 'manual', icon: 'hand', tone: 'manual' };

  return null;
}

// One accent per state, shared by the home tile and the room dial so both screens agree (05 § Visual direction,
// IR-23): disabled → stale, every zone unavailable → alert, actively heating → heat, effective target Off → off, a
// manual override or boost → manual, otherwise neutral. Whether controls are live is the screen's own concern.
export function roomTone(room: RoomState): Tone {
  if (isRoomDisabled(room))
    return 'stale';

  if (allZonesUnavailable(room))
    return 'alert';

  if (room.heating)
    return 'heat';

  if (room.effective_target === 'off')
    return 'off';

  return roomGlyph(room) === null ? 'neutral' : 'manual';
}

// The state a command heads for, for the pending style while it is in flight (IR-06, IR-23): Off for an Off target,
// manual for any other target (a target, a boost and a new end all create an override). Resume heads for the
// schedule, which is neutral.
export function pendingToneForTarget(target: Target): Tone {
  return target === 'off' ? 'off' : 'manual';
}

function manualHeadline(label: string | null, strings: Strings): string {
  switch (label) {
    case 'manual_in_ha':
      return strings.room.manualInHa;
    case 'manual_on_device':
      return strings.room.manualOnDevice;
    case 'manual_found_on_device':
      return strings.room.manualFoundOnDevice;
    default:
      return strings.room.manual;
  }
}

function overrideEnd(room: RoomState, strings: Strings, context: StatusContext): string | null {
  const override = room.override;
  if (override === null)
    return null;

  switch (override.end_type) {
    case 'until_resumed':
      return strings.room.endUntilResumed;
    case 'fixed_duration':
      return override.ends_at === null
        ? null
        : strings.room.endFor(formatDuration(minutesUntil(override.ends_at, context.now), strings));
    case 'until_next_block':
      return override.ends_at === null
        ? null
        : strings.room.endUntil(formatWhen(override.ends_at, context.now, context.timeZone));
  }
}

// The status line under the dial (S-02).
export function roomStatus(room: RoomState, strings: Strings, context: StatusContext): RoomStatus {
  const notes: string[] = [];
  const unavailableCount = unavailableZoneCount(room);
  if (unavailableCount > 0 && !allZonesUnavailable(room))
    notes.push(strings.room.unavailableSome(unavailableCount, room.zones.length));

  if (isReadingStale(room, context.now) && room.current_temperature_at !== null) {
    const age = formatDuration(minutesSince(room.current_temperature_at, context.now), strings);
    notes.push(strings.room.lastReading(age));
  }

  if (isRoomDisabled(room))
    return { headline: strings.room.roomDisabled, detail: null, notes, tone: 'stale' };

  if (allZonesUnavailable(room))
    return { headline: strings.room.unavailableAll, detail: null, notes, tone: 'alert' };

  if (isBoost(room)) {
    const left =
      room.override?.ends_at === null || room.override === null
        ? null
        : formatDuration(minutesUntil(room.override.ends_at, context.now), strings);
    return {
      headline: left === null ? strings.room.boostActive : strings.room.boostLeft(left),
      detail: null,
      notes,
      tone: 'manual',
    };
  }

  if (room.override !== null) {
    const parts: string[] = [];
    const end = overrideEnd(room, strings, context);
    if (end !== null)
      parts.push(end);

    if (room.override.end_type === 'until_next_block' && room.next_change !== null)
      parts.push(strings.room.thenTarget(formatTarget(room.next_change.target, context.unit, strings)));

    return {
      headline: manualHeadline(room.override.label_key, strings),
      detail: parts.length === 0 ? null : parts.join(' · '),
      notes,
      tone: 'manual',
    };
  }

  if (room.reason === 'away') {
    return {
      headline: strings.room.awayHeadline(formatTarget(room.effective_target, context.unit, strings)),
      detail: null,
      notes,
      tone: 'cool',
    };
  }

  if (room.reason === 'arriving') {
    return {
      headline: strings.room.arrivingHeadline,
      detail: strings.room.arrivingDetail,
      notes,
      tone: 'neutral',
    };
  }

  if (room.reason === 'global_off')
    return { headline: strings.room.heatingOffForHome, detail: null, notes, tone: 'off' };

  if (room.reason === 'frost_floor') {
    return {
      headline: strings.room.frostProtection(formatTarget(room.effective_target, context.unit, strings)),
      detail: null,
      notes,
      tone: 'neutral',
    };
  }

  const next = room.next_change;
  const nextWhen = next === null ? null : formatWhen(next.at, context.now, context.timeZone);
  if (room.effective_target === 'off') {
    return {
      headline: nextWhen === null ? strings.common.off : strings.room.offUntil(nextWhen),
      detail: null,
      notes,
      tone: 'off',
    };
  }

  return {
    headline: strings.room.following,
    detail: strings.room.followingDetail(
      formatTarget(room.effective_target, context.unit, strings),
      nextWhen,
      next === null ? null : formatTarget(next.target, context.unit, strings),
    ),
    notes,
    tone: 'neutral',
  };
}

// The redesigned status line (README § Status line): [chip] [flame] bold lead + muted rest. Manual is shown by the chip,
// never as words in the line. `notes` carries the extra lines (partial outage, stale reading).
export type StatusLeadTone = 'heating' | 'primary' | 'tertiary' | 'alert';

export interface StatusLine {
  // Manual / Boost chip text (null when the room follows its schedule).
  chip: string | null;
  chipKind: 'manual' | 'boost' | null;
  heating: boolean;
  lead: string;
  // Muted part after the lead, with its own leading space (" until 22:00").
  rest: string;
  leadTone: StatusLeadTone;
  notes: string[];
}

function chipLabel(label: string | null, strings: Strings): string {
  switch (label) {
    case 'manual_in_ha':
      return strings.room.chipManualInHa;
    case 'manual_on_device':
      return strings.room.chipManualOnDevice;
    case 'manual_found_on_device':
      return strings.room.chipFoundOnDevice;
    default:
      return strings.room.chipManual;
  }
}

function statusNotes(room: RoomState, strings: Strings, context: StatusContext): string[] {
  return roomStatus(room, strings, context).notes;
}

// The one-line state under the dial. Plain text of the line (for the slider's value text) is `statusLineText`.
export function roomStatusLine(room: RoomState, strings: Strings, context: StatusContext): StatusLine {
  const notes = statusNotes(room, strings, context);
  const base = { chip: null, chipKind: null, heating: false, rest: '', notes } satisfies Partial<StatusLine>;
  const target = room.effective_target;
  const value = formatTarget(target, context.unit, strings, 'fixed');
  const sentence = (): { lead: string; leadTone: StatusLeadTone; heating: boolean } => {
    if (target === 'off' || target === null)
      return { lead: strings.room.leadOff, leadTone: 'tertiary', heating: false };

    return room.heating
      ? { lead: strings.room.leadHeatingTo(value), leadTone: 'heating', heating: true }
      : { lead: strings.room.leadSetTo(value), leadTone: 'primary', heating: false };
  };

  if (isRoomDisabled(room))
    return { ...base, lead: strings.room.roomDisabled, leadTone: 'tertiary' };

  if (allZonesUnavailable(room))
    return { ...base, lead: strings.room.unavailableAll, leadTone: 'alert' };

  if (isBoost(room)) {
    const ends = room.override?.ends_at ?? null;
    return {
      ...base,
      chip: strings.room.chipBoost,
      chipKind: 'boost',
      heating: room.heating,
      lead: strings.room.leadBoosting,
      leadTone: 'heating',
      rest: ends === null ? '' : strings.room.restUntil(formatWhen24(ends, context.now, context.timeZone)),
    };
  }

  const line = sentence();
  if (room.override !== null) {
    const ends = room.override.ends_at;
    let rest = '';
    if (room.override.end_type === 'until_resumed')
      rest = strings.room.restUntilYouChange;
    else if (ends !== null)
      rest = strings.room.restUntil(formatWhen24(ends, context.now, context.timeZone));

    return {
      ...base,
      ...line,
      chip: chipLabel(room.override.label_key, strings),
      chipKind: 'manual',
      rest,
    };
  }

  if (room.reason === 'away') {
    return target === 'off' || target === null
      ? { ...base, lead: strings.room.leadOffAway, leadTone: 'tertiary' }
      : { ...base, ...line, rest: strings.room.restWhileAway };
  }

  if (room.reason === 'arriving')
    return { ...base, lead: strings.room.arrivingHeadline, leadTone: 'primary' };

  if (room.reason === 'global_off')
    return { ...base, lead: strings.room.leadHeatingOffHome, leadTone: 'tertiary' };

  if (room.reason === 'frost_floor')
    return { ...base, lead: strings.room.leadFrost(value), leadTone: 'primary', heating: room.heating };

  const next = room.next_change;
  return {
    ...base,
    ...line,
    rest: next === null ? '' : strings.room.restUntil(formatWhen24(next.at, context.now, context.timeZone)),
  };
}

// "Manual, set to 21.0° until 22:00" as one string for the dial's value text.
export function statusLineText(line: StatusLine): string {
  const text = `${line.lead}${line.rest}`;
  return line.chip === null ? text : `${line.chip}, ${text}`;
}
