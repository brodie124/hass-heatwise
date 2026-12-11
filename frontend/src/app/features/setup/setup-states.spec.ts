import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { AppComponent } from '../../app.component';
import { failure, success } from '../../core/api/api-error';
import { HeatwiseApiService } from '../../core/api/heatwise-api.service';
import { ConnectionService } from '../../core/connection/connection.service';
import { ServiceWorkerService } from '../../core/pwa/service-worker.service';
import { HeatwiseStore } from '../../core/state/heatwise-store';
import { makeSnapshot } from '../../core/testing/fixtures';
import { UiStateService } from '../../core/ui-state/ui-state.service';
import { BottomSheetService, ToastService } from '../../shared/ui';
import { ImportAreasService } from '../rooms/import-areas/import-areas.service';
import { NoRoomsComponent } from './no-rooms/no-rooms.component';

const OPEN_URL = 'https://my.home-assistant.io/redirect/config_flow_start/?domain=heatwise';

function configureApp(api: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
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
      { provide: HeatwiseApiService, useValue: api },
    ],
  });
}

async function renderApp() {
  const fixture = TestBed.createComponent(AppComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('Starting screen', () => {
  it('shows a status loading screen with no banner, no set-up button and no not-set-up screen', async () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    ui.tokensFound();
    ui.starting();
    const el = await renderApp();

    expect(el.querySelector('hw-starting [role="status"]')).not.toBeNull();
    expect(el.querySelector('hw-starting h1')?.textContent).toContain('Heatwise is starting…');
    expect(el.querySelector('hw-starting')?.textContent).toContain('This usually takes a few seconds.');
    expect(el.querySelector('hw-not-set-up')).toBeNull();
    expect(el.querySelector('.open-setup')).toBeNull();
    expect(el.querySelector('hw-banner-slot hw-banner, hw-banner-slot [role="status"], hw-banner-slot [role="alert"]')).toBeNull();
  });

  it('goes away once the integration loads', async () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    ui.tokensFound();
    ui.starting();
    const el = await renderApp();
    ui.integrationLoaded();
    TestBed.tick();
    expect(el.querySelector('hw-starting')).toBeNull();
  });
});

describe('FR-528 / ST-02 S-08 integration not set up or not loaded', () => {
  it('shows the admin variant with a My Home Assistant config_flow_start button (role from the cache)', async () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    TestBed.inject(HeatwiseStore).applySnapshot(makeSnapshot());
    ui.tokensFound();
    ui.notSetUp();
    const el = await renderApp();

    expect(el.querySelector('hw-not-set-up')).not.toBeNull();
    expect(el.querySelector('hw-not-set-up')?.textContent).toContain('Heatwise is not set up in Home Assistant yet.');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    el.querySelector<HTMLButtonElement>('hw-not-set-up .open-setup button')!.click();
    expect(open).toHaveBeenCalledWith(OPEN_URL, '_blank', 'noopener');
    open.mockRestore();
  });

  it('tells a non-admin to ask an administrator and offers no button (IR-13)', async () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    TestBed.inject(HeatwiseStore).applySnapshot(
      makeSnapshot({ user: { id: 'u', is_admin: false, can_control: true } }),
    );
    ui.tokensFound();
    ui.notSetUp();
    const el = await renderApp();

    expect(el.querySelector('hw-not-set-up')?.textContent).toContain(
      'Heatwise is not set up yet. Ask a Home Assistant administrator.',
    );
    expect(el.querySelector('hw-not-set-up .open-setup')).toBeNull();
  });

  it('shows the button when no role is known yet (no snapshot arrives while not set up)', async () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    ui.tokensFound();
    ui.notSetUp();
    const el = await renderApp();
    expect(el.querySelector('hw-not-set-up .open-setup')).not.toBeNull();
  });

  it('replaces the routed screen and shows no "starting" banner next to it (ST-02)', async () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    ui.tokensFound();
    ui.notSetUp();
    const el = await renderApp();
    expect(el.querySelector('router-outlet')).toBeNull();
    expect(el.querySelectorAll('hw-banner').length).toBe(0);
  });

  it('goes away once the integration loads (NotSetUp -> Loading)', () => {
    configureApp();
    const ui = TestBed.inject(UiStateService);
    ui.tokensFound();
    ui.notSetUp();
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    ui.integrationLoaded();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('hw-not-set-up')).toBeNull();
    expect(el.querySelector('router-outlet')).not.toBeNull();
  });
});

