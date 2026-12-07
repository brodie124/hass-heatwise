import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { success } from '../../core/api/api-error';
import { HeatwiseApiService } from '../../core/api/heatwise-api.service';
import { RoomGetResult, RoomResult, RoomsListResult, SettingsResult } from '../../core/api/models/commands';
import { Room, Settings, SettingsPatch } from '../../core/api/models/config';
import { UnsavedChangesService } from '../../core/navigation/unsaved-changes.service';
import { SettingsCacheService } from '../../core/state/settings-cache.service';
import { makeRoomState } from '../../core/testing/fixtures';
import { ToastService } from '../../shared/ui';
import { HouseholdDefaultsPageComponent } from './household-defaults-page/household-defaults-page.component';
import { LeaseSettingsPageComponent } from './lease-settings-page/lease-settings-page.component';
import { RoomSettingsPageComponent } from './room-settings-page/room-settings-page.component';
import { SettingsPageComponent } from './settings-page/settings-page.component';
import { buttonByText, fieldValue, goLive, makeRoom, makeSettings, setField, settle } from './testing/spec-helpers';

function makeApi(room: Room, settings: Settings) {
  return {
    getSettingsAsync: vi.fn(() => Promise.resolve(success<SettingsResult>({ settings }))),
    setSettingsAsync: vi.fn((patch: SettingsPatch) =>
      Promise.resolve(
        success<SettingsResult>({
          settings: { ...settings, general: { ...settings.general, ...patch.general } },
        }),
      ),
    ),
    listRoomsAsync: vi.fn(() => Promise.resolve(success<RoomsListResult>({ rooms: [
      room,
    ] }))),
    getRoomAsync: vi.fn(() =>
      Promise.resolve(success<RoomGetResult>({ room, schedule: {} as never, entities: {} as never })),
    ),
    updateRoomAsync: vi.fn((_id: string, fields: Partial<Room>) =>
      Promise.resolve(success<RoomResult>({ room: { ...room, ...fields, revision: room.revision + 1 } })),
    ),
  };
}

