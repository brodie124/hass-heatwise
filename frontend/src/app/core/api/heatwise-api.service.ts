import { Injectable, inject } from '@angular/core';
import { ConnectionService } from '../connection/connection.service';
import { HeatwiseStore } from '../state/heatwise-store';
import { UiStateService } from '../ui-state/ui-state.service';
import { ApiResult, failure, isUnauthorized, mapRejection, success } from './api-error';
import { OverrideEnd, SettableGlobalMode, Target } from './models/common';
import {
  CandidatesResult,
  GlobalStateResult,
  ImportDryRunResult,
  ImportParams,
  ImportRunResult,
  InfoResult,
  NoticeId,
  ResettableNoticeId,
  ResumeAllResult,
  RoomCreateParams,
  RoomGetResult,
  RoomRestoreResult,
  RoomResult,
  RoomStateResult,
  RoomUpdateFields,
  RoomsListResult,
  ScheduleResult,
  SettingsResult,
  SuggestionAcceptParams,
  SuggestionsListResult,
  SuggestionsPendingResult,
} from './models/commands';
import { PresenceCandidates, ScheduleDaysInput, SettingsPatch, isPresenceCandidates } from './models/config';
import { Snapshot } from './models/state';

type CommandKind = 'read' | 'write';

// One typed method per MVP command in 04 § Catalogue. Every method resolves to an ApiResult (never throws), so
// screens branch on `result.ok` and `result.error.code` (revision_conflict, invalid_schedule, unauthorized, ...).
//
// Not wrapped on purpose: P2/Backlog commands (devices/*, events/list, boost/start_all, schedules/copy_to_rooms)
// and `schedules/set` with kind=fallback (design decision: the server answers phase_disabled, the UI hides the
// fallback editor). `heatwise/subscribe` is owned by ConnectionService. DF-01: no subscribe_entities.
@Injectable({ providedIn: 'root' })
export class HeatwiseApiService {
  private readonly _connection = inject(ConnectionService);
  private readonly _ui = inject(UiStateService);
  private readonly _store = inject(HeatwiseStore);

  // --- Info and state -------------------------------------------------------------------------------------

  public getInfoAsync(): Promise<ApiResult<InfoResult>> {
    return this.send<InfoResult>('heatwise/info', {}, 'read');
  }

  public getStateAsync(): Promise<ApiResult<Snapshot>> {
    return this.send<Snapshot>('heatwise/state/get', {}, 'read');
  }

  // --- Rooms (configuration) ------------------------------------------------------------------------------

  public listRoomsAsync(includeArchived = false): Promise<ApiResult<RoomsListResult>> {
    return this.send<RoomsListResult>('heatwise/rooms/list', includeArchived ? { include_archived: true } : {}, 'read');
  }

  public getRoomAsync(roomId: string): Promise<ApiResult<RoomGetResult>> {
    return this.send<RoomGetResult>('heatwise/rooms/get', { room_id: roomId }, 'read');
  }

  public createRoomAsync(params: RoomCreateParams): Promise<ApiResult<RoomResult>> {
    return this.send<RoomResult>('heatwise/rooms/create', { ...params }, 'write');
  }

  // Pass `expectedRevision` to get `revision_conflict` with `data.current` on a concurrent change.
  public updateRoomAsync(
    roomId: string,
    fields: RoomUpdateFields,
    expectedRevision?: number,
  ): Promise<ApiResult<RoomResult>> {
    return this.send<RoomResult>(
      'heatwise/rooms/update',
      { room_id: roomId, ...fields, ...this.revision(expectedRevision) },
      'write',
    );
  }

  public deleteRoomAsync(roomId: string): Promise<ApiResult<RoomResult>> {
    return this.send<RoomResult>('heatwise/rooms/delete', { room_id: roomId }, 'write');
  }

  public restoreRoomAsync(roomId: string, zones?: string[]): Promise<ApiResult<RoomRestoreResult>> {
    return this.send<RoomRestoreResult>(
      'heatwise/rooms/restore',
      zones === undefined ? { room_id: roomId } : { room_id: roomId, zones },
      'write',
    );
  }

  // Permanent; archived rooms only.
  public purgeRoomAsync(roomId: string): Promise<ApiResult<Record<string, never>>> {
    return this.send<Record<string, never>>('heatwise/rooms/purge', { room_id: roomId }, 'write');
  }

