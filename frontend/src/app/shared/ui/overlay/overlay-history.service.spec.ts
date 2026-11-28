import { APP_BASE_HREF, BrowserPlatformLocation, PlatformLocation } from '@angular/common';
import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CanDeactivateFn, NavigationStart, Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { OverlayHistoryService } from './overlay-history.service';

@Component({ template: '' })
class PageComponent {}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 20));

describe('FR-534 / NAV-08 OverlayHistoryService', () => {
  let service: OverlayHistoryService;

  beforeEach(() => {
    service = TestBed.inject(OverlayHistoryService);
  });

  afterEach(async () => {
    await service.whenSettled();
  });

  it('pushes exactly one history entry per overlay and keeps the URL', () => {
    // pushState drops forward entries, so the length only grows by one when the cursor is at the end of the stack.
    // Earlier specs sharing this window may have left it mid-stack (history.back()), so start from the end.
    history.pushState(history.state, '');
    const lengthBefore = history.length;
    const urlBefore = location.href;
    const release = service.register(() => undefined);
    expect(history.length).toBe(lengthBefore + 1);
    expect(location.href).toBe(urlBefore);
    expect((history.state as { hwOverlay?: number } | null)?.hwOverlay).toBeGreaterThan(0);
    release();
  });

  it('closes the overlay when the user presses Back (popstate)', async () => {
    const onBack = vi.fn();
    service.register(onBack);
    history.back();
    await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(service.openCount).toBe(0);
  });

  it('pops its entry when the overlay is closed from code and does not call onBack for that pop', async () => {
    const onBack = vi.fn();
    const stateBefore: unknown = history.state;
    const release = service.register(onBack);
    release();
    await service.whenSettled();
    await flush();
    expect(onBack).not.toHaveBeenCalled();
    expect(history.state).toEqual(stateBefore);
    expect(service.openCount).toBe(0);
  });

  it('stacks nested overlays: Back closes only the top one, each programmatic close pops only its own entry', async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const releaseOuter = service.register(outer);
    service.register(inner);
    history.back();
    await vi.waitFor(() => expect(inner).toHaveBeenCalledTimes(1));
    expect(outer).not.toHaveBeenCalled();
    expect(service.openCount).toBe(1);
    releaseOuter();
    await service.whenSettled();
    expect(outer).not.toHaveBeenCalled();
    expect(service.openCount).toBe(0);
  });

  it('bind() ties an overlay ref: Back closes it, and closing it releases the entry', async () => {
    const closed = new Subject<string>();
    const ref = { close: vi.fn(() => closed.next('x')), closed };
    service.bind(ref);
    history.back();
    await vi.waitFor(() => expect(ref.close).toHaveBeenCalledTimes(1));
    expect(service.openCount).toBe(0);
  });

  it('afterClosedAsync resolves with the result only after the history pop settled', async () => {
    const closed = new Subject<boolean>();
    const ref = { close: () => closed.next(true), closed };
    service.bind(ref);
    const pending = service.afterClosedAsync(ref);
    ref.close();
    expect(await pending).toBe(true);
    expect(service.openCount).toBe(0);
  });
});

describe('FR-534 / NAV-08 router interplay', () => {
  it('Back out of an overlay triggers no router navigation (same URL, entry only)', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '**', component: PageComponent },
        ]),
        { provide: APP_BASE_HREF, useValue: '/' },
        { provide: PlatformLocation, useClass: BrowserPlatformLocation },
      ],
    });
    const router = TestBed.inject(Router);
    const service = TestBed.inject(OverlayHistoryService);
    await router.navigateByUrl('/room/1');
    const starts: NavigationStart[] = [];
    router.events.subscribe(event => {
      if (event instanceof NavigationStart)
        starts.push(event);
    });
    const onBack = vi.fn();
    service.register(onBack);
    history.back();
    await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    await flush();
    expect(starts.length).toBe(0);
    expect(router.url).toBe('/room/1');
  });

  // NAV-BUG-1 / NAV-BUG-2: an unsaved-changes guard opens its dialog (a history entry) while the navigation is pending.
  // Closing it must not hand the router the pop of our own entry: the router would cancel the pending navigation.
  function routerWithGuard(guard: CanDeactivateFn<unknown>): Router {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'room/:id', component: PageComponent },
          { path: 'room/:id/schedule', component: PageComponent, canDeactivate: [
            guard,
          ] },
        ]),
        { provide: APP_BASE_HREF, useValue: '/' },
        { provide: PlatformLocation, useClass: BrowserPlatformLocation },
      ],
    });
    // As in the app (an app initializer), the overlay service exists before the router starts listening.
    TestBed.inject(OverlayHistoryService);
    const router = TestBed.inject(Router);
    // Starts the router's popstate listener (not done by navigateByUrl alone).
    router.initialNavigation();
    return router;
  }

  it('NAV-BUG-1 / NAV-09: Discard in a guard dialog lets the pending navigation finish (screen is left)', async () => {
    const router = routerWithGuard(async () => {
      const service = inject(OverlayHistoryService);
      const release = service.register(() => undefined);
      release();
      await service.whenSettled();
      return true;
    });
    await router.navigateByUrl('/room/1/schedule');
    const left = await router.navigate([
      '/room/1',
    ], { replaceUrl: true });
    expect(left).toBe(true);
    expect(router.url).toBe('/room/1');
    expect(location.pathname).toBe('/room/1');
  });

  it('NAV-BUG-2 / NAV-09: Keep editing in a guard dialog cancels once and does not run the guard again', async () => {
    const guard = vi.fn(async () => {
      const service = inject(OverlayHistoryService);
      const release = service.register(() => undefined);
      release();
      await service.whenSettled();
      return false;
    });
    const router = routerWithGuard(guard);
    await router.navigateByUrl('/room/1/schedule');
    const left = await router.navigate([
      '/room/1',
    ]);
    await flush();
    expect(left).toBe(false);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(router.url).toBe('/room/1/schedule');
  });

  it('hides its own pop from other popstate listeners but not a user Back', async () => {
    const service = TestBed.inject(OverlayHistoryService);
    const seen = vi.fn();
    window.addEventListener('popstate', seen);
    try {
      const release = service.register(() => undefined);
      release();
      await service.whenSettled();
      await flush();
      expect(seen).not.toHaveBeenCalled();

      const onBack = vi.fn();
      service.register(onBack);
      history.back();
      await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('popstate', seen);
    }
  });
});
