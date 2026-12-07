import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { success } from '../../core/api/api-error';
import { HeatwiseApiService } from '../../core/api/heatwise-api.service';
import { RoomGetResult, RoomResult, SettingsResult } from '../../core/api/models/commands';
import { Room, Settings, SettingsPatch } from '../../core/api/models/config';
import { UnsavedChangesService } from '../../core/navigation/unsaved-changes.service';
import { HeatwiseStore } from '../../core/state/heatwise-store';
import { makeRoomState, makeSnapshot } from '../../core/testing/fixtures';
import { ToastService } from '../../shared/ui';
import { HouseholdDefaultsPageComponent } from './household-defaults-page/household-defaults-page.component';
import { LeaseSettingsPageComponent } from './lease-settings-page/lease-settings-page.component';
import { RoomSettingsPageComponent } from './room-settings-page/room-settings-page.component';
import { buttonByText, goLive, makeRoom, makeSettings, pickOption, setField, settle } from './testing/spec-helpers';

function makeApi(room: Room, settings: Settings) {
  return {
    getSettingsAsync: vi.fn(() => Promise.resolve(success<SettingsResult>({ settings }))),
    setSettingsAsync: vi.fn((patch: SettingsPatch) =>
      Promise.resolve(
        success<SettingsResult>({
          settings: {
            ...settings,
            general: { ...settings.general, ...patch.general },
            lease: { ...settings.lease, ...patch.lease },
          },
        }),
      ),
    ),
    getRoomAsync: vi.fn(() =>
      Promise.resolve(success<RoomGetResult>({ room, schedule: {} as never, entities: {} as never })),
    ),
    updateRoomAsync: vi.fn((_id: string, fields: Partial<Room>) =>
      Promise.resolve(success<RoomResult>({ room: { ...room, ...fields, revision: room.revision + 1 } })),
    ),
  };
}

