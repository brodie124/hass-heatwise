import { WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleBlock, ScheduleDays } from '../../../core/api/models/config';
import {
  canMerge,
  copyDay,
  deleteBlock,
  mergeBlocks,
  middleSplit,
  moveBoundary,
  setBlockRespectPresence,
  setBlockTarget,
  blocksEqual,
  splitBlock,
  splitPoints,
  stepTarget,
  toBlockViews,
} from './day-ops';
import { ScheduleDraft } from './schedule-draft';
import { firstWeekday, haNow, orderedWeekdays, parseTime, snapToGrid, toWireTime } from './time';

function blocks(...entries: string[]): ScheduleBlock[] {
  return entries.map(entry => {
    const [
      start,
      target,
    ] = entry.split('=');
    return { start, target: target === 'off' ? 'off' : Number(target) };
  });
}

function week(base: ScheduleBlock[], overrides: Partial<Record<Weekday, ScheduleBlock[]>> = {}): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = (overrides[day] ?? base).map(block => ({ ...block }));

  return days;
}

const TUESDAY = blocks('00:00=17', '06:30=21', '08:00=19', '17:00=21', '22:30=17');

describe('FR-518 / FR-202 draft operations keep SCH-1..SCH-7 true while editing', () => {
  it('moves a boundary on the 15-minute grid (SCH-4)', () => {
    const moved = moveBoundary(TUESDAY, 2, parseTime('08:20'));
    expect(moved[2].start).toBe('08:15');
    expect(moveBoundary(TUESDAY, 2, parseTime('08:08'))[2].start).toBe('08:15');
    expect(snapToGrid(7)).toBe(0);
    expect(snapToGrid(8)).toBe(15);
  });

  it('cannot cross a neighbouring boundary: one grid step always stays on each side (SCH-3)', () => {
    expect(moveBoundary(TUESDAY, 2, parseTime('05:00'))[2].start).toBe('06:45');
    expect(moveBoundary(TUESDAY, 2, parseTime('23:00'))[2].start).toBe('16:45');
  });

  it('never moves the fixed ends 00:00 and 24:00 (SCH-2)', () => {
    expect(moveBoundary(TUESDAY, 0, 60)).toBe(TUESDAY);
    expect(moveBoundary(TUESDAY, 5, 60)).toBe(TUESDAY);
    expect(moveBoundary(TUESDAY, 4, 1440)[4].start).toBe('23:45');
  });

  it('returns the same list when a move changes nothing', () => {
    expect(moveBoundary(TUESDAY, 2, parseTime('08:00'))).toBe(TUESDAY);
  });

  it('splits a block in the middle, both halves keep the target (SCH-7)', () => {
    const list = blocks('00:00=17', '08:00=21');
    const result = splitBlock(list, 0);
    expect(result.map(block => block.start)).toEqual([
      '00:00',
      '04:00',
      '08:00',
    ]);
    expect(result[1].target).toBe(17);
    expect(middleSplit(list, 0)).toBe(240);
  });

  it('splits at a chosen grid time and refuses times that leave less than 15 minutes', () => {
    const list = blocks('00:00=17', '08:00=21');
    expect(splitBlock(list, 0, parseTime('06:15'))[1].start).toBe('06:15');
    expect(splitBlock(list, 0, parseTime('07:50'))[1].start).toBe('07:45');
    expect(splitBlock(list, 0, parseTime('08:00'))).toBe(list);
    expect(splitBlock(list, 0, 0)).toBe(list);
    expect(splitPoints(blocks('00:00=17', '00:15=18'), 0)).toEqual([]);
  });

  it('deletes a block into the previous one, and the first block into the next (SCH-2)', () => {
    expect(deleteBlock(TUESDAY, 2).map(block => block.start)).toEqual([
      '00:00',
      '06:30',
      '17:00',
      '22:30',
    ]);
    const first = deleteBlock(TUESDAY, 0);
    expect(first[0]).toEqual({ start: '00:00', target: 21 });
    expect(first).toHaveLength(4);
  });

  it('never deletes the last remaining block (SCH-1)', () => {
    const single = blocks('00:00=20');
    expect(deleteBlock(single, 0)).toBe(single);
  });

  it('merges equal neighbours only on request and never merges different targets', () => {
    const list = blocks('00:00=17', '06:00=17', '08:00=21');
    expect(canMerge(list, 1, -1)).toBe(true);
    expect(canMerge(list, 1, 1)).toBe(false);
    expect(mergeBlocks(list, 1, -1).map(block => block.start)).toEqual([
      '00:00',
      '08:00',
    ]);
    expect(mergeBlocks(list, 1, 1)).toBe(list);
    expect(mergeBlocks(list, 0, -1)).toBe(list);
  });

  it('sets a target and keeps the 0.5 step inside the room range (IR-04, IR-05, SCH-5)', () => {
    expect(setBlockTarget(TUESDAY, 1, 22.5)[1].target).toBe(22.5);
    expect(setBlockTarget(TUESDAY, 1, 21)).toBe(TUESDAY);
    expect(stepTarget(19, 1, 5, 25)).toBe(19.5);
    expect(stepTarget(19, -1, 5, 25)).toBe(18.5);
    expect(stepTarget(25, 1, 5, 25)).toBe(25);
    expect(stepTarget(5, -1, 5, 25)).toBe(5);
    expect(stepTarget('off', 1, 5, 25)).toBe(5);
  });

  it('derives block views with the day end at 24:00', () => {
    const views = toBlockViews(blocks('00:00=17', '22:30=21'));
    expect(views).toEqual([
      { start: 0, end: 1350, target: 17, respectPresence: true },
      { start: 1350, end: 1440, target: 21, respectPresence: true },
    ]);
  });
});

