import {
  MAX_STOP_INDEX,
  NEXT_STOP_INDEX,
  RESUME_STOP_INDEX,
  STOP_POSITIONS,
  TIMED_STOPS_MIN,
  endToIndex,
  indexToEnd,
  nearestTimedIndex,
} from './duration-stops';

describe('IR-26 duration slider stops', () => {
  it('runs 5-minute steps to 1 h, 15-minute steps to 3 h and 30-minute steps to 12 h', () => {
    expect(TIMED_STOPS_MIN[0]).toBe(5);
    expect(TIMED_STOPS_MIN.at(-1)).toBe(720);
    expect(TIMED_STOPS_MIN.slice(0, 12)).toEqual([
      5,
      10,
      15,
      20,
      25,
      30,
      35,
      40,
      45,
      50,
      55,
      60,
    ]);
    expect(TIMED_STOPS_MIN.slice(12, 20)).toEqual([
      75,
      90,
      105,
      120,
      135,
      150,
      165,
      180,
    ]);
    expect(TIMED_STOPS_MIN.slice(20, 23)).toEqual([
      210,
      240,
      270,
    ]);
    expect(new Set(TIMED_STOPS_MIN).size).toBe(TIMED_STOPS_MIN.length);
  });

  it('puts next schedule change, then until resumed, after the timed stops', () => {
    expect(NEXT_STOP_INDEX).toBe(TIMED_STOPS_MIN.length);
    expect(RESUME_STOP_INDEX).toBe(NEXT_STOP_INDEX + 1);
    expect(MAX_STOP_INDEX).toBe(RESUME_STOP_INDEX);
  });

  it('round-trips every stop between index and end', () => {
    for (let i = 0; i <= MAX_STOP_INDEX; i++)
      expect(endToIndex(indexToEnd(i))).toBe(i);
  });

  it('maps ends to stops: next block, resume, and the nearest stop for a duration', () => {
    expect(endToIndex({ type: 'until_next_block' })).toBe(NEXT_STOP_INDEX);
    expect(endToIndex({ type: 'until_resumed' })).toBe(RESUME_STOP_INDEX);
    expect(TIMED_STOPS_MIN[endToIndex({ type: 'fixed_duration', duration_min: 47 })]).toBe(45);
    expect(TIMED_STOPS_MIN[endToIndex({ type: 'fixed_duration', duration_min: 80 })]).toBe(75);
    expect(TIMED_STOPS_MIN[endToIndex({ type: 'fixed_duration', duration_min: 200 })]).toBe(210);
    expect(TIMED_STOPS_MIN[endToIndex({ type: 'fixed_duration' })]).toBe(120);
  });

  it('clamps durations to 5-720', () => {
    expect(nearestTimedIndex(1)).toBe(0);
    expect(nearestTimedIndex(5000)).toBe(NEXT_STOP_INDEX - 1);
  });

  it('emits the wire shape for each kind of stop', () => {
    expect(indexToEnd(0)).toEqual({ type: 'fixed_duration', duration_min: 5 });
    expect(indexToEnd(NEXT_STOP_INDEX)).toEqual({ type: 'until_next_block' });
    expect(indexToEnd(RESUME_STOP_INDEX)).toEqual({ type: 'until_resumed' });
  });

  it('gives the two special stops their own wide zone at the right end', () => {
    expect(STOP_POSITIONS).toHaveLength(MAX_STOP_INDEX + 1);
    expect(STOP_POSITIONS[0]).toBe(0);
    expect(STOP_POSITIONS[RESUME_STOP_INDEX]).toBe(1);
    const gap = STOP_POSITIONS[RESUME_STOP_INDEX] - STOP_POSITIONS[NEXT_STOP_INDEX];
    expect(gap).toBeGreaterThanOrEqual(0.1);
    expect(STOP_POSITIONS[NEXT_STOP_INDEX] - STOP_POSITIONS[NEXT_STOP_INDEX - 1]).toBeGreaterThanOrEqual(0.1);
    for (let i = 1; i < STOP_POSITIONS.length; i++)
      expect(STOP_POSITIONS[i]).toBeGreaterThan(STOP_POSITIONS[i - 1]);
  });
});
