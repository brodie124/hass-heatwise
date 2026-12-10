/*
 * Undo history of schedule states (immutable, framework-free). The caller keeps `history` next to its current state
 * (e.g. in a signal) and replaces it with each returned value. States are `ScheduleDays` but any type works.
 *
 * Rules (README §Undo): every edit is one step; a drag is ONE step; Repeat changes are not recorded; Save clears it.
 *
 * Public API
 *   ScheduleHistory<T>              { past: readonly T[] } (oldest first).
 *   emptyHistory()                  A history with nothing to undo.
 *   canUndo(history)                past.length > 0.
 *   pushHistory(history, before)    Records the state from BEFORE an edit. Keeps the last MAX_HISTORY (100) steps.
 *   pushIfChanged(history, before, after, equal)
 *                                   For gestures: capture `before` on pointer-down, call this once on release; records
 *                                   a step only when the drag really changed something.
 *   undo(history, current)          { state, history } with the last recorded state restored, or null when empty.
 *                                   (`current` is unused by the logic; it is accepted so call sites read symmetrically.)
 *   clearHistory()                  Same as emptyHistory(); use on save, discard and when another schedule loads.
 *
 * There is no redo.
 */
export interface ScheduleHistory<T> {
  readonly past: readonly T[];
}

export const MAX_HISTORY = 100;

export function emptyHistory<T>(): ScheduleHistory<T> {
  return { past: [] };
}

export function clearHistory<T>(): ScheduleHistory<T> {
  return emptyHistory<T>();
}

export function canUndo<T>(history: ScheduleHistory<T>): boolean {
  return history.past.length > 0;
}

export function pushHistory<T>(history: ScheduleHistory<T>, before: T): ScheduleHistory<T> {
  const past = [
    ...history.past,
    before,
  ];
  return { past: past.length > MAX_HISTORY ? past.slice(past.length - MAX_HISTORY) : past };
}

export function pushIfChanged<T>(
  history: ScheduleHistory<T>,
  before: T,
  after: T,
  equal: (a: T, b: T) => boolean,
): ScheduleHistory<T> {
  return equal(before, after) ? history : pushHistory(history, before);
}

export function undo<T>(history: ScheduleHistory<T>, _current?: T): { state: T; history: ScheduleHistory<T> } | null {
  if (history.past.length === 0)
    return null;

  return {
    state: history.past[history.past.length - 1],
    history: { past: history.past.slice(0, -1) },
  };
}
