import { TestBed } from '@angular/core/testing';
import { ApiResult, failure, success } from '../api/api-error';
import { RoomStateResult } from '../api/models/commands';
import { makeRoomState, makeSnapshot } from '../testing/fixtures';
import { HeatwiseStore } from './heatwise-store';
import { COMMAND_TIMEOUT_MS, RoomCommandService } from './room-command.service';

function deferred(): {
  promise: Promise<ApiResult<RoomStateResult>>;
  resolve: (r: ApiResult<RoomStateResult>) => void;
} {
  let resolve!: (r: ApiResult<RoomStateResult>) => void;
  const promise = new Promise<ApiResult<RoomStateResult>>(r => (resolve = r));
  return { promise, resolve };
}

describe('FR-515 optimistic update with rollback', () => {
  let service: RoomCommandService;
  let store: HeatwiseStore;

  beforeEach(() => {
    vi.useFakeTimers();
    service = TestBed.inject(RoomCommandService);
    store = TestBed.inject(HeatwiseStore);
    store.applySnapshot(makeSnapshot({ rooms: [
      makeRoomState('r1', 'Living room'),
    ] }));
  });

  afterEach(() => vi.useRealTimers());

  it('IR-06: shows the new value at once and replaces it with the server state on success', async () => {
    const call = deferred();
    const done = service.submit<number>('r1', { optimistic: 23, send: () => call.promise });

    expect(service.optimisticValue('r1')).toBe(23);
    expect(service.isSending('r1')).toBe(true);

    call.resolve(success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 23 }) }));
    await done;

    expect(service.optimisticValue('r1')).toBeUndefined();
    expect(service.isSending('r1')).toBe(false);
    expect(store.roomById('r1')?.effective_target).toBe(23);
  });

  it('IR-06: rolls back to the last server state and reports the error when the command fails', async () => {
    const onRollback = vi.fn();
    const done = service.submit<number>('r1', {
      optimistic: 23,
      send: () => Promise.resolve(failure<RoomStateResult>('invalid_target')),
      onRollback,
    });
    await done;

    expect(service.optimisticValue('r1')).toBeUndefined();
    expect(store.roomById('r1')?.effective_target).toBe(21);
    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_target' }));
  });

  it('IR-06: times out after 10 s, rolls back and never retries by itself', async () => {
    const send = vi.fn(() => new Promise<ApiResult<RoomStateResult>>(() => undefined));
    const onRollback = vi.fn();
    const done = service.submit<number>('r1', { optimistic: 23, send, onRollback });

    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
    const result = await done;

    expect(result.ok).toBe(false);
    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'command_timeout' }));
    expect(service.optimisticValue('r1')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS * 3);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('IR-06: a connection loss rolls back like any other failure', async () => {
    const onRollback = vi.fn();
    await service.submit<number>('r1', {
      optimistic: 23,
      send: () => Promise.resolve(failure<RoomStateResult>('connection_lost')),
      onRollback,
    });

    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'connection_lost' }));
  });

  it('IR-07: one command in flight per room; only the latest waiting value is sent afterwards', async () => {
    const first = deferred();
    const secondSend = vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') })));
    const thirdSend = vi.fn(() =>
      Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 24 }) })),
    );

    const p1 = service.submit<number>('r1', { optimistic: 22, send: () => first.promise });
    const p2 = service.submit<number>('r1', { optimistic: 23, send: secondSend });
    const p3 = service.submit<number>('r1', { optimistic: 24, send: thirdSend });

    expect(secondSend).not.toHaveBeenCalled();
    expect(service.optimisticValue('r1')).toBe(24);

    first.resolve(success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 22 }) }));
    await Promise.all([
      p1,
      p2,
      p3,
    ]);

    expect(secondSend).not.toHaveBeenCalled();
    expect(thirdSend).toHaveBeenCalledTimes(1);
    expect((await p2).ok).toBe(false);
    expect(store.roomById('r1')?.effective_target).toBe(24);
    expect(service.isSending('r1')).toBe(false);
  });

  it('IR-07: rooms do not block each other', async () => {
    store.applySnapshot(makeSnapshot({ rooms: [
      makeRoomState('r1', 'Living room'),
      makeRoomState('r2', 'Bedroom'),
    ] }));
    const never = new Promise<ApiResult<RoomStateResult>>(() => undefined);
    const secondSend = vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r2', 'Bedroom') })));

    void service.submit('r1', { send: () => never });
    await service.submit('r2', { send: secondSend });

    expect(secondSend).toHaveBeenCalledTimes(1);
  });
});