// Dirty must reflect real draft-vs-saved differences only (NAV-09): a page that was just loaded and not edited is
// never "dirty", whatever order the role / live / load signals arrive in.
describe('NAV-09 settings pages are not dirty without a real edit', () => {
  const unsaved = (): UnsavedChangesService => TestBed.inject(UnsavedChangesService);

  async function mount<T>(
    component: Type<T>,
    api: ReturnType<typeof makeApi>,
    admin: boolean,
  ): Promise<ComponentFixture<T>> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: { show: vi.fn() } },
      ],
    });
    goLive({
      user: { id: 'u1', is_admin: admin, can_control: true },
      rooms: [
        makeRoomState('r1', 'Living room'),
      ],
    });
    const fixture = TestBed.createComponent(component);
    if (component === (RoomSettingsPageComponent as unknown))
      fixture.componentRef.setInput('id', 'r1');

    await settle(fixture);
    return fixture;
  }

  function becomeAdmin(): void {
    TestBed.inject(HeatwiseStore).applySnapshot(
      makeSnapshot({
        user: { id: 'u1', is_admin: true, can_control: true },
        rooms: [
          makeRoomState('r1', 'Living room'),
        ],
      }),
    );
  }

  const policies: readonly [string, Room['override_policy']][] = [
    [
      'inherit',
      null,
    ],
    [
      'until_next_block',
      { type: 'until_next_block' },
    ],
    [
      'fixed_duration',
      { type: 'fixed_duration', duration_min: 45 },
    ],
    [
      'until_resumed',
      { type: 'until_resumed' },
    ],
  ];

  describe('room settings', () => {
    const key = 'room-settings:r1';

    it.each(policies)('not dirty after load as admin (%s)', async (_name, policy) => {
      const fixture = await mount(
        RoomSettingsPageComponent,
        makeApi(makeRoom({ override_policy: policy }), makeSettings()),
        true,
      );
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });

    it.each(policies)('not dirty after load as non-admin, nor when admin arrives later (%s)', async (_name, policy) => {
      const fixture = await mount(
        RoomSettingsPageComponent,
        makeApi(makeRoom({ override_policy: policy }), makeSettings()),
        false,
      );
      expect(unsaved().isDirty(key)).toBe(false);
      becomeAdmin();
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });

    it('is dirty after a real edit, clean after reverting and after saving', async () => {
      const api = makeApi(makeRoom({ override_policy: { type: 'fixed_duration', duration_min: 45 } }), makeSettings());
      const fixture = await mount(RoomSettingsPageComponent, api, true);
      const root = fixture.nativeElement as HTMLElement;

      setField(root, 'Duration', '60');
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(true);

      setField(root, 'Duration', '45');
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(false);

      await pickOption(fixture, root, 'When a room is changed by hand', 'Until I resume');
      expect(unsaved().isDirty(key)).toBe(true);
      buttonByText(root, 'Save')?.click();
      await settle(fixture);
      expect(api.updateRoomAsync).toHaveBeenCalled();
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });

    it('a stored fixed duration without minutes, or a retired policy type, is not dirty after load', async () => {
      for (const stored of [
        { type: 'fixed_duration' },
        { type: 'always_revert' },
      ]) {
        const room = makeRoom({ override_policy: stored as unknown as Room['override_policy'] });
        const fixture = await mount(RoomSettingsPageComponent, makeApi(room, makeSettings()), true);
        expect(unsaved().isDirty(key)).toBe(false);
        fixture.destroy();
        TestBed.resetTestingModule();
      }
    });

    it('a room whose stored policy is missing (undefined) is treated as "household default", not dirty', async () => {
      const room = makeRoom();
      delete (room as Partial<Room>).override_policy;
      const fixture = await mount(RoomSettingsPageComponent, makeApi(room, makeSettings()), true);
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });
  });

  describe('household defaults', () => {
    const key = 'household-defaults';

    it('not dirty after load as admin', async () => {
      const fixture = await mount(HouseholdDefaultsPageComponent, makeApi(makeRoom(), makeSettings()), true);
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });

    it('not dirty after load as non-admin, nor when admin arrives later', async () => {
      const fixture = await mount(HouseholdDefaultsPageComponent, makeApi(makeRoom(), makeSettings()), false);
      expect(unsaved().isDirty(key)).toBe(false);
      becomeAdmin();
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });

    it.each(policies.filter(([
      , policy,
    ]) => policy !== null))(
      'not dirty with a %s default policy, as admin and non-admin',
      async (_name, policy) => {
        for (const admin of [
          true,
          false,
        ]) {
          const settings = makeSettings({
            general: {
              default_override_policy: policy as NonNullable<Room['override_policy']>,
              frost_protection_temp: 7.5,
              boost_temp: 21.5,
            },
          });
          const fixture = await mount(HouseholdDefaultsPageComponent, makeApi(makeRoom(), settings), admin);
          expect(unsaved().isDirty(key)).toBe(false);
          if (!admin) {
            becomeAdmin();
            await settle(fixture);
            expect(unsaved().isDirty(key)).toBe(false);
          }
          fixture.destroy();
          TestBed.resetTestingModule();
        }
      },
    );

    it('is dirty after a real edit, clean after revert and after a successful save', async () => {
      const api = makeApi(makeRoom(), makeSettings());
      const fixture = await mount(HouseholdDefaultsPageComponent, api, true);
      const root = fixture.nativeElement as HTMLElement;

      setField(root, 'Boost duration', '45');
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(true);

      setField(root, 'Boost duration', '30');
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(false);

      setField(root, 'Boost duration', '45');
      await settle(fixture);
      buttonByText(root, 'Save')?.click();
      await settle(fixture);
      expect(api.setSettingsAsync).toHaveBeenCalled();
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });
  });

  describe('lease settings', () => {
    const key = 'lease-settings';

    it('not dirty after load as admin, as non-admin, and when admin arrives later', async () => {
      const admin = await mount(LeaseSettingsPageComponent, makeApi(makeRoom(), makeSettings()), true);
      expect(unsaved().isDirty(key)).toBe(false);
      admin.destroy();
      TestBed.resetTestingModule();

      const fixture = await mount(LeaseSettingsPageComponent, makeApi(makeRoom(), makeSettings()), false);
      expect(unsaved().isDirty(key)).toBe(false);
      becomeAdmin();
      await settle(fixture);
      expect(unsaved().isDirty(key)).toBe(false);
      fixture.destroy();
    });
  });
});
