// Public API of the schedule feature: the pieces a later package may embed (a day strip, the week overview, the
// boundary-drag strip) and the pure schedule model they share. Screens outside `features/schedule/` import from here.
export { DayStripComponent } from './day-strip/day-strip.component';
export { WeekOverviewComponent } from './week-overview/week-overview.component';
export { BoundaryStripComponent } from './boundary-strip/boundary-strip.component';
export type { BoundaryMove } from './boundary-strip/boundary-strip.component';
export { ScheduleDraft } from './model/schedule-draft';
export { ScheduleFormatService, SCHEDULE_LOCALE } from './model/schedule-format.service';
export type { BlockView } from './model/day-ops';
export {
  canMerge,
  copyDay,
  deleteBlock,
  mergeBlocks,
  moveBoundary,
  setBlockTarget,
  splitBlock,
  stepTarget,
  toBlockViews,
} from './model/day-ops';
export { DAY_MINUTES, GRID_MINUTES, MIN_BLOCK_MINUTES, TARGET_STEP, haNow } from './model/time';
