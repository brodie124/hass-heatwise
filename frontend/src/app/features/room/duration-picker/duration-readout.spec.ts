import { formatReadoutTime } from './duration-readout';

describe('IR-26 duration readout time', () => {
  const now = Date.parse('2026-11-22T14:00:00Z');

  it('shows 12-hour time with AM/PM and no day on the same day', () => {
    expect(formatReadoutTime('2026-11-22T21:17:00Z', now, 'UTC')).toBe('9:17 PM');
    expect(formatReadoutTime('2026-11-22T14:05:00Z', now, 'UTC')).toBe('2:05 PM');
    expect(formatReadoutTime('2026-11-22T23:30:00Z', now, 'UTC')).toBe('11:30 PM');
  });

  it('adds the weekday when the end crosses midnight', () => {
    // 22 Nov 2026 is a Sunday.
    expect(formatReadoutTime('2026-11-23T09:17:00Z', now, 'UTC')).toBe('Mon 9:17 AM');
    expect(formatReadoutTime('2026-11-23T00:00:00Z', now, 'UTC')).toBe('Mon 12:00 AM');
  });

  it('compares days in the given time zone, not UTC', () => {
    // 23:30 UTC on the 22nd is already the 23rd in Auckland (UTC+13).
    expect(formatReadoutTime('2026-11-22T23:30:00Z', now, 'Pacific/Auckland')).toBe('12:30 PM');
    expect(formatReadoutTime('2026-11-22T10:30:00Z', now, 'Pacific/Auckland')).toMatch(/^\w{3} /);
  });

  it('uses a plain space before AM/PM', () => {
    expect(formatReadoutTime('2026-11-22T21:17:00Z', now, 'UTC')).not.toContain(' ');
  });
});
