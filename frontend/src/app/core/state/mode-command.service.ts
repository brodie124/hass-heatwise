import { Injectable, computed, inject, signal } from '@angular/core';
import type { Tone } from '../../shared/ui/ui-types';
import { ApiError, ApiResult, failure } from '../api/api-error';
import { GlobalStateResult } from '../api/models/commands';
import { SettableGlobalMode } from '../api/models/common';
import { sendWithTimeout } from './command-timeout';
import { HeatwiseStore } from './heatwise-store';

// The tone shown while a global mode change is heading to that mode (dulled and pulsing, IR-06 / IR-23).
// Home = the comfortable "heating as scheduled" colour, Off = the off colour.
export const MODE_PENDING_TONES: Readonly<Record<SettableGlobalMode, Tone>> = {
  home: 'comfort',
  away: 'cool',
  off: 'off',
};

export interface ModeCommand {
  send: () => Promise<ApiResult<GlobalStateResult>>;
  // Override MODE_PENDING_TONES for this change.
  pendingTone?: Tone;
  // Called when the change failed or timed out: the UI is back at the last server state (IR-06 toast).
  onRollback?: (error: ApiError) => void;
}

// IR-06 / IR-23 for the global Home/Off mode: the target mode is shown at once (`pendingMode`), together with the
// tone to pulse (`pendingTone`); on success the server's global state replaces it, on failure or after 10 s it is
// rolled back and never retried. One mode change at a time: a second `submit` while one is in flight resolves
// at once with `superseded` and changes nothing (the screen keeps ignoring it, as before).
@Injectable({ providedIn: 'root' })
export class ModeCommandService {
  private readonly _store = inject(HeatwiseStore);
  private readonly _pendingMode = signal<SettableGlobalMode | null>(null);
  private readonly _pendingTone = signal<Tone | null>(null);

  // The mode being changed to, or null. Show `pendingMode() ?? store.global()?.mode` in the mode control.
  public readonly pendingMode = this._pendingMode.asReadonly();
  // The tone to pass to `[hwPending]`, or null when nothing is in flight.
  public readonly pendingTone = this._pendingTone.asReadonly();
  public readonly isSending = computed(() => this._pendingMode() !== null);

  public async submit(mode: SettableGlobalMode, command: ModeCommand): Promise<ApiResult<GlobalStateResult>> {
    if (this._pendingMode() !== null)
      return failure('superseded', 'A mode change is already in flight');

    this._pendingMode.set(mode);
    this._pendingTone.set(command.pendingTone ?? MODE_PENDING_TONES[mode]);
    const result = await sendWithTimeout(command.send);
    if (result.ok)
      this._store.applyGlobalState(result.value.global_state);
    else
      command.onRollback?.(result.error);

    this._pendingMode.set(null);
    this._pendingTone.set(null);
    return result;
  }
}
