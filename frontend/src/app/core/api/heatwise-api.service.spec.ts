import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Connection, ERR_CONNECTION_LOST } from 'home-assistant-js-websocket';
import { ConnectionService } from '../connection/connection.service';
import { UiStateService } from '../ui-state/ui-state.service';
import { HeatwiseApiService } from './heatwise-api.service';

function setup(live: boolean, send: ReturnType<typeof vi.fn>): { api: HeatwiseApiService; send: typeof send } {
  const connection = { sendMessagePromise: send } as unknown as Connection;
  TestBed.configureTestingModule({
    providers: [
      { provide: ConnectionService, useValue: { connection: signal<Connection | null>(connection).asReadonly() } },
      { provide: UiStateService, useValue: { controlsLive: () => live } },
    ],
  });
  return { api: TestBed.inject(HeatwiseApiService), send };
}

describe('FR-514 / FR-526 / NFR-514 typed WebSocket API service', () => {
  it('sends control commands with the 04 type names and params', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({ room_state: {} }));

    await api.setOverrideAsync('r1', 21.5);
    await api.setOverrideAsync('r1', 'off', { type: 'fixed_duration', duration_min: 60 });
    await api.resumeRoomAsync('r1');
    await api.startBoostAsync('r1');
    await api.resumeAllAsync();
    await api.setModeAsync('off');

    expect(send.mock.calls.map(call => call[0] as unknown)).toEqual([
      { type: 'heatwise/rooms/override/set', room_id: 'r1', target: 21.5 },
      {
        type: 'heatwise/rooms/override/set',
        room_id: 'r1',
        target: 'off',
        end: { type: 'fixed_duration', duration_min: 60 },
      },
      { type: 'heatwise/rooms/override/resume', room_id: 'r1' },
      { type: 'heatwise/rooms/boost/start', room_id: 'r1' },
      { type: 'heatwise/overrides/resume_all' },
      { type: 'heatwise/mode/set', mode: 'off' },
    ]);
  });

  it('reads presence candidates and refuses a malformed answer', async () => {
    const good = {
      persons: [
        { entity_id: 'person.anna', name: 'Anna', state: 'home' },
      ],
      zones: [
        { entity_id: 'zone.school', name: 'School', radius_m: 100 },
      ],
    };
    const first = setup(true, vi.fn().mockResolvedValue(good));
    const ok = await first.api.getPresenceCandidatesAsync();
    expect(first.send).toHaveBeenCalledWith({ type: 'heatwise/presence/candidates' });
    expect(ok).toEqual({ ok: true, value: good });
    TestBed.resetTestingModule();
    const second = setup(true, vi.fn().mockResolvedValue({ persons: [
      { entity_id: 1 },
    ], zones: [] }));
    const bad = await second.api.getPresenceCandidatesAsync();
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error.code).toBe('invalid_response');
  });

  it('FR-5xx: sends away through mode/set', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({ global_state: {} }));
    await api.setModeAsync('away');
    expect(send).toHaveBeenCalledWith({ type: 'heatwise/mode/set', mode: 'away' });
  });

  it('FR-312: Use automatic sends mode/auto with no mode', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({ global_state: {} }));
    await api.setModeAutoAsync();
    expect(send).toHaveBeenCalledWith({ type: 'heatwise/mode/auto' });
  });

  it('IR-26: omits `end` when the picker is at the room default', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({ room_state: {} }));
    await api.setOverrideAsync('r1', 20);
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty('end');
  });

  it('sends expected_revision on room and schedule mutations when given', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({}));

    await api.updateRoomAsync('r1', { name: 'Study' }, 4);
    await api.setScheduleAsync('r1', {} as never, 9);
    await api.updateRoomAsync('r1', { name: 'Study' });

    expect(send.mock.calls[0]?.[0]).toMatchObject({ type: 'heatwise/rooms/update', expected_revision: 4 });
    expect(send.mock.calls[1]?.[0]).toMatchObject({ type: 'heatwise/schedules/set', expected_revision: 9 });
    expect(send.mock.calls[2]?.[0]).not.toHaveProperty('expected_revision');
  });

  it('does not expose kind=fallback writes: schedules/set never carries a kind', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({}));
    await api.setScheduleAsync('r1', {} as never);
    await api.getScheduleAsync('r1');
    expect(send.mock.calls.map(call => call[0] as unknown)).toEqual([
      { type: 'heatwise/schedules/set', room_id: 'r1', days: {} },
      { type: 'heatwise/schedules/get', room_id: 'r1' },
    ]);
  });

  it('DF-02: import preview sends dry_run true, the confirmed import dry_run false', async () => {
    const { api, send } = setup(true, vi.fn().mockResolvedValue({}));
    await api.importDryRunAsync({ document: {}, mode: 'merge' });
    await api.importAsync({ document: {}, mode: 'replace', entity_map: { 'climate.old': null } });
    expect(send.mock.calls[0]?.[0]).toMatchObject({ type: 'heatwise/import', dry_run: true, mode: 'merge' });
    expect(send.mock.calls[1]?.[0]).toMatchObject({ type: 'heatwise/import', dry_run: false, mode: 'replace' });
  });

  it('IR-08: refuses writes while the UI is not live and never reaches the socket', async () => {
    const { api, send } = setup(false, vi.fn());

    const result = await api.setOverrideAsync('r1', 21);

    expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'not_live' }) });
    expect(send).not.toHaveBeenCalled();
  });

  it('allows reads while not live (loading a screen before the first snapshot)', async () => {
    const { api, send } = setup(false, vi.fn().mockResolvedValue({ schedule: null }));
    const result = await api.getScheduleAsync('r1');
    expect(result.ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('maps a rejected command to a typed error the screen can branch on', async () => {
    const { api } = setup(
      true,
      vi.fn().mockRejectedValue({
        code: 'revision_conflict',
        message: 'conflict',
        data: { current: { revision: 3 } },
      }),
    );

    const result = await api.setScheduleAsync('r1', {} as never, 2);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('revision_conflict');
      expect(result.error.data).toEqual({ current: { revision: 3 } });
    }
  });

  it('maps ERR_CONNECTION_LOST to connection_lost', async () => {
    const { api } = setup(true, vi.fn().mockRejectedValue(ERR_CONNECTION_LOST));
    const result = await api.startBoostAsync('r1');
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'connection_lost' }) });
  });

  it('answers not_connected without a connection', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ConnectionService, useValue: { connection: signal<Connection | null>(null).asReadonly() } },
        { provide: UiStateService, useValue: { controlsLive: () => true } },
      ],
    });
    const result = await TestBed.inject(HeatwiseApiService).getInfoAsync();
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'not_connected' }) });
  });
});
