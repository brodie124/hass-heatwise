import { WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleBlock, ScheduleDays, ScheduleDaysInput } from '../../../core/api/models/config';
import {
  COPY_SHORTCUTS,
  addAtTime,
  addInLargestGap,
  canSplit,
  copyDayToDays,
  copyShortcutSelected,
  defaultSplitAt,
  deletePeriod,
  mergeWithNext,
  mergeWithPrevious,
  mergedRange,
  moveEnd,
  moveStart,
  periodBounds,
  setRespectPresence,
  setTarget,
  splitPeriod,
  splitPoints,
  stepTarget,
} from './period-ops';
import {
  Period,
  blocksToPeriods,
  clampPeriodTarget,
  formatDuration,
  formatHeatingTotal,
  formatTime,
  normaliseBlocks,
  periodGaps,
  periodsToBlocks,
  resolveDaysInput,
  temperatureBand,
  totalMinutes,
} from './periods';
import { deriveRepeat, editGroup, groupDiffers, groupIndexOf, groupPeriods, repeatGroups } from './repeat';
import { canUndo, clearHistory, emptyHistory, MAX_HISTORY, pushHistory, pushIfChanged, undo } from './schedule-history';
import { weekBands, weekFlags } from './week-flags';

function p(start: number, end: number, target = 21, respectPresence = true): Period {
  return { start, end, target, respectPresence };
}


function week(base: Period[], overrides: Partial<Record<Weekday, Period[]>> = {}): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = periodsToBlocks(overrides[day] ?? base);

  return days;
}

describe('blocks <-> periods', () => {
  it('drops off blocks and ends a block where the next starts', () => {
    const blocks: ScheduleBlock[] = [
      { start: '00:00', target: 'off' },
      { start: '07:30', target: 21.5 },
      { start: '22:00', target: 'off' },
    ];
    expect(blocksToPeriods(blocks)).toEqual([
      p(450, 1320, 21.5),
    ]);
  });

  it('keeps neighbouring heating blocks as separate periods; the last runs to 24:00', () => {
    const blocks: ScheduleBlock[] = [
      { start: '00:00', target: 17 },
      { start: '06:00', target: 21, respect_presence: false },
    ];
    expect(blocksToPeriods(blocks)).toEqual([
      p(0, 360, 17),
      p(360, 1440, 21, false),
    ]);
  });

  it('writes off blocks for gaps and at 00:00, none at 24:00 or between touching periods', () => {
    expect(periodsToBlocks([
      p(450, 1320),
      p(1320, 1440, 18),
    ])).toEqual([
      { start: '00:00', target: 'off' },
      { start: '07:30', target: 21 },
      { start: '22:00', target: 18 },
    ]);
    expect(periodsToBlocks([
      p(0, 360),
      p(480, 600, 19, false),
    ])).toEqual([
      { start: '00:00', target: 21 },
      { start: '06:00', target: 'off' },
      { start: '08:00', target: 19, respect_presence: false },
      { start: '10:00', target: 'off' },
    ]);
  });

  it('writes a single off block for an empty day', () => {
    expect(periodsToBlocks([])).toEqual([
      { start: '00:00', target: 'off' },
    ]);
    expect(blocksToPeriods([
      { start: '00:00', target: 'off' },
    ])).toEqual([]);
  });

  it('omits respect_presence when true', () => {
    expect('respect_presence' in periodsToBlocks([
      p(0, 60),
    ])[0]).toBe(false);
  });

  it('round-trips normalised blocks as identity', () => {
    const samples: ScheduleBlock[][] = [
      [
        { start: '00:00', target: 'off' },
      ],
      [
        { start: '00:00', target: 20 },
      ],
      [
        { start: '00:00', target: 'off' },
        { start: '06:00', target: 20 },
      ],
      [
        { start: '00:00', target: 17 },
        { start: '06:30', target: 'off' },
        { start: '17:00', target: 21, respect_presence: false },
        { start: '23:45', target: 'off' },
      ],
      [
        { start: '00:00', target: 17 },
        { start: '06:00', target: 21 },
        { start: '12:00', target: 19 },
      ],
    ];
    for (const blocks of samples)
      expect(periodsToBlocks(blocksToPeriods(blocks))).toEqual(blocks);
  });

  it('normalises redundant off blocks', () => {
    expect(
      normaliseBlocks([
        { start: '00:00', target: 'off' },
        { start: '05:00', target: 'off' },
        { start: '08:00', target: 20 },
      ]),
    ).toEqual([
      { start: '00:00', target: 'off' },
      { start: '08:00', target: 20 },
    ]);
  });

  it('resolves the copy:<day> shorthand', () => {
    const input = {
      mon: [
        { start: '00:00', target: 20 },
      ],
      tue: 'copy:mon',
      wed: 'copy:tue',
      thu: 'copy:thu',
      fri: 'copy:mon',
      sat: [
        { start: '00:00', target: 'off' },
      ],
      sun: 'copy:sat',
    } as ScheduleDaysInput;
    const days = resolveDaysInput(input);
    expect(days.tue).toEqual([
      { start: '00:00', target: 20 },
    ]);
    expect(days.tue).not.toBe(days.mon);
    expect(days.wed).toEqual([
      { start: '00:00', target: 20 },
    ]);
    expect(days.thu).toEqual([
      { start: '00:00', target: 'off' },
    ]);
    expect(days.sun).toEqual(days.sat);
  });
});