// The settings read cache: a settings page opened again renders the cached data at once (no loading state) and
// revalidates in the background without clobbering a draft.
describe('settings read cache on the settings pages', () => {
  let cache: SettingsCacheService;

  function setup(api: ReturnType<typeof makeApi>): void {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: { show: vi.fn() } },
      ],
    });
    goLive({
      rooms: [
        makeRoomState('r1', 'Living room'),
      ],
    });
    cache = TestBed.inject(SettingsCacheService);
  }

  // Renders once, synchronously: what the user sees on the first frame of a second visit.
  function firstFrame<T>(component: Type<T>): ComponentFixture<T> {
    const fixture = TestBed.createComponent(component);
    if (component === (RoomSettingsPageComponent as unknown))
      fixture.componentRef.setInput('id', 'r1');

    fixture.detectChanges();
    return fixture;
  }

  const stale = (): Settings => makeSettings({ general: { boost_duration_min: 40 } });
  const fresh = (): Settings => makeSettings({ general: { boost_duration_min: 50 } });

  describe('household defaults', () => {
    it('renders cached settings on the first frame, then revalidates and applies fresh data without a draft', async () => {
      const api = makeApi(makeRoom(), fresh());
      setup(api);
      cache.setSettings(stale());

      const fixture = firstFrame(HouseholdDefaultsPageComponent);
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('hw-skeleton')).toBeNull();
      expect(fieldValue(root, 'Boost duration')).toBe('40');

      await settle(fixture);
      expect(api.getSettingsAsync).toHaveBeenCalledTimes(1);
      expect(root.querySelector('hw-skeleton')).toBeNull();
      expect(fieldValue(root, 'Boost duration')).toBe('50');
      expect(cache.settings()?.general.boost_duration_min).toBe(50);
      expect(TestBed.inject(UnsavedChangesService).isDirty('household-defaults')).toBe(false);
    });

    it('revalidation does not clobber an unsaved draft', async () => {
      const api = makeApi(makeRoom(), fresh());
      let release: () => void = () => undefined;
      api.getSettingsAsync.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            release = () => resolve(success<SettingsResult>({ settings: fresh() }));
          }),
      );
      setup(api);
      cache.setSettings(stale());

      const fixture = firstFrame(HouseholdDefaultsPageComponent);
      const root = fixture.nativeElement as HTMLElement;
      await settle(fixture);
      setField(root, 'Boost duration', '90');
      await settle(fixture);
      expect(TestBed.inject(UnsavedChangesService).isDirty('household-defaults')).toBe(true);

      release();
      await settle(fixture);
      expect(fieldValue(root, 'Boost duration')).toBe('90');
      expect(TestBed.inject(UnsavedChangesService).isDirty('household-defaults')).toBe(true);
      expect(cache.settings()?.general.boost_duration_min).toBe(50);
    });

    it('without a cache it shows the loading state first', async () => {
      setup(makeApi(makeRoom(), fresh()));

      const fixture = firstFrame(HouseholdDefaultsPageComponent);
      expect((fixture.nativeElement as HTMLElement).querySelector('hw-skeleton')).not.toBeNull();
      await settle(fixture);
      expect((fixture.nativeElement as HTMLElement).querySelector('hw-skeleton')).toBeNull();
    });

    it('a successful save updates the cache with the returned settings', async () => {
      const api = makeApi(makeRoom(), fresh());
      setup(api);
      cache.setSettings(fresh());

      const fixture = firstFrame(HouseholdDefaultsPageComponent);
      const root = fixture.nativeElement as HTMLElement;
      await settle(fixture);
      setField(root, 'Boost duration', '60');
      await settle(fixture);
      buttonByText(root, 'Save')?.click();
      await settle(fixture);

      expect(api.setSettingsAsync).toHaveBeenCalled();
      expect(cache.settings()?.general.boost_duration_min).toBe(60);
    });
  });

  describe('lease settings', () => {
    it('renders cached settings on the first frame without a loading state', async () => {
      const api = makeApi(makeRoom(), fresh());
      setup(api);
      cache.setSettings(stale());

      const fixture = firstFrame(LeaseSettingsPageComponent);
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('hw-skeleton')).toBeNull();
      expect(root.querySelector('hw-form-field')).not.toBeNull();

      await settle(fixture);
      expect(api.getSettingsAsync).toHaveBeenCalledTimes(1);
      expect(TestBed.inject(UnsavedChangesService).isDirty('lease-settings')).toBe(false);
    });
  });

  describe('room settings', () => {
    it('renders the cached room on the first frame, then revalidates in the background', async () => {
      const api = makeApi(makeRoom({ name: 'Fresh name', revision: 4 }), makeSettings());
      setup(api);
      cache.setRoom(makeRoom({ name: 'Cached name' }));

      const fixture = firstFrame(RoomSettingsPageComponent);
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('hw-skeleton')).toBeNull();
      expect(root.querySelector('h1')?.textContent).toContain('Cached name');

      await settle(fixture);
      expect(api.getRoomAsync).toHaveBeenCalledTimes(1);
      expect(root.querySelector('h1')?.textContent).toContain('Fresh name');
      expect(cache.room('r1')?.name).toBe('Fresh name');
      expect(TestBed.inject(UnsavedChangesService).isDirty('room-settings:r1')).toBe(false);
    });

    it('a successful save updates the cached room', async () => {
      const api = makeApi(makeRoom(), makeSettings());
      setup(api);
      cache.setRoom(makeRoom());

      const fixture = firstFrame(RoomSettingsPageComponent);
      await settle(fixture);
      const root = fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click();
      await settle(fixture);
      Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
        .find(option => option.textContent?.includes('Until I resume'))
        ?.click();
      await settle(fixture);
      buttonByText(root, 'Save')?.click();
      await settle(fixture);

      expect(cache.room('r1')?.override_policy).toEqual({ type: 'until_resumed' });
      expect(cache.room('r1')?.revision).toBe(4);
    });
  });

  describe('settings home', () => {
    it('shows cached row values on the first frame', async () => {
      const api = makeApi(makeRoom({ override_policy: { type: 'until_resumed' } }), fresh());
      setup(api);
      cache.setSettings(makeSettings({ lease: { mode: 'aligned' } }));
      cache.setRooms([
        makeRoom({ override_policy: { type: 'until_resumed' } }),
      ], false);

      const fixture = firstFrame(SettingsPageComponent);
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Manual: until resumed');
      await settle(fixture);
      expect(api.listRoomsAsync).toHaveBeenCalledTimes(1);
    });
  });
});
