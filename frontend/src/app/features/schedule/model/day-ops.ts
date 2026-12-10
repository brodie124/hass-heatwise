import { Target, WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleBlock, ScheduleDays } from '../../../core/api/models/config';
import {
  DAY_MINUTES,
  GRID_MINUTES,
  MAX_BLOCKS_PER_DAY,
  MIN_BLOCK_MINUTES,
  TARGET_STEP,
  clamp,
  parseTime,
  snapToGrid,
  toWireTime,
} from './time';

// One block of a day as the strips draw it: minutes since midnight, `end` is the next block's start (or 24:00).
export interface BlockView {
  start: number;
  end: number;
  target: Target;
  // False when the block heats to its target even while the house is Away.
  respectPresence: boolean;
}

export function toBlockViews(blocks: readonly ScheduleBlock[]): BlockView[] {
  return blocks.map((block, i) => ({
    start: parseTime(block.start),
    end: i + 1 < blocks.length ? parseTime(blocks[i + 1].start) : DAY_MINUTES,
    target: block.target,
    respectPresence: block.respect_presence !== false,
  }));
}

export function sameTarget(a: Target, b: Target): boolean {
  return a === b;
}

// Pure operations on one day's block list (09 SCH-1..SCH-7). Each returns a new list, or the same list object when
// the request is not allowed or changes nothing, so callers can detect a no-op with `===`. The editor uses them so
// that an invalid schedule cannot be built (S-03 Validation); the server stays authoritative.

// Moves the boundary at the start of block `index` (index >= 1). Snaps to the grid and cannot cross a neighbouring
// boundary: at least one grid step stays on both sides (SCH-3, SCH-4). The ends 00:00 and 24:00 do not move.
export function moveBoundary(
  blocks: readonly ScheduleBlock[],
  index: number,
  minutes: number,
): readonly ScheduleBlock[] {
  if (index < 1 || index >= blocks.length)
    return blocks;

  const views = toBlockViews(blocks);
  const low = views[index - 1].start + MIN_BLOCK_MINUTES;
  const high = views[index].end - MIN_BLOCK_MINUTES;
  const next = clamp(snapToGrid(minutes), low, high);
  if (next === views[index].start)
    return blocks;

  return blocks.map((block, i) => (i === index ? { ...block, start: toWireTime(next) } : block));
}

// The range a boundary may take: used for the slider's aria-valuemin / aria-valuemax and by the time pickers.
export function boundaryRange(blocks: readonly ScheduleBlock[], index: number): { min: number; max: number } | null {
  if (index < 1 || index >= blocks.length)
    return null;

  const views = toBlockViews(blocks);
  return { min: views[index - 1].start + MIN_BLOCK_MINUTES, max: views[index].end - MIN_BLOCK_MINUTES };
}

// Grid times at which block `index` can be split (strictly inside the block, one grid step from both ends). A full
// day (SCH-1: at most 24 blocks) offers none.
export function splitPoints(blocks: readonly ScheduleBlock[], index: number): number[] {
  const view = toBlockViews(blocks)[index];
  if (view === undefined || blocks.length >= MAX_BLOCKS_PER_DAY)
    return [];

  const points: number[] = [];
  for (let at = view.start + MIN_BLOCK_MINUTES; at <= view.end - MIN_BLOCK_MINUTES; at += GRID_MINUTES)
    points.push(at);

  return points;
}

// Every grid time at which the day can take a new boundary, ascending (the strip's "Split at" control walks these).
export function daySplitPoints(blocks: readonly ScheduleBlock[]): number[] {
  return blocks.flatMap((_block, index) => splitPoints(blocks, index));
}

// The point closest to `minutes` (the earlier one on a tie); null when there is none.
export function nearestPoint(points: readonly number[], minutes: number): number | null {
  let best: number | null = null;
  for (const point of points) {
    if (best === null || Math.abs(point - minutes) < Math.abs(best - minutes))
      best = point;
  }

  return best;
}

// The next point after (direction 1) or before (-1) `from`; stays on the first/last point at the ends.
export function stepPoint(points: readonly number[], from: number, direction: -1 | 1): number | null {
  if (points.length === 0)
    return null;

  if (direction === 1)
    return points.find(point => point > from) ?? points[points.length - 1];

  return [
    ...points,
  ].reverse().find(point => point < from) ?? points[0];
}

// The middle of the block, on the grid (S-03 "adds a boundary in the middle of the block").
export function middleSplit(blocks: readonly ScheduleBlock[], index: number): number | null {
  const view = toBlockViews(blocks)[index];
  if (view === undefined)
    return null;

  const points = splitPoints(blocks, index);
  if (points.length === 0)
    return null;

  const middle = snapToGrid((view.start + view.end) / 2);
  return clamp(middle, points[0], points[points.length - 1]);
}

