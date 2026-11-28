import { failure } from '../../../core/api/api-error';
import { EN_STRINGS } from '../../../core/strings/en/en';
import { describeViolation, exportDate, importViolationLines, summaryLines } from './backup-model';

const s = EN_STRINGS.backup;

describe('backup model (FR-801, FR-803, IM-10)', () => {
  it("FR-801: the export date is the date in HA's time zone, not the device's", () => {
    const instant = new Date('2026-11-22T23:30:00Z');

    expect(exportDate(instant, 'Europe/London')).toBe('2026-11-22');
    expect(exportDate(instant, 'Asia/Tokyo')).toBe('2026-11-23');
    expect(exportDate(instant, 'America/Los_Angeles')).toBe('2026-11-22');
  });

  it('FR-801: falls back to the device zone for an unknown zone name and when none is known', () => {
    const instant = new Date('2026-06-15T12:00:00Z');

    expect(exportDate(instant, 'Not/AZone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(exportDate(instant, null)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('IM-10: renders numbers, flags, lists and nested groups as plain label/value lines', () => {
    const lines = summaryLines(
      {
        rooms_added: 2,
        rooms_disabled: 1,
        dry: false,
        fields_ignored: [
          'devices',
          'mirror',
        ],
        rooms_list: [
          { id: 'a' },
          { id: 'b' },
        ],
        settings: { general: { updated: 3 } },
        something_new: 'x',
        nothing: null,
      },
      s,
    );

    expect(lines).toEqual([
      { label: 'Rooms added', value: '2' },
      { label: 'Rooms switched off', value: '1' },
      { label: 'Dry', value: 'No' },
      { label: 'Fields ignored', value: 'devices, mirror' },
      { label: 'Rooms list', value: '2' },
      { label: 'Settings: General: Updated', value: '3' },
      { label: 'Something new', value: 'x' },
    ]);
  });

  it('describes a violation as its rule plus the scalar details', () => {
    expect(describeViolation({ rule: 'name_too_long', room: 'abc', limit: 50, deep: { a: 1 } })).toBe(
      'name_too_long (room: abc, limit: 50)',
    );
    expect(describeViolation({ rule: 'schedule_gap' })).toBe('schedule_gap');
    expect(describeViolation('text')).toBe('text');
    expect(describeViolation(null)).toBe('');
  });

  it('reads `import_invalid` violations from the error data and ignores a missing list', () => {
    const withList = failure('import_invalid', 'x', { violations: [
      { rule: 'a' },
      { rule: 'b', n: 1 },
    ] });
    const without = failure('import_invalid');

    expect(withList.ok ? [] : importViolationLines(withList.error)).toEqual([
      'a',
      'b (n: 1)',
    ]);
    expect(without.ok ? [
      'unexpected',
    ] : importViolationLines(without.error)).toEqual([]);
  });
});
