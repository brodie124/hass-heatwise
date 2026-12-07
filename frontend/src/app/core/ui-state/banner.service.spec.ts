import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SnapshotNotice } from '../api/models/state';
import { HeatwiseStore } from '../state/heatwise-store';
import { makeSnapshot } from '../testing/fixtures';
import { BannerService } from './banner.service';
import { UiStateService } from './ui-state.service';

async function setup(notices: SnapshotNotice[], admin: boolean, url: string) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: '**', children: [] },
      ]),
    ],
  });
  const router = TestBed.inject(Router);
  const service = TestBed.inject(BannerService);
  const ui = TestBed.inject(UiStateService);
  ui.tokensFound();
  ui.socketReady();
  TestBed.inject(HeatwiseStore).applySnapshot(
    makeSnapshot({ user: { id: 'u', is_admin: admin, can_control: true }, notices }),
  );
  await router.navigateByUrl(url);
  return { service, router };
}

const NOTICE: SnapshotNotice[] = [
  { id: 'new_climate_s1', severity: 'warning' },
];

describe('FR-535 admin notice banner', () => {
  it('is not shown on Home', async () => {
    const { service } = await setup(NOTICE, true, '/');
    expect(service.banner()).toBeNull();
  });

  it('says what the notice is and routes to where it is handled, on another page', async () => {
    const { service } = await setup(NOTICE, true, '/settings');
    const banner = service.banner();
    expect(banner?.model.kind).toBe('admin-notice');
    expect(banner?.message).toBe('A new thermostat needs a room.');
    expect(banner?.action).toEqual({ id: 'open-notice', label: 'Manage rooms', path: '/settings/rooms' });
  });

  it('is not shown on the destination page itself', async () => {
    const { service } = await setup(NOTICE, true, '/settings/rooms');
    expect(service.banner()).toBeNull();
  });

  it('follows navigation', async () => {
    const { service, router } = await setup(NOTICE, true, '/settings');
    expect(service.banner()).not.toBeNull();
    await router.navigateByUrl('/settings/rooms');
    expect(service.banner()).toBeNull();
  });

  it('is never shown to a non-admin', async () => {
    const { service } = await setup(NOTICE, false, '/settings');
    expect(service.banner()).toBeNull();
  });

  it('FR-013 explains the tado reminder and opens the checklist sheet instead of a page', async () => {
    const { service } = await setup([
      { id: 'tado_settings', severity: 'warning' },
    ], true, '/settings/backup');
    expect(service.banner()?.message).toBe(
      'Check a few settings in the tado° app so Heatwise can control your thermostats.',
    );
    expect(service.banner()?.action).toEqual({ id: 'open-tado-checklist', label: 'Show checklist' });
  });

  it('falls back to a generic text linking to Settings for an unknown id', async () => {
    const { service } = await setup([
      { id: 'mystery', severity: 'warning' },
    ], true, '/settings/backup');
    expect(service.banner()?.message).toBe('Heatwise has a notice for administrators.');
    expect(service.banner()?.action?.path).toBe('/settings');
  });

  it('mentions how many more notices there are', async () => {
    const { service } = await setup(
      [
        { id: 'tado_settings', severity: 'warning' },
        { id: 'new_climate_s1', severity: 'warning' },
      ],
      true,
      '/settings',
    );
    expect(service.banner()?.message).toContain('And 1 more notice.');
  });
});