  // `roomIds` must list all active rooms in the new order.
  public reorderRoomsAsync(roomIds: string[]): Promise<ApiResult<RoomsListResult>> {
    return this.send<RoomsListResult>('heatwise/rooms/reorder', { room_ids: roomIds }, 'write');
  }

  // DF-02: picker lists are loaded when the editor opens and never kept in the snapshot.
  public getEntityCandidatesAsync(areaId?: string): Promise<ApiResult<CandidatesResult>> {
    return this.send<CandidatesResult>(
      'heatwise/entities/candidates',
      areaId === undefined ? {} : { area_id: areaId },
      'read',
    );
  }

  // Admin read for the Presence screen (S-05d): HA persons and zones (the UI filters zone.home out of the zones). A malformed answer is
  // refused so the screen never renders half-typed data.
  public async getPresenceCandidatesAsync(): Promise<ApiResult<PresenceCandidates>> {
    const result = await this.send<unknown>('heatwise/presence/candidates', {}, 'read');
    if (!result.ok)
      return result;

    return isPresenceCandidates(result.value)
      ? success(result.value)
      : failure('invalid_response', 'Unexpected presence candidates');
  }

  // --- Schedules ------------------------------------------------------------------------------------------

  // Room schedules only; the fallback schedule (kind=fallback) is not used by the MVP UI.
  public getScheduleAsync(roomId: string): Promise<ApiResult<ScheduleResult>> {
    return this.send<ScheduleResult>('heatwise/schedules/get', { room_id: roomId }, 'read');
  }

  // Whole week in one command. `expectedRevision` = the revision the draft was loaded from (S-03).
  public setScheduleAsync(
    roomId: string,
    days: ScheduleDaysInput,
    expectedRevision?: number,
  ): Promise<ApiResult<ScheduleResult>> {
    return this.send<ScheduleResult>(
      'heatwise/schedules/set',
      { room_id: roomId, days, ...this.revision(expectedRevision) },
      'write',
    );
  }

  public copyScheduleDaysAsync(
    roomId: string,
    fromDay: string,
    toDays: string[],
    expectedRevision?: number,
  ): Promise<ApiResult<ScheduleResult>> {
    return this.send<ScheduleResult>(
      'heatwise/schedules/copy_days',
      { room_id: roomId, from_day: fromDay, to_days: toDays, ...this.revision(expectedRevision) },
      'write',
    );
  }

  // --- Control (any non-read-only user). Use RoomCommandService for IR-06/IR-07 around these. ----------------

  // `end` is omitted when the duration picker is at the room's default (IR-26).
  public setOverrideAsync(roomId: string, target: Target, end?: OverrideEnd): Promise<ApiResult<RoomStateResult>> {
    return this.send<RoomStateResult>(
      'heatwise/rooms/override/set',
      end === undefined ? { room_id: roomId, target } : { room_id: roomId, target, end },
      'write',
    );
  }

  public resumeRoomAsync(roomId: string): Promise<ApiResult<RoomStateResult>> {
    return this.send<RoomStateResult>('heatwise/rooms/override/resume', { room_id: roomId }, 'write');
  }

  public resumeAllAsync(): Promise<ApiResult<ResumeAllResult>> {
    return this.send<ResumeAllResult>('heatwise/overrides/resume_all', {}, 'write');
  }

  public startBoostAsync(roomId: string): Promise<ApiResult<RoomStateResult>> {
    return this.send<RoomStateResult>('heatwise/rooms/boost/start', { room_id: roomId }, 'write');
  }

  public setModeAsync(mode: SettableGlobalMode): Promise<ApiResult<GlobalStateResult>> {
    return this.send<GlobalStateResult>('heatwise/mode/set', { mode }, 'write');
  }

  // Ends the manual hold: the mode goes back to following who is home (FR-312).
  public setModeAutoAsync(): Promise<ApiResult<GlobalStateResult>> {
    return this.send<GlobalStateResult>('heatwise/mode/auto', {}, 'write');
  }

  // --- Settings and notices -------------------------------------------------------------------------------

  public getSettingsAsync(): Promise<ApiResult<SettingsResult>> {
    return this.send<SettingsResult>('heatwise/settings/get', {}, 'read');
  }

