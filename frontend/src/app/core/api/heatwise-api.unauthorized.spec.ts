import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Connection } from 'home-assistant-js-websocket';
import { ConnectionService } from '../connection/connection.service';
import { HeatwiseStore } from '../state/heatwise-store';
import { makeSnapshot } from '../testing/fixtures';
import { UiStateService } from '../ui-state/ui-state.service';
import { HeatwiseApiService } from './heatwise-api.service';

function setup(send: ReturnType<typeof vi.fn>): { api: HeatwiseApiService; store: HeatwiseStore } {
  const connection = { sendMessagePromise: send } as unknown as Connection;
  TestBed.configureTestingModule({
    providers: [
      { provide: ConnectionService, useValue: { connection: signal<Connection | null>(connection).asReadonly() } },
      { provide: UiStateService, useValue: { controlsLive: () => true } },
    ],
  });
  const store = TestBed.inject(HeatwiseStore);
  store.applySnapshot(makeSnapshot({ user: { id: 'u1', is_admin: true, can_control: true } }));
  return { api: TestBed.inject(HeatwiseApiService), store };
}

describe('IR-14 / FR-529 / 05 S-05: `unauthorized` refreshes the role flags and is never retried', () => {
  it('fetches the state once so a demoted admin loses the hidden controls, and does not resend the command', async () => {
    const send = vi.fn((message: { type: string }) => {
      if (message.type === 'heatwise/state/get')
        return Promise.resolve(makeSnapshot({ user: { id: 'u1', is_admin: false, can_control: true } }));

      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject({ code: 'unauthorized', message: 'Unauthorized' });
    });
    const { api, store } = setup(send);
    expect(store.isAdmin()).toBe(true);

    const result = await api.setSettingsAsync({ general: { boost_temp: 24 } });
    await vi.waitFor(() => expect(store.isAdmin()).toBe(false));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe('unauthorized');
    expect(send.mock.calls.map(call => (call[0]).type)).toEqual([
      'heatwise/settings/set',
      'heatwise/state/get',
    ]);
  });

  it('does not refresh for other errors', async () => {

    const send = vi.fn().mockRejectedValue({ code: 'invalid_setting', message: 'No' });
    const { api, store } = setup(send);

    await api.setSettingsAsync({ general: { boost_temp: 99 } });

    expect(send).toHaveBeenCalledTimes(1);
    expect(store.isAdmin()).toBe(true);
  });
});
