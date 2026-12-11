// Public API of the schedule feature: the pieces a later package may embed (the 24-hour bar, the periods list, the
// week overview) and the pure schedule model they share. Screens outside `features/schedule/` import from here.
export { DayBarComponent } from './day-bar/day-bar.component';
export type { BarEdge, BarEdgeMove } from './day-bar/day-bar.component';
export { PeriodListComponent } from './period-list/period-list.component';
export { WeekOverviewComponent } from './week-overview/week-overview.component';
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
