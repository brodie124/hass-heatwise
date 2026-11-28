import { TemperatureUnit, Target } from '../../../core/api/models/common';
import { stepSize } from '../room-format';

// The dial is a list of positions: index 0 is the Off detent, index 1 the room's minimum, then one position per
// 0.5 °C step up to the maximum (IR-04, IR-05). Values outside the range cannot be selected.
export interface DialScale {
  min: number;
  max: number;
  unit: TemperatureUnit;
  // Values from `min` to `max`, without Off. Position i in the dial is values[i - 1].
  values: readonly number[];
}

// The arc covers 270 degrees, from the lower left clockwise to the lower right (SVG angles: 0 = right, clockwise).
export const ARC_START_DEG = 135;
export const ARC_SWEEP_DEG = 270;

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export function buildScale(min: number, max: number, unit: TemperatureUnit): DialScale {
  const step = stepSize(unit);
  const high = Math.max(min, max);
  const values: number[] = [];
  const count = Math.floor((high - min) / step + 1e-6);
  for (let i = 0; i <= count; i++)
    values.push(round(Math.min(high, min + i * step)));

  return { min, max: high, unit, values };
}

// Number of positions including the Off detent.
export function positionCount(scale: DialScale): number {
  return scale.values.length + 1;
}

export function lastIndex(scale: DialScale): number {
  return positionCount(scale) - 1;
}

export function clampIndex(scale: DialScale, index: number): number {
  return Math.min(lastIndex(scale), Math.max(0, Math.round(index)));
}

// The position that shows `target`; an unknown target sits at the minimum.
export function indexOfTarget(scale: DialScale, target: Target | null): number {
  if (target === 'off')
    return 0;

  if (target === null)
    return 1;

  let best = 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  scale.values.forEach((value, i) => {
    const distance = Math.abs(value - target);
    if (distance < bestDistance) {
      best = i + 1;
      bestDistance = distance;
    }
  });
  return best;
}

export function targetAtIndex(scale: DialScale, index: number): Target {
  const clamped = clampIndex(scale, index);
  return clamped === 0 ? 'off' : scale.values[clamped - 1];
}

// One step is one 0.5 °C position; Page Up / Down move 1 °C (two positions, IR-22).
export function stepIndex(scale: DialScale, index: number, delta: number): number {
  return clampIndex(scale, index + delta);
}

export function fractionOfIndex(scale: DialScale, index: number): number {
  const last = lastIndex(scale);
  return last === 0 ? 0 : clampIndex(scale, index) / last;
}

// Pointer position relative to the dial's centre (SVG orientation, y down) to a position on the dial. A point in the
// gap at the bottom snaps to the nearer end of the arc.
export function indexFromPoint(scale: DialScale, dx: number, dy: number): number {
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  let relative = (angle - ARC_START_DEG + 720) % 360;
  if (relative > ARC_SWEEP_DEG)
    relative = relative - ARC_SWEEP_DEG < (360 - ARC_SWEEP_DEG) / 2 ? ARC_SWEEP_DEG : 0;

  return clampIndex(scale, (relative / ARC_SWEEP_DEG) * lastIndex(scale));
}

export interface Point {
  x: number;
  y: number;
}

export function pointOnArc(center: number, radius: number, fraction: number): Point {
  const angle = ((ARC_START_DEG + fraction * ARC_SWEEP_DEG) * Math.PI) / 180;
  return { x: center + radius * Math.cos(angle), y: center + radius * Math.sin(angle) };
}

// SVG path of the arc between two fractions of the sweep.
export function arcPath(center: number, radius: number, from: number, to: number): string {
  const start = pointOnArc(center, radius, from);
  const end = pointOnArc(center, radius, to);
  const largeArc = (to - from) * ARC_SWEEP_DEG > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}