describe('FR-528 / ST-02 S-08 data reset notice', () => {
  const reset = { at: '2026-11-22T08:00:00Z', reason: 'corrupt' };

  function live(snapshot: Parameters<typeof makeSnapshot>[0]) {
    const store = TestBed.inject(HeatwiseStore);
    const ui = TestBed.inject(UiStateService);
    store.applySnapshot(makeSnapshot(snapshot));
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
    return { store, ui };
  }

  it('shows admins the persistent banner with Open backup and a way to acknowledge it', async () => {
    configureApp();
    live({ data_reset: reset });
    const el = await renderApp();
    const banner = el.querySelector('hw-banner')!;
    expect(banner.textContent).toContain(
      'Your Heatwise data was reset. Restore from a Home Assistant backup or a JSON export.',
    );
    expect(banner.textContent).toContain('Open backup');
    expect(banner.querySelector('[aria-label="Dismiss"], button[aria-label]')).not.toBeNull();
  });

  it('acknowledges with heatwise/notices/ack (data_reset) and the banner clears with the new snapshot', async () => {
    const api = {
      ackNoticeAsync: vi.fn(() => Promise.resolve(success({}))),
      getStateAsync: vi.fn(() => Promise.resolve(success(makeSnapshot({ data_reset: null })))),
    };
    configureApp(api);
    live({ data_reset: reset });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const dismiss = el.querySelector<HTMLButtonElement>('hw-banner hw-icon-button button')!;
    dismiss.click();
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
    expect(api.ackNoticeAsync).toHaveBeenCalledWith('data_reset');
    expect(el.querySelector('hw-banner')).toBeNull();
    expect(TestBed.inject(ToastService).toasts().at(-1)?.message).toBe('Notice acknowledged');
  });

  it('keeps the banner and says so when the acknowledgement fails', async () => {
    const api = {
      ackNoticeAsync: vi.fn(() => Promise.resolve(failure('unauthorized'))),
      getStateAsync: vi.fn(),
    };
    configureApp(api);
    live({ data_reset: reset });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('hw-banner hw-icon-button button')!.click();
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
    expect(api.getStateAsync).not.toHaveBeenCalled();
    expect(el.querySelector('hw-banner')).not.toBeNull();
    expect(TestBed.inject(ToastService).toasts().at(-1)?.message).toBe('The notice could not be acknowledged.');
  });

  it('shows non-admins "Heating setup is being repaired" with no acknowledge control (DF-03)', async () => {
    configureApp();
    live({ data_reset: reset, user: { id: 'u', is_admin: false, can_control: true } });
    const el = await renderApp();
    expect(el.querySelector('hw-banner')?.textContent).toContain('Heating setup is being repaired');
    expect(el.querySelector('hw-banner hw-icon-button')).toBeNull();
  });

  it('is hidden behind a higher-priority banner such as Unreachable (ST-02)', async () => {
    configureApp();
    const { ui } = live({ data_reset: reset });
    ui.connectFailed();
    const el = await renderApp();
    expect(el.querySelectorAll('hw-banner').length).toBe(1);
    expect(el.querySelector('hw-banner')?.textContent).toContain('Home Assistant unreachable');
    expect(el.querySelector('hw-banner hw-icon-button')).toBeNull();
  });
});

describe('FR-528 / FR-522 S-08 no rooms', () => {
  function configure(admin: boolean, live = true) {
    const imports = { openAsync: vi.fn(() => Promise.resolve(0)) };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ImportAreasService, useValue: imports },
        { provide: BottomSheetService, useValue: {} },
      ],
    });
    TestBed.inject(HeatwiseStore).applySnapshot(
      makeSnapshot({ rooms: [], user: { id: 'u', is_admin: admin, can_control: true } }),
    );
    const ui = TestBed.inject(UiStateService);
    if (live) {
      ui.tokensFound();
      ui.socketReady();
      ui.snapshotReceived();
    }
    const fixture = TestBed.createComponent(NoRoomsComponent);
    fixture.detectChanges();
    return { fixture, imports, el: fixture.nativeElement as HTMLElement, ui };
  }

  it('shows admins "Add your first room" with Import from areas, Create room and the one-area-per-room hint', () => {
    const { el } = configure(true);
    expect(el.textContent).toContain('Add your first room');
    expect(el.textContent).toContain(
      'One Home Assistant area per heating room; levels such as Upstairs belong in HA floors.',
    );
    expect(el.textContent).toContain('untick it and create those rooms yourself');
    expect(el.querySelector('.import-areas')?.textContent).toContain('Import from areas');
    expect(el.querySelector('.create-room')?.textContent).toContain('Create room');
  });

  it('shows non-admins "No rooms yet. Ask a Home Assistant administrator to add them." and no actions (IR-13)', () => {
    const { el } = configure(false);
    expect(el.textContent).toContain('No rooms yet. Ask a Home Assistant administrator to add them.');
    expect(el.querySelector('hw-button')).toBeNull();
  });

  it('opens Import from areas and confirms how many rooms were created', async () => {
    const { el, imports, fixture } = configure(true);
    imports.openAsync.mockResolvedValueOnce(3);
    el.querySelector<HTMLButtonElement>('.import-areas button')!.click();
    await fixture.whenStable();
    expect(imports.openAsync).toHaveBeenCalled();
    expect(TestBed.inject(ToastService).toasts().at(-1)?.message).toBe('3 rooms created');
  });

  it('opens the room editor with Create room', () => {
    const { el } = configure(true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    el.querySelector<HTMLButtonElement>('.create-room button')!.click();
    expect(navigate).toHaveBeenCalledWith('/settings/rooms/new');
  });

  it('disables the admin actions while the UI is not live (IR-08)', () => {
    const { el } = configure(true, false);
    expect(el.querySelector<HTMLButtonElement>('.import-areas button')!.disabled).toBe(true);
    expect(el.querySelector<HTMLButtonElement>('.create-room button')!.disabled).toBe(true);
  });

  it('links to the new-thermostat prompts when thermostats are waiting (no-area devices included)', () => {
    const { fixture } = configure(true);
    TestBed.inject(HeatwiseStore).applyEvent({ type: 'suggestions', data: { pending_count: 2 } });
    fixture.detectChanges();
    const row = (fixture.nativeElement as HTMLElement).querySelector('.new-thermostats')!;
    expect(row.textContent).toContain('2 thermostats are waiting');
    expect(row.querySelector('a')?.getAttribute('href')).toBe('/settings/rooms');
  });
});
