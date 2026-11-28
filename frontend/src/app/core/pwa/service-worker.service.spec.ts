import { TestBed } from '@angular/core/testing';
import { ToastService } from '../../shared/ui';
import { UnsavedChangesService } from '../navigation/unsaved-changes.service';
import { UI_VERSION } from '../version';
import {
  LAST_VERSION_KEY,
  RELOADED_FOR_KEY,
  SW_SCOPE,
  SW_URL,
  ServiceWorkerService,
  UPDATE_CHECK_AFTER_HIDDEN_MS,
} from './service-worker.service';

class FakeWorker extends EventTarget {
  public state = 'installing';
}

class FakeRegistration extends EventTarget {
  public active: FakeWorker | null = null;
  public installing: FakeWorker | null = null;
  public waiting: FakeWorker | null = null;
  public readonly update = vi.fn().mockResolvedValue(undefined);
}

class FakeContainer extends EventTarget {
  public controller: FakeWorker | null = null;
  public readonly registration = new FakeRegistration();
  public readonly register = vi.fn().mockResolvedValue(this.registration);
}

describe('FR-503 / FR-813 / FR-814 / FR-816 service worker page side', () => {
  let container: FakeContainer;
  let toast: { show: ReturnType<typeof vi.fn> };
  let unsaved: UnsavedChangesService;
  let service: ServiceWorkerService;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    container = new FakeContainer();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
    toast = { show: vi.fn() };
    TestBed.configureTestingModule({ providers: [
      { provide: ToastService, useValue: toast },
    ] });
    unsaved = TestBed.inject(UnsavedChangesService);
    service = TestBed.inject(ServiceWorkerService);
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('FR-503 / SW-01: registers /heatwise/sw.js with scope /heatwise/', async () => {
    await service.registerAsync();
    expect(container.register).toHaveBeenCalledWith(SW_URL, { scope: SW_SCOPE });
    expect(SW_URL).toBe('/heatwise/sw.js');
    expect(SW_SCOPE).toBe('/heatwise/');
  });

  it('SW-06: updates when visible after more than one hour hidden, not after a short absence', async () => {
    vi.useFakeTimers();
    await service.registerAsync();
    const registration = container.registration;

    service.visibilityChanged(false);
    vi.advanceTimersByTime(10 * 60_000);
    service.visibilityChanged(true);
    expect(registration.update).not.toHaveBeenCalled();

    service.visibilityChanged(false);
    vi.advanceTimersByTime(UPDATE_CHECK_AFTER_HIDDEN_MS + 1);
    service.visibilityChanged(true);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('SW-06: an explicit check (after every reconnect) calls registration.update()', async () => {
    await service.registerAsync();
    await service.checkForUpdateAsync();
    expect(container.registration.update).toHaveBeenCalledTimes(1);
  });

  it('FR-816 / SW-09: shows the "updated · Reload" toast when a new worker takes over', async () => {
    await service.registerAsync();

    container.dispatchEvent(new Event('controllerchange'));

    expect(toast.show).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Heatwise was updated',
        action: expect.objectContaining({ label: 'Reload' }),
      }),
    );
  });

  it('SW-09: defers the toast while the schedule editor has unsaved changes, then shows it', async () => {
    await service.registerAsync();
    unsaved.setDirty('schedule:r1', true);

    container.dispatchEvent(new Event('controllerchange'));
    TestBed.tick();
    expect(toast.show).not.toHaveBeenCalled();

    unsaved.setDirty('schedule:r1', false);
    TestBed.tick();
    expect(toast.show).toHaveBeenCalledTimes(1);
  });

  it('SW-09: "Updated to x" once when the stored version differs, never on the first run', async () => {
    await service.registerAsync();
    expect(toast.show).not.toHaveBeenCalled();
    expect(localStorage.getItem(LAST_VERSION_KEY)).toBe(UI_VERSION);

    localStorage.setItem(LAST_VERSION_KEY, '0.9.0');
    await service.registerAsync();
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ message: `Updated to ${UI_VERSION}` }));

    toast.show.mockClear();
    await service.registerAsync();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it('SW-10: reports "unsupported" without a worker registration', async () => {
    expect(await service.forceUpdateAsync('1.1.0')).toBe('unsupported');
  });

  it('SW-10: does not reload again for an integration version it already reloaded for (loop guard)', async () => {
    await service.registerAsync();
    sessionStorage.setItem(RELOADED_FOR_KEY, '1.1.0');

    expect(await service.forceUpdateAsync('1.1.0')).toBe('no-update');
    expect(container.registration.update).not.toHaveBeenCalled();
  });

  it('SW-10: gives up after 10 s when no new worker activates', async () => {
    vi.useFakeTimers();
    await service.registerAsync();

    const pending = service.forceUpdateAsync('1.1.0');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await pending).toBe('no-update');
  });

  it('SW-10: reloads when the new worker had already activated before the update check returned (race)', async () => {
    await service.registerAsync();
    const registration = container.registration;
    const reload = vi.spyOn(service, 'reloadOnce').mockImplementation(() => undefined);
    const old = new FakeWorker();
    container.controller = old;
    const fresh = new FakeWorker();
    fresh.state = 'activated';
    registration.update.mockImplementation(() => {
      registration.active = fresh;
      return Promise.resolve();
    });

    expect(await service.forceUpdateAsync('1.1.0')).toBe('reloaded');
    expect(reload).toHaveBeenCalledWith('1.1.0');
  });

  it('SW-10: reloads when a new worker already took over the page (controllerchange) before the check started', async () => {
    await service.registerAsync();
    const reload = vi.spyOn(service, 'reloadOnce').mockImplementation(() => undefined);
    const fresh = new FakeWorker();
    fresh.state = 'activated';
    container.controller = fresh;
    container.registration.active = fresh;
    container.dispatchEvent(new Event('controllerchange'));

    expect(await service.forceUpdateAsync('1.1.0')).toBe('reloaded');
    expect(reload).toHaveBeenCalledWith('1.1.0');
  });

  it('SW-10: an active worker that already controls the page is not a new version', async () => {
    vi.useFakeTimers();
    await service.registerAsync();
    const current = new FakeWorker();
    current.state = 'activated';
    container.controller = current;
    container.registration.active = current;

    const pending = service.forceUpdateAsync('1.1.0');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await pending).toBe('no-update');
  });

  it('SW-10: defers the reload while there are unsaved changes (11 rule 5)', async () => {
    await service.registerAsync();
    const registration = container.registration;
    const worker = new FakeWorker();
    registration.installing = worker;
    unsaved.setDirty('schedule:r1', true);

    const pending = service.forceUpdateAsync('1.1.0');
    await Promise.resolve();
    worker.state = 'activated';
    worker.dispatchEvent(new Event('statechange'));

    expect(await pending).toBe('deferred');
    expect(sessionStorage.getItem(RELOADED_FOR_KEY)).toBeNull();
  });
});
