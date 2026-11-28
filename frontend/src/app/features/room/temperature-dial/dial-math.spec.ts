import {
  buildScale,
  clampIndex,
  indexFromPoint,
  indexOfTarget,
  lastIndex,
  stepIndex,
  targetAtIndex,
} from './dial-math';

describe('IR-04 / IR-05 dial scale', () => {
  const scale = buildScale(5, 25, '°C');

  it('has an Off detent below the minimum and 0.5 °C steps up to the maximum', () => {
    expect(scale.values[0]).toBe(5);
    expect(scale.values[1]).toBe(5.5);
    expect(scale.values.at(-1)).toBe(25);
    expect(lastIndex(scale)).toBe(41);
    expect(targetAtIndex(scale, 0)).toBe('off');
    expect(targetAtIndex(scale, 1)).toBe(5);
    expect(targetAtIndex(scale, 41)).toBe(25);
  });

  it('cannot select a value outside the range', () => {
    expect(targetAtIndex(scale, -3)).toBe('off');
    expect(targetAtIndex(scale, 99)).toBe(25);
    expect(clampIndex(scale, 99)).toBe(41);
    expect(stepIndex(scale, 41, 1)).toBe(41);
    expect(stepIndex(scale, 0, -1)).toBe(0);
  });

  it('finds the position of a target, including Off and values between steps', () => {
    expect(indexOfTarget(scale, 'off')).toBe(0);
    expect(indexOfTarget(scale, 5)).toBe(1);
    expect(indexOfTarget(scale, 21)).toBe(33);
    expect(indexOfTarget(scale, 21.2)).toBe(33);
  });

  it('moves in converted 0.5 °C steps with °F, rounded to one decimal', () => {
    const fahrenheit = buildScale(41, 77, '°F');
    expect(fahrenheit.values[0]).toBe(41);
    expect(fahrenheit.values[1]).toBe(41.9);
    expect(fahrenheit.values.at(-1)).toBe(77);
  });
});

describe('IR-02 pointer to dial position', () => {
  const scale = buildScale(5, 25, '°C');
  const at = (degrees: number) => {
    const radians = (degrees * Math.PI) / 180;
    return indexFromPoint(scale, Math.cos(radians) * 80, Math.sin(radians) * 80);
  };

  it('maps the start of the arc to Off and the end to the maximum', () => {
    expect(at(135)).toBe(0);
    expect(at(45)).toBe(41);
  });

  it('maps the top of the dial to the middle of the range', () => {
    expect(Math.abs(at(270) - 20.5)).toBeLessThanOrEqual(1);
  });

  it('snaps a point in the gap at the bottom to the nearer end', () => {
    expect(at(100)).toBe(0);
    expect(at(80)).toBe(41);
  });
});
