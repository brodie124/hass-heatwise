import { TestBed } from '@angular/core/testing';
import { ApiResult, failure, success } from '../api/api-error';
import { GlobalStateResult, RoomStateResult } from '../api/models/commands';
import { makeGlobalState, makeRoomState, makeSnapshot } from '../testing/fixtures';
import { COMMAND_TIMEOUT_MS } from './command-timeout';
import { HeatwiseStore } from './heatwise-store';
import { MODE_PENDING_TONES, ModeCommandService } from './mode-command.service';
import { RoomCommandService } from './room-command.service';

function deferred<T>(): { promise: Promise<ApiResult<T>>; resolve: (r: ApiResult<T>) => void } {
  let resolve!: (r: ApiResult<T>) => void;
  const promise = new Promise<ApiResult<T>>(r => (resolve = r));
  return { promise, resolve };
}

describe('IR-06 / IR-23 per-room pending tone', () => {
  let service: RoomCommandService;
  let store: HeatwiseStore;

  beforeEach(() => {
    vi.useFakeTimers();
    service = TestBed.inject(RoomCommandService);
    store = TestBed.inject(HeatwiseStore);
    store.applySnapshot(makeSnapshot({ rooms: [
      makeRoomState('r1', 'Living room'),
      makeRoomState('r2', 'Bedroom'),
    ] }));
  });

  afterEach(() => vi.useRealTimers());

  it('is null while nothing is in flight', () => {
    expect(service.pendingTone('r1')).toBeNull();
  });

  it('IR-06: exposes the target tone while in flight and clears it when the command confirms', async () => {
    const call = deferred<RoomStateResult>();
    const done = service.submit<number>('r1', { optimistic: 24, pendingTone: 'heat', send: () => call.promise });

    expect(service.pendingTone('r1')).toBe('heat');
    expect(service.pendingTone('r2')).toBeNull();

    call.resolve(success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 24 }) }));
    await done;

    expect(service.pendingTone('r1')).toBeNull();
    expect(service.isSending('r1')).toBe(false);
  });

  it('IR-23: a command without a declared tone is pending with the neutral tone', async () => {
    const call = deferred<RoomStateResult>();
    const done = service.submit('r1', { send: () => call.promise });
    expect(service.pendingTone('r1')).toBe('neutral');
    call.resolve(success({ room_state: makeRoomState('r1', 'Living room') }));
    await done;
    expect(service.pendingTone('r1')).toBeNull();
  });

  it('IR-06: rolls back (clears the tone and calls onRollback) when the command fails', async () => {
    const onRollback = vi.fn();
    await service.submit('r1', {
      pendingTone: 'off',
      send: () => Promise.resolve(failure<RoomStateResult>('invalid_target')),
      onRollback,
    });

    expect(service.pendingTone('r1')).toBeNull();
    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_target' }));
  });

  it('IR-06: rolls back after the 10 s timeout', async () => {
    const onRollback = vi.fn();
    const done = service.submit('r1', {
      pendingTone: 'cool',
      send: () => new Promise<ApiResult<RoomStateResult>>(() => undefined),
      onRollback,
    });
    expect(service.pendingTone('r1')).toBe('cool');

    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
    await done;

    expect(service.pendingTone('r1')).toBeNull();
    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'command_timeout' }));
  });

  it('IR-07: the newest queued command decides the tone and the tone stays until the last one settles', async () => {
    const first = deferred<RoomStateResult>();
    const p1 = service.submit('r1', { pendingTone: 'heat', send: () => first.promise });
    const p2 = service.submit('r1', {
      pendingTone: 'off',
      send: () => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') })),
    });
    expect(service.pendingTone('r1')).toBe('off');

    first.resolve(success({ room_state: makeRoomState('r1', 'Living room') }));
    await Promise.all([
      p1,
      p2,
    ]);
    expect(service.pendingTone('r1')).toBeNull();
  });
});

describe('IR-06 / IR-23 global mode command', () => {
  let service: ModeCommandService;
  let store: HeatwiseStore;

  beforeEach(() => {
    vi.useFakeTimers();
    service = TestBed.inject(ModeCommandService);
    store = TestBed.inject(HeatwiseStore);
    store.applySnapshot(makeSnapshot({ global: makeGlobalState({ mode: 'home' }) }));
  });

  afterEach(() => vi.useRealTimers());

  it('IR-06: shows the target mode and its tone at once and applies the server state on success', async () => {
    const call = deferred<GlobalStateResult>();
    const done = service.submit('off', { send: () => call.promise });

    expect(service.pendingMode()).toBe('off');
    expect(service.pendingTone()).toBe(MODE_PENDING_TONES.off);
    expect(service.isSending()).toBe(true);

    call.resolve(success({ global_state: makeGlobalState({ mode: 'off' }) }));
    const result = await done;

    expect(result.ok).toBe(true);
    expect(service.pendingMode()).toBeNull();
    expect(service.pendingTone()).toBeNull();
    expect(service.isSending()).toBe(false);
    expect(store.global()?.mode).toBe('off');
  });

  it('IR-06: an explicit pendingTone overrides the default tone of the mode', async () => {
    const call = deferred<GlobalStateResult>();
    const done = service.submit('home', { pendingTone: 'heat', send: () => call.promise });
    expect(service.pendingTone()).toBe('heat');
    call.resolve(success({ global_state: makeGlobalState({ mode: 'home' }) }));
    await done;
  });

  it('IR-06: rolls back on failure, leaves the store untouched and reports the error', async () => {
    const onRollback = vi.fn();
    const result = await service.submit('off', {
      send: () => Promise.resolve(failure<GlobalStateResult>('home_assistant_error')),
      onRollback,
    });

    expect(result.ok).toBe(false);
    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'home_assistant_error' }));
    expect(service.pendingMode()).toBeNull();
    expect(service.pendingTone()).toBeNull();
    expect(store.global()?.mode).toBe('home');
  });

  it('IR-06: rolls back after the 10 s timeout and never retries', async () => {
    const send = vi.fn(() => new Promise<ApiResult<GlobalStateResult>>(() => undefined));
    const onRollback = vi.fn();
    const done = service.submit('off', { send, onRollback });

    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
    await done;
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS * 3);

    expect(onRollback).toHaveBeenCalledWith(expect.objectContaining({ code: 'command_timeout' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(service.pendingMode()).toBeNull();
  });

  it('IR-07: one mode change at a time; a second submit is ignored with `superseded`', async () => {
    const first = deferred<GlobalStateResult>();
    const secondSend = vi.fn();
    const p1 = service.submit('off', { send: () => first.promise });
    const second = await service.submit('home', { send: secondSend });

    expect(second.ok).toBe(false);
    expect(!second.ok && second.error.code).toBe('superseded');
    expect(secondSend).not.toHaveBeenCalled();
    expect(service.pendingMode()).toBe('off');

    first.resolve(success({ global_state: makeGlobalState({ mode: 'off' }) }));
    await p1;
  });
});