describe('FR-519 / FR-205 copy a day over other days in the draft', () => {
  it('replaces the target days with an exact copy and leaves the others untouched', () => {
    const days = week(blocks('00:00=17'), { tue: TUESDAY });
    const result = copyDay(days, 'tue', [
      'wed',
      'thu',
    ]);
    expect(result.wed).toEqual(TUESDAY);
    expect(result.thu).toEqual(TUESDAY);
    expect(result.wed).not.toBe(days.tue);
    expect(result.mon).toBe(days.mon);
  });

  it('ignores the source day and days that are already identical', () => {
    const days = week(TUESDAY);
    expect(copyDay(days, 'tue', [
      'tue',
      'wed',
    ])).toBe(days);
  });
});

describe('FR-519 / FR-520 ScheduleDraft: dirty state and undo until saved', () => {
  let draft: ScheduleDraft;

  beforeEach(() => {
    draft = new ScheduleDraft(week(TUESDAY));
  });

  it('is clean after load and dirty after an edit, clean again when the edit is undone', () => {
    expect(draft.isDirty()).toBe(false);
    draft.setTarget('mon', 1, 22);
    expect(draft.isDirty()).toBe(true);
    expect(draft.canUndo()).toBe(true);
    draft.undo();
    expect(draft.isDirty()).toBe(false);
    expect(draft.canUndo()).toBe(false);
  });

  it('records a whole drag as one undo step', () => {
    draft.beginGesture();
    draft.moveBoundary('mon', 2, parseTime('08:15'), true);
    draft.moveBoundary('mon', 2, parseTime('08:30'), true);
    draft.moveBoundary('mon', 2, parseTime('09:00'), true);
    expect(draft.days().mon[2].start).toBe('09:00');
    draft.undo();
    expect(draft.days().mon[2].start).toBe('08:00');
    expect(draft.canUndo()).toBe(false);
  });

  it('adds no undo step for a drag that never moves', () => {
    draft.beginGesture();
    draft.moveBoundary('mon', 2, parseTime('08:00'), true);
    expect(draft.canUndo()).toBe(false);
  });

  it('undoes a copy of days in one step', () => {
    const changed = draft.copyDay('tue', [
      'wed',
    ]);
    expect(changed).toEqual([]);
    draft.setTarget('tue', 0, 18);
    expect(draft.copyDay('tue', [
      'wed',
      'thu',
    ])).toEqual([
      'wed',
      'thu',
    ]);
    expect(draft.days().wed[0].target).toBe(18);
    draft.undo();
    expect(draft.days().wed[0].target).toBe(17);
    expect(draft.days().tue[0].target).toBe(18);
  });

  it('discard returns to the loaded schedule; reset makes a saved schedule the new base', () => {
    draft.splitBlock('sun', 0);
    expect(draft.days().sun).toHaveLength(6);
    draft.discard();
    expect(draft.isDirty()).toBe(false);
    expect(draft.days().sun).toHaveLength(5);

    draft.splitBlock('sun', 0);
    draft.reset(draft.days());
    expect(draft.isDirty()).toBe(false);
    expect(draft.canUndo()).toBe(false);
    expect(draft.days().sun).toHaveLength(6);
  });

  it('bumps its version on every change so stale server violations can be dropped', () => {
    const before = draft.version();
    draft.setTarget('mon', 0, 18);
    expect(draft.version()).toBeGreaterThan(before);
  });
});

