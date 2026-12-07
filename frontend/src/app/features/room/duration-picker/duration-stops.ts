import { OverrideEnd } from '../../../core/api/models/common';
import { MAX_DURATION_MIN, MIN_DURATION_MIN } from './end-choice';

// IR-26 slider scale: 5-minute steps to 1 h, 15-minute steps to 3 h, 30-minute steps to 12 h.
function buildTimedStops(): number[] {
  const stops: number[] = [];
  for (let minutes = MIN_DURATION_MIN; minutes <= 60; minutes += 5)
    stops.push(minutes);

  for (let minutes = 75; minutes <= 180; minutes += 15)
    stops.push(minutes);

  for (let minutes = 210; minutes <= MAX_DURATION_MIN; minutes += 30)
    stops.push(minutes);

  return stops;
}

export const TIMED_STOPS_MIN: readonly number[] = buildTimedStops();
// After the timed stops: "Until next schedule change", then "Until I resume" at the far right.
export const NEXT_STOP_INDEX = TIMED_STOPS_MIN.length;
export const RESUME_STOP_INDEX = TIMED_STOPS_MIN.length + 1;
export const MAX_STOP_INDEX = RESUME_STOP_INDEX;
export const DEFAULT_TIMED_MIN = 120;

// Index of the timed stop nearest to `minutes` (clamped to 5-720); ties go to the shorter stop.
export function nearestTimedIndex(minutes: number): number {
  const clamped = Math.min(Math.max(minutes, MIN_DURATION_MIN), MAX_DURATION_MIN);
  let best = 0;
  for (let i = 1; i < TIMED_STOPS_MIN.length; i++) {
    if (Math.abs(TIMED_STOPS_MIN[i] - clamped) < Math.abs(TIMED_STOPS_MIN[best] - clamped))
      best = i;
  }

  return best;
}

export function endToIndex(end: OverrideEnd): number {
  switch (end.type) {
    case 'until_next_block':
      return NEXT_STOP_INDEX;
    case 'until_resumed':
      return RESUME_STOP_INDEX;
    case 'fixed_duration':
      return nearestTimedIndex(end.duration_min ?? DEFAULT_TIMED_MIN);
  }
}

export function indexToEnd(index: number): OverrideEnd {
  if (index >= RESUME_STOP_INDEX)
    return { type: 'until_resumed' };

  if (index >= NEXT_STOP_INDEX)
    return { type: 'until_next_block' };

  const minutes = TIMED_STOPS_MIN[Math.max(index, 0)];
  return { type: 'fixed_duration', duration_min: minutes };
}

// Track positions (0..1) for the slider: the timed stops share the first 74 %, then a gap, then "Until next schedule
// change" and "Until I resume" each get a wide zone of their own so they are easy to hit.
export const TIMED_ZONE_END = 0.74;
export const NEXT_STOP_POSITION = 0.87;
export const STOP_POSITIONS: readonly number[] = [
  ...TIMED_STOPS_MIN.map((_, i) => (i / (TIMED_STOPS_MIN.length - 1)) * TIMED_ZONE_END),
  NEXT_STOP_POSITION,
  1,
];
// Divider between the timed zone and the two special stops.
export const DIVIDER_POSITION = (TIMED_ZONE_END + NEXT_STOP_POSITION) / 2;
