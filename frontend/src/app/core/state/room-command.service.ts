import { Injectable, inject, signal } from '@angular/core';
import type { Tone } from '../../shared/ui/ui-types';
import { ApiError, ApiResult, failure } from '../api/api-error';
import { RoomStateResult } from '../api/models/commands';
import { COMMAND_TIMEOUT_MS, sendWithTimeout } from './command-timeout';
import { HeatwiseStore } from './heatwise-store';

// IR-06: a command that gets no result within 10 s is rolled back.
export { COMMAND_TIMEOUT_MS };

export interface RoomCommand<T> {
  // The value shown at once (for example the new target); omit for commands without a displayed value.
  optimistic?: T;
  // The state tone the command is heading to (e.g. 'heat' for a raised target, 'off' for Off). While the command is
  // in flight `pendingTone(roomId)` returns it so tiles and the dial can show a pulsating, dulled version of that
  // colour (`hwPending`, IR-06 / IR-23). Omit it for a neutral "sending" look.
  pendingTone?: Tone;
  send: () => Promise<ApiResult<RoomStateResult>>;
  // Called when the final command failed or timed out: the UI is back at the last server state (IR-06 toast).
  onRollback?: (error: ApiError) => void;
}

interface InFlight<T> {
  command: RoomCommand<T>;
  settle: (result: ApiResult<RoomStateResult>) => void;
}

// IR-06 / IR-07 / FR-515: optimistic value, rollback on failure or after 10 s, never an automatic retry, and
// one command in flight per room; a newer command waits and replaces any older waiting one ("latest wins").
// Screens call `submit` and read `optimisticValue(roomId)` / `isSending(roomId)` / `pendingTone(roomId)` in their
// templates.
@Injectable({ providedIn: 'root' })
export class RoomCommandService {
  private readonly _store = inject(HeatwiseStore);
  private readonly _optimistic = signal<ReadonlyMap<string, unknown>>(new Map());
  private readonly _sending = signal<ReadonlySet<string>>(new Set());
  private readonly _pendingTones = signal<ReadonlyMap<string, Tone>>(new Map());
  private readonly _inFlight = new Map<string, boolean>();
  private readonly _waiting = new Map<string, InFlight<unknown>>();

  public optimisticValue<T>(roomId: string): T | undefined {
    return this._optimistic().get(roomId) as T | undefined;
  }

  public isSending(roomId: string): boolean {
    return this._sending().has(roomId);
  }

  // The tone the room's command in flight is heading to (the newest submitted one; 'neutral' when it declared
  // none), or null when nothing is in flight. Cleared on confirmation, rollback and timeout, together with the
  // optimistic value. Bind it to `[hwPending]`.
  public pendingTone(roomId: string): Tone | null {
    return this._pendingTones().get(roomId) ?? null;
  }

  // Resolves with the result of this command, or with `command_timeout` / a superseded marker when it never ran
  // because a newer command replaced it (`superseded`, ok:false) — callers show nothing for that case.
  public submit<T>(roomId: string, command: RoomCommand<T>): Promise<ApiResult<RoomStateResult>> {
    if (command.optimistic !== undefined) {
      this.setOptimistic(roomId, command.optimistic);
    }
    this.setPendingTone(roomId, command.pendingTone ?? 'neutral');
    this.markSending(roomId, true);

    return new Promise(resolve => {
      const entry: InFlight<T> = { command, settle: resolve };
      if (this._inFlight.get(roomId) === true) {
        const replaced = this._waiting.get(roomId);
        this._waiting.set(roomId, entry);
        replaced?.settle(failure('superseded', 'Replaced by a newer command'));
        return;
      }
      void this.run(roomId, entry);
    });
  }

  private async run<T>(roomId: string, entry: InFlight<T>): Promise<void> {
    this._inFlight.set(roomId, true);
    const result = await sendWithTimeout(entry.command.send);
    this._inFlight.set(roomId, false);

    const next = this._waiting.get(roomId);
    this._waiting.delete(roomId);

    if (result.ok) {
      // The command result carries the server's room state; it replaces the optimistic value (IR-06).
      this._store.applyRoomState(result.value.room_state);
    } else if (next === undefined) {
      entry.command.onRollback?.(result.error);
    }
    entry.settle(result);

    if (next !== undefined) {
      await this.run(roomId, next);
      return;
    }
    this.clearOptimistic(roomId);
    this.clearPendingTone(roomId);
    this.markSending(roomId, false);
  }

  private setOptimistic(roomId: string, value: unknown): void {
    const next = new Map(this._optimistic());
    next.set(roomId, value);
    this._optimistic.set(next);
  }

  private clearOptimistic(roomId: string): void {
    const next = new Map(this._optimistic());
    next.delete(roomId);
    this._optimistic.set(next);
  }

  private setPendingTone(roomId: string, tone: Tone): void {
    const next = new Map(this._pendingTones());
    next.set(roomId, tone);
    this._pendingTones.set(next);
  }

  private clearPendingTone(roomId: string): void {
    const next = new Map(this._pendingTones());
    next.delete(roomId);
    this._pendingTones.set(next);
  }

  private markSending(roomId: string, sending: boolean): void {
    const next = new Set(this._sending());
    if (sending) {
      next.add(roomId);
    } else {
      next.delete(roomId);
    }
    this._sending.set(next);
  }
}