describe('read helpers', () => {
  it('finds gaps', () => {
    expect(periodGaps([])).toEqual([
      { start: 0, end: 1440 },
    ]);
    expect(periodGaps([
      p(0, 600),
      p(600, 1440),
    ])).toEqual([]);
    expect(periodGaps([
      p(450, 1320),
    ])).toEqual([
      { start: 0, end: 450 },
      { start: 1320, end: 1440 },
    ]);
  });

  it('formats durations', () => {
    expect(formatDuration(870)).toBe('14 h 30 min');
    expect(formatDuration(120)).toBe('2 h');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(0)).toBe('0 min');
    expect(totalMinutes([
      p(450, 1320),
    ])).toBe(870);
    expect(formatHeatingTotal([
      p(450, 1320),
    ])).toBe('14 h 30 min');
    expect(formatHeatingTotal([])).toBe('Off all day');
    expect(formatTime(1440)).toBe('24:00');
    expect(formatTime(450)).toBe('07:30');
  });

  it('maps temperatures to bands', () => {
    expect(temperatureBand(5)).toBe('frost');
    expect(temperatureBand(12)).toBe('frost');
    expect(temperatureBand(12.5)).toBe('eco');
    expect(temperatureBand(18)).toBe('eco');
    expect(temperatureBand(18.5)).toBe('comfort');
    expect(temperatureBand(21.5)).toBe('comfort');
    expect(temperatureBand(22)).toBe('warm');
    expect(temperatureBand(25)).toBe('warm');
    expect(temperatureBand('off')).toBe('off');
  });

  it('clamps targets to 5..25 in 0.5 steps', () => {
    expect(clampPeriodTarget(3)).toBe(5);
    expect(clampPeriodTarget(30)).toBe(25);
    expect(clampPeriodTarget(19.3)).toBe(19.5);
  });
});