// Adds a boundary inside block `index`; both halves keep the block's target (SCH-7 allows equal neighbours).
export function splitBlock(blocks: readonly ScheduleBlock[], index: number, at?: number): readonly ScheduleBlock[] {
  const view = toBlockViews(blocks)[index];
  const points = splitPoints(blocks, index);
  if (view === undefined || points.length === 0)
    return blocks;

  const when = at === undefined ? middleSplit(blocks, index) : snapToGrid(at);
  if (when === null || !points.includes(when))
    return blocks;

  return [
    ...blocks.slice(0, index + 1),
    // Both halves keep the block's target and its presence setting.
    { start: toWireTime(when), target: view.target, ...presenceKey(blocks[index]) },
    ...blocks.slice(index + 1),
  ];
}

// Delete: the block merges into the previous one; the first block merges into the next (the next one then starts at
// 00:00, SCH-2). The last remaining block cannot be deleted (SCH-1: 1 to 24 blocks).
export function deleteBlock(blocks: readonly ScheduleBlock[], index: number): readonly ScheduleBlock[] {
  if (blocks.length <= 1 || index < 0 || index >= blocks.length)
    return blocks;

  if (index === 0)
    return [
      { ...blocks[1], start: '00:00' },
      ...blocks.slice(2),
    ];

  return [
    ...blocks.slice(0, index),
    ...blocks.slice(index + 1),
  ];
}

// "Merge" is offered for two neighbours with the same target and is an explicit user action (S-03: never silent).
// `direction` -1 merges block `index` into the previous block, +1 merges the next block into this one.
export function mergeBlocks(
  blocks: readonly ScheduleBlock[],
  index: number,
  direction: -1 | 1,
): readonly ScheduleBlock[] {
  const other = index + direction;
  if (index < 0 || index >= blocks.length || other < 0 || other >= blocks.length)
    return blocks;

  // Blocks that differ in the presence setting do not merge: the surviving (earlier) block would silently win.
  if (
    !sameTarget(blocks[index].target, blocks[other].target)
    || (blocks[index].respect_presence !== false) !== (blocks[other].respect_presence !== false)
  )
    return blocks;

  return deleteBlock(blocks, Math.max(index, other));
}

export function canMerge(blocks: readonly ScheduleBlock[], index: number, direction: -1 | 1): boolean {
  return mergeBlocks(blocks, index, direction) !== blocks;
}

// The wire shape of the flag: the key is omitted when true (the default), `false` when the block ignores presence.
function presenceKey(block: ScheduleBlock): { respect_presence?: false } {
  return block.respect_presence === false ? { respect_presence: false } : {};
}

// Sets whether the block respects presence; true removes the key.
export function setBlockRespectPresence(
  blocks: readonly ScheduleBlock[],
  index: number,
  respect: boolean,
): readonly ScheduleBlock[] {
  if (index < 0 || index >= blocks.length || (blocks[index].respect_presence !== false) === respect)
    return blocks;

  return blocks.map((block, i) => {
    if (i !== index)
      return block;

    const rest = { ...block };
    delete rest.respect_presence;
    return respect ? rest : { ...rest, respect_presence: false };
  });
}

export function setBlockTarget(
  blocks: readonly ScheduleBlock[],
  index: number,
  target: Target,
): readonly ScheduleBlock[] {
  if (index < 0 || index >= blocks.length || sameTarget(blocks[index].target, target))
    return blocks;

  return blocks.map((block, i) => (i === index ? { ...block, target } : block));
}

// IR-04 / IR-05: 0.5 step inside the room's [min, max]; the step never leaves the range. Returns the numeric target
// that follows `current` by `direction` steps. Off steps up to the minimum and down to nothing (use Off explicitly).
export function stepTarget(current: Target, direction: -1 | 1, min: number, max: number): number {
  if (current === 'off')
    return clamp(min, min, max);

  const stepped = Math.round((current + direction * TARGET_STEP) / TARGET_STEP) * TARGET_STEP;
  return clamp(stepped, min, max);
}

export function clampTarget(target: number, min: number, max: number): number {
  return clamp(Math.round(target / TARGET_STEP) * TARGET_STEP, min, max);
}

// Copies the source day's blocks over each target day (S-03 "Copy to other days", 09 copy semantics: replace, no
// merge). Returns a new week, or the same object when nothing changes.
export function copyDay(days: ScheduleDays, from: Weekday, to: readonly Weekday[]): ScheduleDays {
  const source = days[from];
  const targets = to.filter(day => day !== from && !blocksEqual(days[day], source));
  if (targets.length === 0)
    return days;

  const next = { ...days };
  for (const day of targets)
    next[day] = source.map(block => ({ ...block }));

  return next;
}

export function blocksEqual(a: readonly ScheduleBlock[], b: readonly ScheduleBlock[]): boolean {
  return (
    a.length === b.length
    && a.every(
      (block, i) =>
        block.start === b[i].start
        && block.target === b[i].target
        && (block.respect_presence !== false) === (b[i].respect_presence !== false),
    )
  );
}

export function daysEqual(a: ScheduleDays, b: ScheduleDays): boolean {
  return WEEKDAYS.every(day => blocksEqual(a[day], b[day]));
}

export function cloneDays(days: ScheduleDays): ScheduleDays {
  const copy = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    copy[day] = days[day].map(block => ({ ...block }));

  return copy;
}