  public setSettingsAsync(patch: SettingsPatch): Promise<ApiResult<SettingsResult>> {
    return this.send<SettingsResult>('heatwise/settings/set', { ...patch }, 'write');
  }

  public ackNoticeAsync(notice: NoticeId): Promise<ApiResult<Record<string, never>>> {
    return this.send<Record<string, never>>('heatwise/notices/ack', { notice }, 'write');
  }

  // Show an acknowledged reminder again (admin).
  public resetNoticeAsync(notice: ResettableNoticeId): Promise<ApiResult<Record<string, never>>> {
    return this.send<Record<string, never>>('heatwise/notices/reset', { notice }, 'write');
  }

  // --- Suggestions (new-device detection) -----------------------------------------------------------------

  public listSuggestionsAsync(): Promise<ApiResult<SuggestionsListResult>> {
    return this.send<SuggestionsListResult>('heatwise/suggestions/list', {}, 'read');
  }

  public acceptSuggestionAsync(params: SuggestionAcceptParams): Promise<ApiResult<RoomResult>> {
    return this.send<RoomResult>('heatwise/suggestions/accept', { ...params }, 'write');
  }

  // `forever` defaults to true on the server (ignored forever); false = removed, may reappear.
  public dismissSuggestionAsync(suggestionId: string, forever?: boolean): Promise<ApiResult<Record<string, never>>> {
    return this.send<Record<string, never>>(
      'heatwise/suggestions/dismiss',
      forever === undefined ? { suggestion_id: suggestionId } : { suggestion_id: suggestionId, forever },
      'write',
    );
  }

  public rescanSuggestionsAsync(areasImport?: boolean): Promise<ApiResult<SuggestionsPendingResult>> {
    return this.send<SuggestionsPendingResult>(
      'heatwise/suggestions/rescan',
      areasImport === undefined ? {} : { areas_import: areasImport },
      'write',
    );
  }

  // --- Export / import ------------------------------------------------------------------------------------

  // The export document per 10 § JSON export format; it is never cached (05 offline cache).
  public exportAsync(includeArchived?: boolean): Promise<ApiResult<unknown>> {
    return this.send<unknown>(
      'heatwise/export',
      includeArchived === undefined ? {} : { include_archived: includeArchived },
      'read',
    );
  }

  // `dry_run: true` (the default on the server) previews; the confirmed run sends `dry_run: false`.
  public importDryRunAsync(params: Omit<ImportParams, 'dry_run'>): Promise<ApiResult<ImportDryRunResult>> {
    return this.send<ImportDryRunResult>('heatwise/import', { ...params, dry_run: true }, 'write');
  }

  public importAsync(params: Omit<ImportParams, 'dry_run'>): Promise<ApiResult<ImportRunResult>> {
    return this.send<ImportRunResult>('heatwise/import', { ...params, dry_run: false }, 'write');
  }

  // --- plumbing -------------------------------------------------------------------------------------------

  private revision(expectedRevision: number | undefined): { expected_revision?: number } {
    return expectedRevision === undefined ? {} : { expected_revision: expectedRevision };
  }

  private async send<T>(type: string, params: object, kind: CommandKind): Promise<ApiResult<T>> {
    const connection = this._connection.connection();
    if (connection === null) {
      return failure('not_connected', 'Not connected');
    }
    // IR-08: a write is never sent unless the UI is live, so it can never be applied late after a reconnect.
    if (kind === 'write' && !this._ui.controlsLive()) {
      return failure('not_live', 'Controls are not live');
    }
    try {
      const value = await connection.sendMessagePromise<T>({ type, ...params });
      return success(value);
    } catch (rejection) {
      const error = mapRejection(rejection);
      // IR-14 / 05 S-05: the server is the enforcement point. The screen shows the message; the role flags are
      // refreshed once so hidden controls follow the real role. The command itself is never retried.
      if (isUnauthorized(error))
        void this.refreshRoleFlagsAsync(connection);

      return { ok: false, error };
    }
  }

  private async refreshRoleFlagsAsync(
    connection: NonNullable<ReturnType<ConnectionService['connection']>>,
  ): Promise<void> {
    try {
      this._store.applySnapshot(await connection.sendMessagePromise<Snapshot>({ type: 'heatwise/state/get' }));
    } catch {
      // The next snapshot event settles the flags.
    }
  }
}