describe('add', () => {
  it('puts 2 h at 19 degrees centred in the largest gap', () => {
    const edit = addInLargestGap([
      p(450, 1320),
    ]);
    // Gaps 0-450 (7.5 h) and 1320-1440 (2 h): the first is largest; centred start (450-120)/2 = 165.
    expect(edit?.periods[0]).toEqual(p(165, 285, 19));
    expect(edit?.index).toBe(0);
    expect(edit?.periods.length).toBe(2);
  });

  it('adds a full day when the day is empty', () => {
    expect(addInLargestGap([])?.periods).toEqual([
      p(660, 780, 19),
    ]);
  });

  it('is a no-op when the largest gap is under 30 minutes', () => {
    expect(addInLargestGap([
      p(15, 1425),
    ])).toBeNull();
    expect(addInLargestGap([
      p(0, 600),
      p(615, 1440),
    ])).toBeNull();
  });

  it('takes a 30-minute gap whole and rounds the start up to the grid', () => {
    expect(addInLargestGap([
      p(0, 600),
      p(630, 1440),
    ])?.periods[1]).toEqual(p(600, 630, 19));
    // gap 0-135 -> length 120, start ceil(7.5)=15 -> 15..135
    expect(addInLargestGap([
      p(135, 1440),
    ])?.periods[0]).toEqual(p(15, 135, 19));
  });

  it('adds at a tapped time, centred and fitted into the gap', () => {
    expect(addAtTime([
      p(450, 1320),
    ], 1380)?.periods[1]).toEqual(p(1320, 1440, 19));
    expect(addAtTime([
      p(450, 1320),
    ], 240)?.periods[0]).toEqual(p(180, 300, 19));
    expect(addAtTime([], 0)?.periods[0]).toEqual(p(0, 120, 19));
    expect(addAtTime([], 1440)?.periods[0]).toEqual(p(1320, 1440, 19));
    expect(addAtTime([
      p(450, 1320),
    ], 100)?.index).toBe(0);
  });

  it('ignores a tap inside a period or in a gap under 30 minutes', () => {
    expect(addAtTime([
      p(450, 1320),
    ], 600)).toBeNull();
    expect(addAtTime([
      p(0, 600),
      p(615, 1440),
    ], 607)).toBeNull();
  });

  it('refuses to build a day with more than 24 blocks', () => {
    const many = Array.from({ length: 12 }, (_v, i) => p(i * 30, i * 30 + 15));
    expect(periodsToBlocks(many).length).toBe(24);
    expect(addAtTime(many, 1000)).toBeNull();
    expect(addInLargestGap(many)).toBeNull();
    expect(canSplit(many, 0)).toBe(false);
  });
});

describe('move and clamp', () => {
  const periods = [
    p(120, 360),
    p(480, 720),
  ];

  it('reports bounds', () => {
    expect(periodBounds(periods, 0)).toEqual({ startMin: 0, startMax: 345, endMin: 135, endMax: 480 });
    expect(periodBounds(periods, 1)).toEqual({ startMin: 360, startMax: 705, endMin: 495, endMax: 1440 });
    expect(periodBounds(periods, 2)).toBeNull();
  });

  it('clamps start to the previous end, 00:00 and the minimum length', () => {
    expect(moveStart(periods, 1, 100)?.periods[1].start).toBe(360);
    expect(moveStart(periods, 0, -50)?.periods[0].start).toBe(0);
    expect(moveStart(periods, 0, 9999)?.periods[0].start).toBe(345);
    expect(moveStart(periods, 0, 130)?.periods[0].start).toBe(135);
  });

  it('clamps end to the next start, 24:00 and the minimum length', () => {
    expect(moveEnd(periods, 0, 999)?.periods[0].end).toBe(480);
    expect(moveEnd(periods, 1, 9999)?.periods[1].end).toBe(1440);
    expect(moveEnd(periods, 0, 0)?.periods[0].end).toBe(135);
  });

  it('does not mutate and returns null when nothing changes', () => {
    const copy = JSON.stringify(periods);
    expect(moveStart(periods, 0, 120)).toBeNull();
    expect(moveEnd(periods, 1, 721)).toBeNull();
    moveEnd(periods, 0, 400);
    expect(JSON.stringify(periods)).toBe(copy);
    expect(moveStart(periods, 5, 0)).toBeNull();
  });
});

describe('target and presence', () => {
  it('sets targets in 0.5 steps within 5..25', () => {
    const periods = [
      p(0, 60, 24.5),
    ];
    expect(setTarget(periods, 0, 30)?.periods[0].target).toBe(25);
    expect(setTarget(periods, 0, 1)?.periods[0].target).toBe(5);
    expect(stepTarget(periods, 0, 1)?.periods[0].target).toBe(25);
    expect(stepTarget([
      p(0, 60, 25),
    ], 0, 1)).toBeNull();
    expect(stepTarget([
      p(0, 60, 5),
    ], 0, -1)).toBeNull();
    expect(stepTarget(periods, 0, -1)?.periods[0].target).toBe(24);
  });

  it('sets respect presence', () => {
    expect(setRespectPresence([
      p(0, 60),
    ], 0, false)?.periods[0].respectPresence).toBe(false);
    expect(setRespectPresence([
      p(0, 60),
    ], 0, true)).toBeNull();
  });
});

