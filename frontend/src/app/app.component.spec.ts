import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { AppComponent } from './app.component';
import { ConnectionService } from './core/connection/connection.service';
import { ServiceWorkerService } from './core/pwa/service-worker.service';
import { HeatwiseStore } from './core/state/heatwise-store';
import { makeSnapshot } from './core/testing/fixtures';
import { UiStateService } from './core/ui-state/ui-state.service';
import { routes } from './app.routes';

function setup(): { element: HTMLElement; ui: UiStateService; store: HeatwiseStore; render: () => Promise<void> } {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes),
      {
        provide: ConnectionService,
        useValue: {
          connection: signal(null).asReadonly(),
          retryAsync: vi.fn(),
          signInAsync: vi.fn(),
          signedOutInAnotherTab$: new Subject<void>(),
        },
      },
      { provide: ServiceWorkerService, useValue: { reload: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(AppComponent);
  return {
    element: fixture.nativeElement as HTMLElement,
    ui: TestBed.inject(UiStateService),
    store: TestBed.inject(HeatwiseStore),
    render: async () => {
      fixture.detectChanges();
      await fixture.whenStable();
    },
  };
}

describe('FR-524 / FR-526 / ST-02 app shell', () => {
  it('shows the splash while Booting', async () => {
    const { element, render } = setup();
    await render();
    expect(element.querySelector('hw-splash')).not.toBeNull();
    expect(element.querySelector('hw-banner-slot')).toBeNull();
  });

  it('shows the signed-out screen with the break-glass hint (AUTH-03, AUTH-04)', async () => {
    const { element, ui, render } = setup();
    ui.noTokens('auth-error');
    await render();

    expect(element.querySelector('hw-signed-out')).not.toBeNull();
    expect(element.textContent).toContain('You were signed out');
    expect(element.textContent).toContain('Choose the other login option');
    expect(element.textContent).toContain('stable connection');
  });

  it('renders exactly one banner slot with the Unreachable banner, assertive, with Retry and last updated', async () => {
    const { element, ui, store, render } = setup();
    store.applySnapshot(makeSnapshot(), Date.now() - 5 * 60_000);
    ui.tokensFound();
    ui.connectFailed();
    await render();

    expect(element.querySelectorAll('hw-banner').length).toBe(1);
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    expect(element.textContent).toContain('Home Assistant unreachable');
    expect(element.textContent).toContain('Last updated');
    expect(element.textContent).toContain('Retry');
  });

  it('ST-02: marks the banner slot with the banner kind so only the admin notice scrolls away', async () => {
    const { element, ui, store, render } = setup();
    store.applySnapshot(makeSnapshot(), Date.now() - 5 * 60_000);
    ui.tokensFound();
    ui.connectFailed();
    await render();
    const slot = element.querySelector('hw-banner-slot');
    expect(slot?.getAttribute('data-banner-kind')).toBeTruthy();
    expect(slot?.getAttribute('data-banner-kind')).not.toBe('admin-notice');
  });

  it('FR-535: the admin notice banner slot carries its kind', async () => {
    const { element, ui, store, render } = setup();
    ui.tokensFound();
    ui.socketReady();
    store.applySnapshot(
      makeSnapshot({
        user: { id: 'u', is_admin: true, can_control: true },
        notices: [
          { id: 'new_climate_s1', severity: 'warning' },
        ],
      }),
    );
    await TestBed.inject(Router).navigateByUrl('/settings');
    await render();
    expect(element.querySelector('hw-banner-slot')?.getAttribute('data-banner-kind')).toBe('admin-notice');
  });

  it('IR-21 / axe: the signed-out screen has a main landmark and its one level-1 heading', async () => {
    const { element, ui, render } = setup();
    ui.noTokens('signed-out');
    await render();

    expect(element.querySelectorAll('main').length).toBe(1);
    const headings = Array.from(element.querySelectorAll('h1, h2, h3'));
    expect(headings.map(h => h.tagName)).toEqual([
      'H1',
    ]);
    expect(headings[0].textContent).toContain('You were signed out');
  });

  it('dims the screen while data is not live (ST-03) and not when connected', async () => {
    const { element, ui, render } = setup();
    ui.tokensFound();
    ui.socketReady();
    await render();
    expect(element.querySelector('main.dimmed')).not.toBeNull();

    ui.snapshotReceived();
    await render();
    expect(element.querySelector('main.dimmed')).toBeNull();
  });

  it('IR-21: provides the toast host (polite live region) once', async () => {
    const { element, ui, render } = setup();
    ui.tokensFound();
    await render();
    expect(element.querySelectorAll('hw-toast-host').length).toBe(1);
  });

  it('replaces the routed screen with the setup state when NotSetUp (S-08)', async () => {
    const { element, ui, render } = setup();
    ui.tokensFound();
    ui.notSetUp();
    await render();
    expect(element.querySelector('hw-not-set-up')).not.toBeNull();
  });

  it('IR-21 / axe: the not-set-up screen has its one level-1 heading inside the main landmark', async () => {
    const { element, ui, render } = setup();
    ui.tokensFound();
    ui.notSetUp();
    await render();
    expect(element.querySelectorAll('main h1').length).toBe(1);
    expect(element.querySelector('hw-not-set-up h2')).toBeNull();
  });
});
