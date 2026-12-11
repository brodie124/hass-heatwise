// S-03 Schedule editor (IR-18: externalised strings). Room, zone and device names are user data: interpolate as text only.

const VIOLATIONS: Record<string, string> = {
  'SCH-1': 'A day needs between 1 and 24 blocks.',
  'SCH-2': 'The first block of a day must start at midnight.',
  'SCH-3': 'Blocks must start in time order.',
  'SCH-4': 'Blocks must start on a 15-minute step.',
  'SCH-5': 'The temperature is outside the allowed range or not a 0.5 step.',
  'SCH-6': 'The target must be a temperature or Off.',
};

function violationText(rule: string): string {
  const normalised = rule.trim().toUpperCase().replace('_', '-');
  return VIOLATIONS[normalised] ?? `This block was rejected (${rule}).`;
}

export const SCHEDULE_STRINGS = {
  title: 'Schedule',
  subtitle: 'Schedule',
  dayView: (dayName: string) => `${dayName} schedule`,
  // Week overview
  weekOverviewLabel: 'Weekly schedule: one strip per day. Choose a day to edit it.',
  openDay: (dayName: string) => `Open ${dayName}`,
  // The button's name starts with the day label the strip shows ("Tue"): WCAG 2.5.3 Label in Name, a whole word of it.
  dayStripName: (shownLabel: string, spoken: string) => `${shownLabel}, ${spoken}`,
  legend: 'Colour scale',
  legendLow: (value: string) => `Coolest ${value}`,
  legendHigh: (value: string) => `Warmest ${value}`,
  legendOff: 'Off',
  nowMarker: 'Now',
  timeAxisLabel: 'Time of day, 0 to 24 hours',
  timeZoneNote: (zone: string) => `Times shown in Home Assistant's time zone (${zone})`,
  dayHasProblem: 'Has a problem to fix',
  // Day strip summaries (screen readers)
  blockSummary: (start: string, end: string, target: string, ignoresPresence = false) =>
    `${start} to ${end}, ${target}${ignoresPresence ? ', ignores presence' : ''}`,
  moreOptions: 'More options',
  ignoresPresenceChip: 'Ignores presence',
  respectPresenceLabel: "Only when someone's home",
  respectPresenceOn: (awayTemp: string | null) =>
    awayTemp === null
      ? "Lowers to the away temperature while everyone's away"
      : `Drops to ${awayTemp} while everyone's away`,
  respectPresenceOff: (target: string) => `Heats to ${target} even when everyone's away`,
  daySummary: (dayName: string, blocks: string) => `${dayName}: ${blocks}`,
  // Day editor
  allDays: 'All days',
  dayPicker: 'Day',
  copyTo: 'Copy to…',
  undo: 'Undo',
  undoLabel: 'Undo last change',
  editHint:
    'Drag a boundary, or focus it and use the arrow keys to move it in 15-minute steps. Tap a block to edit it.',
  readOnlyHint: 'View only: schedules can be edited by a Home Assistant administrator.',
  blocksHeading: 'Blocks',
  blockRow: (start: string, end: string) => `${start}–${end}`,
  // "Split at HH:MM": the strip's add control names the exact time of the boundary it will add (issue 4, IR-16).
  splitAtTime: (time: string) => `Split at ${time}`,
  splitStripHint:
    'Point or press on the bar to choose the time, or use the left and right arrow keys, then press Enter.',
  splitFull: 'A day can have at most 24 blocks.',
  boundaryAdded: (time: string) => `Boundary added at ${time}`,
  boundaryLabel: (before: number, after: number) => `Boundary between block ${before} and block ${after}`,
  boundaryValue: (time: string) => time,
  firstBlockFixed: 'The first block always starts at midnight.',
  sameTargetNext: 'Same temperature as the next block',
  // Block sheet
  blockTitle: (start: string, end: string) => `Block ${start}–${end}`,
  targetMode: 'Heating',
  modeTemperature: 'Temperature',
  modeOff: 'Off',
  targetValue: (value: string) => `Target ${value}`,
  decrease: 'Lower by 0.5',
  increase: 'Raise by 0.5',
  startTime: 'Start',
  endTime: 'End',
  fixedStart: 'Midnight (fixed)',
  fixedEnd: 'Midnight (fixed)',
  split: 'Split',
  splitDisclosure: 'Split this block…',
  splitTitle: 'Split this block',
  splitBack: 'Back',
  splitAt: 'Split at',
  splitHint: 'Adds a boundary; both parts keep this temperature.',
  splitHintFull: 'A day can have at most 24 blocks.',
  merge: 'Merge',
  mergePrevious: 'Merge with previous',
  mergeNext: 'Merge with next',
  deleteBlock: 'Delete block',
  deleteHint: 'The block merges into the previous one (the first block merges into the next).',
  done: 'Done',
  // Copy sheet
  copyTitle: (dayName: string) => `Copy ${dayName} to…`,
  copyWeekdays: 'Weekdays',
  copyWeekend: 'Weekend',
  copyAllDays: 'All days',
  copyConfirm: 'Copy',
  copyNone: 'Choose at least one day.',
  copied: (days: string) => `Copied to ${days}`,
  copyUndo: 'Undo',
  // Save, discard, status
  save: 'Save',
  saving: 'Saving',
  saved: 'Schedule saved',
  cancel: 'Cancel',
  cancelDiscardTitle: 'Discard changes?',
  cancelDiscardMessage: 'Your edits to this schedule will be lost.',
  unsavedBadge: 'Unsaved changes',
  noChanges: 'No changes',
  // Load states
  loading: 'Loading schedule',
  loadFailedTitle: 'The schedule could not be loaded',
  loadFailedMessage: 'Check the connection and try again.',
  roomMissingTitle: 'This room no longer exists',
  roomMissingMessage: 'It may have been archived or removed.',
  backToHome: 'Back to Home',
  // Server answers
  invalidTitle: 'The schedule was not saved',
  invalidMessage: 'Home Assistant rejected some blocks. Fix them and save again; your edits are kept.',
  violationLine: (dayName: string, block: number, rule: string) => `${dayName}, block ${block}: ${violationText(rule)}`,
  conflictBanner: 'This schedule was changed elsewhere',
  conflictResolve: 'Resolve',
  conflictTitle: 'This schedule was changed elsewhere',
  conflictMessage:
    'Another administrator or an import changed it while you were editing. Reload shows the current schedule and drops '
    + 'your edits. Overwrite saves your version over it.',
  conflictReload: 'Reload',
  conflictOverwrite: 'Overwrite',
  conflictKeep: 'Keep editing',
  reloaded: 'Showing the current schedule',
  // Redesigned screen (v1.1): nav, Repeat, day picker, 24-hour bar, periods list, week overview
  backFallback: 'Back',
  repeat: 'Repeat',
  repeatMenu: 'Repeat',
  repeatOptions: {
    all: { label: 'Same every day', detail: 'One schedule for the whole week', value: 'Every day' },
    split: { label: 'Weekdays & weekend', detail: 'Mon\u2013Fri, then Sat\u2013Sun', value: 'Weekdays & weekend' },
    each: { label: 'Different each day', detail: 'Set every day separately', value: 'Each day' },
  },
  daysGroup: 'Days',
  groupEveryDay: 'Every day',
  groupWeekdays: 'Weekdays',
  groupWeekend: 'Weekend',
  weekdaysDetail: 'Mon\u2013Fri',
  weekendDetail: 'Sat\u2013Sun',
  discardMessage: (room: string | null) =>
    room === null ? 'Your edits to this schedule haven\u2019t been saved.' : `Your edits to the ${room} schedule haven\u2019t been saved.`,
  barLabel: 'Heating periods over 24 hours',
  barHintIdle: 'Tap a period to adjust it, or a gap to add one',
  barHintSelected: (range: string) => `${range}  Drag the ends to adjust`,
  editPeriod: 'Edit period',
  handleStart: 'Start time',
  handleEnd: 'End time',
  barPeriod: (start: string, end: string, temperature: string) =>
    `${start} to ${end}, ${temperature} degrees. Adjust on the bar`,
  barGap: (start: string, end: string) => `Off ${start} to ${end}. Add heating here`,
  nowLine: 'Now',
  periodRow: (start: string, end: string, temperature: string, homeOnly: boolean) =>
    `${start} to ${end}, ${temperature} degrees${homeOnly ? ', only when someone is home' : ''}. Edit`,
  periodRange: (start: string, end: string) => `${start} \u2013 ${end}`,
  whenHome: 'When home',
  offAllDay: 'Off all day',
  addPeriod: 'Add heating period',
  copyDayTo: (dayName: string) => `Copy ${dayName} to other days`,
  footerDiffer: 'These days currently differ. Editing here makes them all match.',
  footerHeating: (duration: string) => `Heating is off outside these times, ${duration} a day.`,
  footerEmpty: 'Add a period to heat this room.',
  weekHeader: 'This week',
  weekNoHeating: 'No heating',
  weekDiffers: 'Differs',
  weekProblem: 'Has a problem',
  weekRow: (dayName: string, summary: string, flag: string | null) =>
    `${dayName}, ${summary}${flag === null ? '' : `, ${flag}`}. Open`,
  weekPeriod: (start: string, end: string, temperature: string) => `${start} to ${end} at ${temperature} degrees`,
  weekNone: 'no heating',
  bandNames: { frost: 'Frost', eco: 'Eco', comfort: 'Comfort', warm: 'Warm' },
  periodDeleted: 'Period deleted',
  copiedDays: (count: number) => `Copied to ${count} ${count === 1 ? 'day' : 'days'}`,
};