describe('split', () => {
  it('defaults to the midpoint rounded to 15 and selects the first half', () => {
    const edit = splitPeriod([
      p(450, 1320, 21.5, false),
    ], 0);
    // (450 + 1320) / 2 = 885
    expect(edit?.periods).toEqual([
      p(450, 885, 21.5, false),
      p(885, 1320, 21.5, false),
    ]);
    expect(edit?.index).toBe(0);
    expect(defaultSplitAt([
      p(0, 60),
    ], 0)).toBe(30);
    expect(defaultSplitAt([
      p(0, 45),
    ], 0)).toBe(30);
  });

  it('honours allowed bounds only', () => {
    const periods = [
      p(600, 700),
    ];
    expect(splitPoints(periods, 0)).toEqual([
      615,
      630,
      645,
      660,
      675,
    ]);
    expect(splitPeriod(periods, 0, 600)).toBeNull();
    expect(splitPeriod(periods, 0, 700)).toBeNull();
    expect(splitPeriod(periods, 0, 615)?.periods[0]).toEqual(p(600, 615));
    expect(splitPeriod(periods, 0, 685)).toBeNull();
  });

  it('cannot split a period under 30 minutes', () => {
    expect(canSplit([
      p(0, 15),
    ], 0)).toBe(false);
    expect(canSplit([
      p(0, 30),
    ], 0)).toBe(true);
    expect(splitPeriod([
      p(0, 15),
    ], 0)).toBeNull();
    expect(defaultSplitAt([
      p(0, 15),
    ], 0)).toBeNull();
    expect(canSplit([
      p(0, 60),
    ], 3)).toBe(false);
  });
});

describe('merge', () => {
  const periods = [
    p(120, 360, 17),
    p(480, 720, 21, false),
    p(900, 1200, 19),
  ];

  it('merged period keeps THIS period values', () => {
    const prev = mergeWithPrevious(periods, 1);
    expect(prev?.periods).toEqual([
      p(120, 720, 21, false),
      p(900, 1200, 19),
    ]);
    expect(prev?.index).toBe(0);
    const next = mergeWithNext(periods, 1);
    expect(next?.periods).toEqual([
      p(120, 360, 17),
      p(480, 1200, 21, false),
    ]);
    expect(next?.index).toBe(1);
  });

  it('reports the merged range and needs a neighbour', () => {
    expect(mergedRange(periods, 1, -1)).toEqual({ start: 120, end: 720 });
    expect(mergedRange(periods, 1, 1)).toEqual({ start: 480, end: 1200 });
    expect(mergedRange(periods, 0, -1)).toBeNull();
    expect(mergedRange(periods, 2, 1)).toBeNull();
    expect(mergeWithPrevious(periods, 0)).toBeNull();
    expect(mergeWithNext(periods, 2)).toBeNull();
  });
});

describe('delete', () => {
  it('removes the period and leaves a gap', () => {
    const edit = deletePeriod([
      p(0, 60),
      p(120, 180),
    ], 0);
    expect(edit?.periods).toEqual([
      p(120, 180),
    ]);
    expect(edit?.index).toBeNull();
    expect(deletePeriod([
      p(0, 60),
    ], 4)).toBeNull();
  });
});

