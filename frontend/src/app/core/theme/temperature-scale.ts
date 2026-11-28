// 05 Visual direction: schedule blocks use a continuous scale from `cool` to `comfort`; every block also shows
// its number (never colour alone). Returns a CSS colour for a target within the room's range, or the `off`
// token for Off. Units are irrelevant: only the position inside [min, max] matters.
export function temperatureScaleColor(target: number | 'off', min: number, max: number): string {
  if (target === 'off') {
    return 'var(--hw-off)';
  }
  const span = max - min;
  const fraction = span <= 0 ? 0.5 : Math.min(1, Math.max(0, (target - min) / span));
  const percent = Math.round(fraction * 100);
  return `color-mix(in srgb, var(--hw-comfort) ${percent}%, var(--hw-cool))`;
}