describe('IR-16 / IR-17 time helpers', () => {
  it('parses and formats the wire time "HH:MM"', () => {
    expect(parseTime('06:30')).toBe(390);
    expect(Number.isNaN(parseTime('24:00'))).toBe(true);
    expect(Number.isNaN(parseTime('6:30'))).toBe(true);
    expect(toWireTime(390)).toBe('06:30');
  });

  it('starts the week on the locale first weekday (IR-17)', () => {
    expect(firstWeekday('en-GB')).toBe('mon');
    expect(firstWeekday('de-DE')).toBe('mon');
    expect(firstWeekday('en-US')).toBe('sun');
    expect(orderedWeekdays('sun')).toEqual([
      'sun',
      'mon',
      'tue',
      'wed',
      'thu',
      'fri',
      'sat',
    ]);
    expect(orderedWeekdays('mon')[6]).toBe('sun');
  });

  it('gives "now" in the HA time zone, not the device zone (IR-16)', () => {
    // 2026-11-22 23:30 UTC is already Monday 00:30 in Berlin and still Sunday 18:30 in New York.
    const at = new Date(Date.UTC(2026, 10, 22, 23, 30));
    expect(haNow('Europe/Berlin', at)).toEqual({ day: 'mon', minutes: 30 });
    expect(haNow('America/New_York', at)).toEqual({ day: 'sun', minutes: 18 * 60 + 30 });
  });
});

describe('respect_presence on blocks', () => {
  const base = (): ScheduleBlock[] => [
    { start: '00:00', target: 17 },
    { start: '08:00', target: 21 },
  ];

  it('sets false on the block and removes the key again when set back to true', () => {
    const off = setBlockRespectPresence(base(), 1, false);
    expect(off[1]).toEqual({ start: '08:00', target: 21, respect_presence: false });

    const on = setBlockRespectPresence(off, 1, true);
    expect(on[1]).toEqual({ start: '08:00', target: 21 });
    expect('respect_presence' in on[1]).toBe(false);
  });

  it('returns the same list when nothing changes', () => {
    const list = base();
    expect(setBlockRespectPresence(list, 0, true)).toBe(list);
    expect(setBlockRespectPresence(list, 5, false)).toBe(list);
  });

  it('treats a missing flag and true as equal, but false as different', () => {
    expect(blocksEqual(base(), [
      { ...base()[0], respect_presence: true },
      base()[1],
    ])).toBe(true);
    expect(blocksEqual(base(), setBlockRespectPresence(base(), 0, false))).toBe(false);
  });

  it('keeps the flag on both halves of a split', () => {
    const split = splitBlock(setBlockRespectPresence(base(), 1, false), 1, 12 * 60);
    expect(split.map(block => block.respect_presence)).toEqual([
      undefined,
      false,
      false,
    ]);
  });

  it('merges only blocks with the same flag; the survivor keeps it', () => {
    const same = [
      { start: '00:00', target: 17, respect_presence: false },
      { start: '08:00', target: 17, respect_presence: false },
    ];
    expect(mergeBlocks(same, 0, 1)).toEqual([
      { start: '00:00', target: 17, respect_presence: false },
    ]);
    expect(
      canMerge(
        setBlockRespectPresence(
          [
            { start: '00:00', target: 17 },
            { start: '08:00', target: 17 },
          ],
          1,
          false,
        ),
        0,
        1,
      ),
    ).toBe(false);
  });

  it('the draft is dirty after toggling and clean after toggling back', () => {
    const days = {} as ScheduleDays;
    for (const day of WEEKDAYS)
      days[day] = base();

    const draft = new ScheduleDraft(days);
    draft.setRespectPresence('mon', 1, false);
    expect(draft.isDirty()).toBe(true);
    draft.setRespectPresence('mon', 1, true);
    expect(draft.isDirty()).toBe(false);
  });
});