describe('copy', () => {
  const base = [
    p(450, 1320),
  ];
  it('replaces target days and reports no change when equal', () => {
    const days = week(base, { thu: [
      p(180, 390),
    ] });
    const copied = copyDayToDays(days, 'thu', [
      'mon',
      'tue',
      'thu',
    ]);
    expect(copied.mon).toEqual(days.thu);
    expect(copied.tue).toEqual(days.thu);
    expect(copied.wed).toBe(days.wed);
    expect(copied.mon).not.toBe(days.thu);
    expect(copyDayToDays(days, 'mon', [
      'tue',
    ])).toBe(days);
  });

  it('shortcut pills match the chosen set minus the source', () => {
    const [
      weekdays,
      weekend,
      all,
    ] = COPY_SHORTCUTS;
    expect(copyShortcutSelected(weekdays, [
      'tue',
      'wed',
      'thu',
      'fri',
    ], 'mon')).toBe(true);
    expect(copyShortcutSelected(weekdays, [
      'tue',
    ], 'mon')).toBe(false);
    expect(copyShortcutSelected(weekend, [
      'sat',
      'sun',
    ], 'mon')).toBe(true);
    expect(copyShortcutSelected(all, [
      ...WEEKDAYS.slice(1),
    ], 'mon')).toBe(true);
    expect(copyShortcutSelected(all, [], 'mon')).toBe(false);
  });
});

describe('repeat', () => {
  const base = [
    p(450, 1320),
  ];

  it('derives the type from the week', () => {
    expect(deriveRepeat(week(base))).toBe('all');
    expect(deriveRepeat(week(base, { sat: [
      p(510, 1380),
    ], sun: [
      p(510, 1380),
    ] }))).toBe('split');
    expect(deriveRepeat(week(base, { sat: [
      p(510, 1380),
    ] }))).toBe('each');
    expect(deriveRepeat(week(base, { wed: [
      p(0, 60),
    ] }))).toBe('each');
    expect(deriveRepeat(week(base, { sat: [
      p(510, 1380),
    ], sun: [
      p(510, 1380),
    ], mon: [
      p(0, 60),
    ] }))).toBe('each');
  });

  it('sees a presence difference as different', () => {
    expect(deriveRepeat(week(base, { sun: [
      p(450, 1320, 21, false),
    ] }))).toBe('each');
  });

  it('builds groups', () => {
    expect(repeatGroups('all').map(g => g.days.length)).toEqual([
      7,
    ]);
    expect(repeatGroups('split').map(g => g.days.join(','))).toEqual([
      'mon,tue,wed,thu,fri',
      'sat,sun',
    ]);
    expect(repeatGroups('each').length).toBe(7);
    expect(repeatGroups('each')[2].days).toEqual([
      'wed',
    ]);
    expect(groupIndexOf('all', 'sun')).toBe(0);
    expect(groupIndexOf('split', 'fri')).toBe(0);
    expect(groupIndexOf('split', 'sat')).toBe(1);
    expect(groupIndexOf('each', 'thu')).toBe(3);
  });

  it('edits the first day and writes the result to every day of the group', () => {
    const days = week(base, { sat: [
      p(0, 60),
    ], sun: [
      p(0, 60),
    ] });
    const group = repeatGroups('split')[0];
    const result = editGroup(days, group, periods => setTarget(periods, 0, 23));
    for (const day of group.days)
      expect(blocksToPeriods(result!.days[day])).toEqual([
        p(450, 1320, 23),
      ]);

    expect(result!.days.sat).toBe(days.sat);
    expect(result!.index).toBe(0);
    expect(blocksToPeriods(days.mon)[0].target).toBe(21);
  });

  it('detects differing days and makes them match on edit; viewing changes nothing', () => {
    const days = week(base, { wed: [
      p(0, 60, 17),
    ] });
    const group = repeatGroups('all')[0];
    expect(groupDiffers(days, group)).toBe(true);
    expect(groupPeriods(days, group)).toEqual(base);
    const result = editGroup(days, group, periods => setTarget(periods, 0, 22));
    expect(groupDiffers(result!.days, group)).toBe(false);
    expect(blocksToPeriods(result!.days.wed)).toEqual([
      p(450, 1320, 22),
    ]);
  });

  it('makes differing days match even when the edit alone is a no-op on the first day only if some day changes', () => {
    const days = week(base, { wed: [
      p(0, 60, 17),
    ] });
    const group = repeatGroups('all')[0];
    // setTarget to the same value is a no-op for the first day: nothing is written.
    expect(editGroup(days, group, periods => setTarget(periods, 0, 21))).toBeNull();
  });

  it('returns null for a no-op operation', () => {
    expect(editGroup(week(base), repeatGroups('all')[0], () => null)).toBeNull();
  });
});

