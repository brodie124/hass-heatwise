import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { goLive, makeRoom, makeSettings, normalise, settle } from '../testing/spec-helpers';
import { SettingsPageComponent } from './settings-page.component';

function makeApi() {
  return {
    listRoomsAsync: vi.fn(() =>
      Promise.resolve(
        success({
          rooms: [
            makeRoom({
              id: 'r1',
              name: 'Living room',
              override_policy: { type: 'until_next_block' },
              zones: [
                { entity_id: 'climate.living', profile: 'tado_homekit' },
              ],
            }),
            makeRoom({ id: 'r2', name: 'Bedroom', override_policy: { type: 'until_resumed' } }),
            makeRoom({ id: 'r3', name: 'Kitchen', override_policy: null }),
          ],
        }),
      ),
    ),
    getSettingsAsync: vi.fn(() => Promise.resolve(success({ settings: makeSettings({ lease: { mode: 'aligned' } }) }))),
    resetNoticeAsync: vi.fn(() => Promise.resolve(success({}))),
    getStateAsync: vi.fn(() => Promise.resolve(success(makeSnapshot()))),
  };
}

describe('S-05 settings index (FR-521, FR-529, IR-13)', () => {
  let fixture: ComponentFixture<SettingsPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;

  async function create(isAdmin: boolean, pending = isAdmin ? 2 : 0, tado = true): Promise<void> {
    api = makeApi();
    if (!tado)
      api.listRoomsAsync.mockImplementation(() => Promise.resolve(success({ rooms: [
        makeRoom({ id: 'r1', name: 'Living room', zones: [] }),
      ] })));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
      ],
    });
    goLive({
      user: { id: 'u1', is_admin: isAdmin, can_control: true },
      pending_suggestions: pending,
      rooms: [
        makeRoomState('r1', 'Living room'),
        makeRoomState('r2', 'Bedroom', { sort_order: 1 }),
        makeRoomState('r3', 'Kitchen', { sort_order: 2 }),
      ],
    });
    fixture = TestBed.createComponent(SettingsPageComponent);
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  const rowTexts = (): string[] => Array.from(root.querySelectorAll('hw-list-row')).map(row => normalise(row));
  const hrefs = (): string[] =>
    Array.from(root.querySelectorAll('a.row')).map(link => link.getAttribute('href') ?? '');

  it('FR-529 / IR-13: hides every admin item from a non-admin and shows the one-line note', async () => {
    await create(false);

    expect(root.textContent).toContain('More settings are available to Home Assistant administrators.');
    expect(rowTexts().join('|')).toContain('Appearance');
    expect(rowTexts().join('|')).toContain('About');
    for (const hidden of [
      'Living room',
      'Manage rooms',
      'Defaults',
      'Tado manual-control timer',
      'Backup',
    ])
      expect(root.textContent).not.toContain(hidden);

    expect(api.listRoomsAsync).not.toHaveBeenCalled();
    expect(api.getSettingsAsync).not.toHaveBeenCalled();
  });

  it('FR-521 / FR-218: shows rooms with their override policy (or the household default they follow), household items and links for an admin', async () => {
    await create(true);

    const texts = rowTexts();
    expect(texts.some(row => row.includes('Living room') && row.includes('Manual: next block'))).toBe(true);
    expect(texts.some(row => row.includes('Bedroom') && row.includes('Manual: until resumed'))).toBe(true);
    expect(
      texts.some(row => row.includes('Kitchen') && row.includes('Household default · Until next schedule change')),
    ).toBe(true);
    expect(
      texts.some(row => row.includes('Tado manual-control timer') && row.includes('Matches the Tado schedule')),
    ).toBe(true);
    expect(texts.some(row => row.includes('Backup'))).toBe(true);
    expect(root.textContent).not.toContain('More settings are available');
    expect(hrefs()).toEqual(
      expect.arrayContaining([
        '/settings/general',
        '/settings/room/r1',
        '/settings/room/r2',
        '/settings/rooms',
        '/settings/defaults',
        '/settings/lease',
        '/settings/backup',
      ]),
    );
  });

  it('shows the new-thermostat count and dot on Manage rooms with a text alternative (IR-23, IR-25)', async () => {
    await create(true);

    const manage = Array.from(root.querySelectorAll('hw-list-row')).find(row =>
      normalise(row).includes('Manage rooms'),
    );
    expect(normalise(manage as Element)).toContain('2 new thermostats');
    expect(manage?.querySelector('[aria-label="New thermostat found"]')).not.toBeNull();
  });

  it('IR-25: current values are the second line of their row and no row carries a leading icon or a trailing value column', async () => {
    await create(true);

    const rows = Array.from(root.querySelectorAll('hw-list-row'));
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.querySelector('.value'), normalise(row)).toBeNull();
      expect(row.querySelector('.row > hw-icon:first-child:not(:last-child)'), normalise(row)).toBeNull();
      expect(row.classList.contains('hw-bleed')).toBe(true);
    }
    const living = rows.find(row => normalise(row).includes('Living room'));
    expect(living?.querySelector('.secondary')?.textContent).toContain('Manual: next block');
  });

  it('FR-013: admins can reopen the tado° checklist and ask to be reminded again', async () => {
    await create(true);

    const remind = Array.from(root.querySelectorAll('hw-list-row')).find(row =>
      normalise(row).includes('Remind me again'),
    )!;
    expect(normalise(root)).toContain('tado° app checklist');
    remind.querySelector<HTMLElement>('button')!.click();
    await settle(fixture);
    expect(api.resetNoticeAsync).toHaveBeenCalledWith('tado_settings');
  });

  it('FR-013: hides the tado° checklist rows when no room has a tado_homekit zone', async () => {
    await create(true, 0, false);
    expect(normalise(root)).not.toContain('tado° app checklist');
    expect(normalise(root)).not.toContain('Remind me again');
  });

  it('FR-013: a non-admin sees no tado° checklist row', async () => {
    await create(false);
    expect(normalise(root)).not.toContain('tado° app checklist');
  });

  it('FR-521 / FR-218: room rows sit under a titled, described manual-changes section', async () => {
    await create(true);

    const section = root.querySelector('section[aria-labelledby="settings-rooms"]') as HTMLElement;
    expect(section.querySelector('h2')?.textContent?.trim()).toBe('Manual changes per room');
    expect(section.querySelector('.note')?.textContent).toContain('How long a temperature you set by hand lasts');
    expect(Array.from(section.querySelectorAll('hw-list-row')).map(row => normalise(row))).toEqual([
      expect.stringContaining('Living room'),
      expect.stringContaining('Bedroom'),
      expect.stringContaining('Kitchen'),
    ]);
    expect(normalise(section)).not.toContain('Manage rooms');
  });

  it('FR-521: Manage rooms has its own labelled section and says what it is for when nothing is pending', async () => {
    await create(true, 0);

    const section = root.querySelector('section[aria-labelledby="settings-manage"]') as HTMLElement;
    expect(section.querySelector('h2')?.textContent?.trim()).toBe('Rooms and thermostats');
    const manage = section.querySelector('hw-list-row') as HTMLElement;
    expect(normalise(manage)).toContain('Add, rename, split or archive rooms');
    expect(manage.querySelector('[aria-label="New thermostat found"]')).toBeNull();
  });

  it('FR-521: the pending count replaces the purpose text on Manage rooms', async () => {
    await create(true, 1);

    const manage = Array.from(root.querySelectorAll('hw-list-row')).find(row =>
      normalise(row).includes('Manage rooms'),
    );
    expect(normalise(manage as Element)).toContain('1 new thermostat');
    expect(normalise(manage as Element)).not.toContain('Add, rename');
  });

  it('shows the Presence row (S-05d) and no Paired phones row (P2)', async () => {
    await create(true);

    expect(root.textContent).toContain('Presence');
    expect(root.querySelector('a[href="/settings/presence"]')).not.toBeNull();
    expect(root.textContent).not.toContain('Paired phones');
  });
});
