import { Signal, computed, signal } from '@angular/core';
import { Target, Weekday } from '../../../core/api/models/common';
import { ScheduleBlock, ScheduleDays } from '../../../core/api/models/config';
import {
  blocksEqual,
  cloneDays,
  copyDay,
  daysEqual,
  deleteBlock,
  mergeBlocks,
  moveBoundary,
  setBlockRespectPresence,
  setBlockTarget,
  splitBlock,
} from './day-ops';

const MAX_UNDO = 100;

// The local draft of S-03 (FR-519): all edits apply here, Save sends the whole week, and every change can be undone
// until the draft is saved or reloaded. A plain signal-based class (one per open editor), not a service.
export class ScheduleDraft {
  private readonly _base = signal<ScheduleDays>({} as ScheduleDays);
  private readonly _days = signal<ScheduleDays>({} as ScheduleDays);
  private readonly _history = signal<readonly ScheduleDays[]>([]);
  private readonly _version = signal(0);
  private _gestureBase: ScheduleDays | null = null;

  public readonly days: Signal<ScheduleDays> = this._days.asReadonly();
  public readonly isDirty = computed(() => !daysEqual(this._days(), this._base()));
  public readonly canUndo = computed(() => this._history().length > 0);
  // Increments on every change of the draft; used to drop server violations once the draft was edited.
  public readonly version: Signal<number> = this._version.asReadonly();

  constructor(base: ScheduleDays) {
    this.reset(base);
  }

  // A freshly loaded (or saved, or reloaded) schedule becomes the new base: nothing unsaved, nothing to undo.
  public reset(base: ScheduleDays): void {
    const copy = cloneDays(base);
    this._base.set(copy);
    this._days.set(cloneDays(copy));
    this._history.set([]);
    this._version.update(v => v + 1);
  }

  // Cancel: back to the loaded schedule.
  public discard(): void {
    this._days.set(cloneDays(this._base()));
    this._history.set([]);
    this._version.update(v => v + 1);
  }

  // Replaces the whole week without touching the draft's own undo stack. The redesigned page keeps its history with
  // `schedule-history.ts` and uses this to apply a period edit or an undo step (additive; the old edit methods stay).
  public setDays(days: ScheduleDays): void {
    this._days.set(cloneDays(days));
    this._version.update(v => v + 1);
  }

  public undo(): boolean {
    const history = this._history();
    if (history.length === 0)
      return false;

    this._days.set(history[history.length - 1]);
    this._history.set(history.slice(0, -1));
    this._version.update(v => v + 1);
    return true;
  }

  // A drag is many moves but one undo step: call this on pointer-down, then `moveBoundary(..., true)` per move. The
  // undo step is recorded by the first move that really changes something, so a tap without a move adds nothing.
  public beginGesture(): void {
    this._gestureBase = this._days();
  }

  public moveBoundary(day: Weekday, index: number, minutes: number, inGesture = false): boolean {
    return this.applyDay(day, blocks => moveBoundary(blocks, index, minutes), inGesture);
  }

  public splitBlock(day: Weekday, index: number, at?: number): boolean {
    return this.applyDay(day, blocks => splitBlock(blocks, index, at));
  }

  public deleteBlock(day: Weekday, index: number): boolean {
    return this.applyDay(day, blocks => deleteBlock(blocks, index));
  }

  public mergeBlocks(day: Weekday, index: number, direction: -1 | 1): boolean {
    return this.applyDay(day, blocks => mergeBlocks(blocks, index, direction));
  }

  public setTarget(day: Weekday, index: number, target: Target): boolean {
    return this.applyDay(day, blocks => setBlockTarget(blocks, index, target));
  }

  public setRespectPresence(day: Weekday, index: number, respect: boolean): boolean {
    return this.applyDay(day, blocks => setBlockRespectPresence(blocks, index, respect));
  }

  // Returns the days that changed (so the page can name them in "Copied to Wed, Thu").
  public copyDay(from: Weekday, to: readonly Weekday[]): Weekday[] {
    const before = this._days();
    const after = copyDay(before, from, to);
    if (after === before)
      return [];

    this.pushHistory(before);
    this._days.set(after);
    this._version.update(v => v + 1);
    return to.filter(day => day !== from && after[day] !== before[day]);
  }

  private applyDay(
    day: Weekday,
    change: (blocks: readonly ScheduleBlock[]) => readonly ScheduleBlock[],
    inGesture = false,
  ): boolean {
    const before = this._days();
    const next = change(before[day]);
    if (next === before[day] || blocksEqual(next, before[day]))
      return false;

    if (inGesture && this._gestureBase !== null) {
      this.pushHistory(this._gestureBase);
      this._gestureBase = null;
    } else if (!inGesture) {
      this.pushHistory(before);
    }

    this._days.set({ ...before, [day]: next.map(block => ({ ...block })) });
    this._version.update(v => v + 1);
    return true;
  }

  private pushHistory(snapshot: ScheduleDays): void {
    const next = [
      ...this._history(),
      snapshot,
    ];
    this._history.set(next.length > MAX_UNDO ? next.slice(next.length - MAX_UNDO) : next);
  }
}