describe('week flags', () => {
  const base = [
    p(450, 1320),
  ];

  it('flags days without heating', () => {
    const flags = weekFlags(week(base, { tue: [] }), 'each');
    expect(flags.tue.noHeating).toBe(true);
    expect(flags.mon.noHeating).toBe(false);
    expect(flags.tue.differs).toBe(false);
  });

  it('flags differing days only when Repeat is not Each day', () => {
    const days = week(base, { wed: [
      p(0, 60),
    ], sun: [
      p(0, 60),
    ] });
    const split = weekFlags(days, 'split');
    expect(split.wed.differs).toBe(true);
    expect(split.mon.differs).toBe(false);
    expect(split.sat.differs).toBe(false);
    expect(split.sun.differs).toBe(true);
    expect(weekFlags(days, 'all').sun.differs).toBe(true);
    expect(weekFlags(days, 'each').wed.differs).toBe(false);
  });

  it('lists the bands in use in band order', () => {
    expect(weekBands(week([
      p(0, 60, 22),
      p(120, 180, 10),
    ], { tue: [
      p(0, 60, 16),
    ] }))).toEqual([
      'frost',
      'eco',
      'warm',
    ]);
    expect(weekBands(week([]))).toEqual([]);
  });
});

describe('history', () => {
  it('starts empty and cannot undo', () => {
    const history = emptyHistory<number>();
    expect(canUndo(history)).toBe(false);
    expect(undo(history, 0)).toBeNull();
  });

  it('records each step and undoes in reverse order without mutating', () => {
    const empty = emptyHistory<number>();
    const one = pushHistory(empty, 1);
    const two = pushHistory(one, 2);
    expect(empty.past).toEqual([]);
    expect(canUndo(two)).toBe(true);
    const first = undo(two, 3);
    expect(first?.state).toBe(2);
    const second = undo(first!.history, 2);
    expect(second?.state).toBe(1);
    expect(canUndo(second!.history)).toBe(false);
    expect(two.past).toEqual([
      1,
      2,
    ]);
  });

  it('records a drag as one step, only when it changed something', () => {
    const equal = (a: number, b: number): boolean => a === b;
    const history = emptyHistory<number>();
    expect(pushIfChanged(history, 5, 5, equal)).toBe(history);
    expect(pushIfChanged(history, 5, 9, equal).past).toEqual([
      5,
    ]);
  });

  it('clears and caps', () => {
    let history = emptyHistory<number>();
    for (let i = 0; i < MAX_HISTORY + 5; i++)
      history = pushHistory(history, i);

    expect(history.past.length).toBe(MAX_HISTORY);
    expect(history.past[0]).toBe(5);
    expect(canUndo(clearHistory())).toBe(false);
  });
});

describe('24-block limit for move and delete', () => {
  // Leading off + 12 periods (the first two touching) + 10 gaps + trailing off = 24 blocks.
  const day = [
    p(15, 45),
    p(45, 75),
    ...Array.from({ length: 10 }, (_v, i) => p(215 + i * 100, 245 + i * 100)),
  ];

  it('is exactly at the limit', () => {
    expect(periodsToBlocks(day).length).toBe(24);
  });

  it('refuses a move that opens a gap beyond 24 blocks', () => {
    expect(moveEnd(day, 0, 30)).toBeNull();
    expect(moveStart(day, 1, 60)).toBeNull();
  });

  it('allows edits that add no block', () => {
    expect(moveStart(day, 0, 30)).not.toBeNull();
    expect(moveEnd(day, 2, 260)).not.toBeNull();
    // Deleting removes a block as it opens a gap, so the count never grows.
    expect(deletePeriod(day, 0)).not.toBeNull();
    expect(periodsToBlocks(deletePeriod(day, 1)!.periods).length).toBeLessThanOrEqual(24);
  });
});
