import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { Room } from '../../../core/api/models/config';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { DialogService, ToastService } from '../../../shared/ui';
import { makeCandidates, makeClimate, makeRoom, makeSchedule, makeSensor } from '../testing/room-fixtures';
import { SplitRoomPageComponent } from './split-room-page.component';

const source = (overrides: Partial<Room> = {}): Room =>
  makeRoom('src', 'Upstairs', {
    revision: 5,
    zones: [
      { entity_id: 'climate.bed', profile: 'tado_homekit' },
      { entity_id: 'climate.study', profile: 'generic' },
      { entity_id: 'climate.landing', profile: 'generic' },
    ],
    sensors: { temperature: 'sensor.study_temp', humidity: 'sensor.study_hum', window_contacts: [] },
    override_policy: { type: 'fixed_duration', duration_min: 120 },
    away_temp: 16,
    presence_enabled: false,
    window_enabled: true,
    preheat_enabled: true,
    preheat_level: 'eco',
    ...overrides,
  });

interface Options {
  room?: Room;
  admin?: boolean;
  confirm?: boolean;
}

async function setup(options: Options = {}) {
  const room = options.room ?? source();
  const api = {
    getRoomAsync: vi.fn(() => Promise.resolve(success({ room, schedule: makeSchedule('src'), entities: {} }))),
    getEntityCandidatesAsync: vi.fn(() =>
      Promise.resolve(
        success(
          makeCandidates({
            climates: [
              makeClimate('climate.bed', 'Bedroom TRV'),
              makeClimate('climate.study', 'Study TRV'),
              makeClimate('climate.landing', 'Landing TRV'),
            ],
            temperature_sensors: [
              makeSensor('sensor.study_temp', 'Study sensor'),
            ],
            humidity_sensors: [
              makeSensor('sensor.study_hum', 'Study humidity'),
            ],
            areas: [
              { area_id: 'study', name: 'Study area' },
            ],
          }),
        ),
      ),
    ),
    listRoomsAsync: vi.fn(() =>
      Promise.resolve(
        success({
          rooms: [
            room,
            makeRoom('k', 'Kitchen'),
          ],
        }),
      ),
    ),
    updateRoomAsync: vi.fn((_id: string, _fields: unknown, _revision?: number): Promise<ApiResult<{ room: Room }>> =>
      Promise.resolve(success({ room: { ...room, revision: 6 } })),
    ),
    createRoomAsync: vi.fn((_params: unknown): Promise<ApiResult<{ room: Room }>> =>
      Promise.resolve(success({ room: makeRoom('new', 'Study') })),
    ),
  };
  const dialogs = { confirmAsync: vi.fn(() => Promise.resolve(options.confirm ?? true)) };
  const navigation = { goBackAsync: vi.fn(() => Promise.resolve()) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HeatwiseApiService, useValue: api },
      { provide: DialogService, useValue: dialogs },
      { provide: NavigationService, useValue: navigation },
    ],
  });
  TestBed.inject(HeatwiseStore).applySnapshot(
    makeSnapshot({ user: { id: 'u', is_admin: options.admin ?? true, can_control: true } }),
  );
  const ui = TestBed.inject(UiStateService);
  ui.tokensFound();
  ui.socketReady();
  ui.snapshotReceived();

  const fixture = TestBed.createComponent(SplitRoomPageComponent);
  fixture.componentRef.setInput('id', 'src');
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  fixture.detectChanges();
  await settle();
  return { fixture, api, dialogs, navigation, ui, settle, el: fixture.nativeElement as HTMLElement };
}

const box = (el: HTMLElement, label: string) =>
  Array.from(el.querySelectorAll<HTMLElement>('hw-checkbox'))
    .find(item => item.textContent?.includes(label))!
    .querySelector<HTMLInputElement>('input')!;
const setName = (el: HTMLElement, value: string) => {
  const input = el.querySelector<HTMLInputElement>('.new-name input')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
const start = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.start button')!;
const lastToast = () => TestBed.inject(ToastService).toasts().at(-1)?.message;

describe('FR-125 / FR-542 S-06 split room: choosing', () => {
  it('loads the room, its schedule, the candidates and the room names when it opens', async () => {
    const { api, el } = await setup();
    expect(api.getRoomAsync).toHaveBeenCalledWith('src');
    expect(api.getEntityCandidatesAsync).toHaveBeenCalledTimes(1);
    expect(api.listRoomsAsync).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('Bedroom TRV');
    expect(el.textContent).toContain('Study sensor');
  });

  it('needs a name, at least one thermostat to move and at least one that stays', async () => {
    const { el, settle } = await setup();
    expect(start(el).disabled).toBe(true);

    box(el, 'Study TRV').click();
    setName(el, 'Study');
    await settle();
    expect(start(el).disabled).toBe(false);

    box(el, 'Bedroom TRV').click();
    box(el, 'Landing TRV').click();
    await settle();
    expect(el.textContent).toContain('At least one thermostat must stay in this room.');
    expect(start(el).disabled).toBe(true);
  });

  it('checks the new name against the active rooms before starting, case-insensitively', async () => {
    const { el, api, settle } = await setup();
    box(el, 'Study TRV').click();
    setName(el, ' kitchen ');
    await settle();
    expect(el.querySelector('.new-name')?.textContent).toContain('A room with this name already exists.');
    expect(start(el).disabled).toBe(true);
    expect(api.updateRoomAsync).not.toHaveBeenCalled();
  });

  it('opens an archived room as unavailable (split is for active rooms only)', async () => {
    const { el } = await setup({ room: source({ deleted_at: '2026-11-10T08:00:00Z' }) });
    expect(el.textContent).toContain('An archived room cannot be split.');
    expect(el.querySelector('.start')).toBeNull();
  });
});

describe('FR-125 S-06 split room: the update-then-create sequence', () => {
  async function choose(el: HTMLElement, settle: () => Promise<void>) {
    box(el, 'Study TRV').click();
    setName(el, ' Study ');
    await settle();
  }

  it('confirms, updates the source with expected_revision, then creates the new room with a copy of schedule and settings', async () => {
    const { el, api, dialogs, navigation, settle } = await setup();
    await choose(el, settle);
    start(el).click();
    await settle();

    expect(dialogs.confirmAsync).toHaveBeenCalledTimes(1);
    const confirm = dialogs.confirmAsync.mock.calls[0] as unknown as [{ message: string }];
    expect(confirm[0].message).toBe(
      'Move 1 thermostat to the new room Study? It starts with a copy of the schedule and settings of Upstairs.',
    );

    // Step 1: the source loses the moved thermostat and keeps the rest, guarded by expected_revision.
    expect(api.updateRoomAsync.mock.calls[0]).toEqual([
      'src',
      {
        zones: [
          { entity_id: 'climate.bed', profile: 'tado_homekit' },
          { entity_id: 'climate.landing', profile: 'generic' },
        ],
        sensors: { temperature: 'sensor.study_temp', humidity: 'sensor.study_hum', window_contacts: [] },
      },
      5,
    ]);

    // Step 2: the new room with the moved zone and a copy of the settings and schedule.
    const created = api.createRoomAsync.mock.calls[0][0] as Record<string, unknown>;
    expect(created).toMatchObject({
      name: 'Study',
      zones: [
        { entity_id: 'climate.study', profile: 'generic' },
      ],
      area_id: null,
      override_policy: { type: 'fixed_duration', duration_min: 120 },
      away_temp: 16,
      presence_enabled: false,
      window_enabled: true,
      preheat_enabled: true,
    });
    expect(created['schedule']).toEqual(makeSchedule('src').days);
    expect(created['sensors']).toBeUndefined();

    // Step 3: the non-default preheat level on the new room.
    expect(api.updateRoomAsync.mock.calls[1]).toEqual([
      'new',
      { preheat_level: 'eco' },
    ]);

    // Order: update source -> create -> update new.
    const order = [
      api.updateRoomAsync.mock.invocationCallOrder[0],
      api.createRoomAsync.mock.invocationCallOrder[0],
      api.updateRoomAsync.mock.invocationCallOrder[1],
    ];
    expect(order).toEqual([
      ...order,
    ].sort((a, b) => a - b));
    expect(lastToast()).toBe('Study created');
    expect(navigation.goBackAsync).toHaveBeenCalledWith('/settings/rooms');
  });

  it('moves the chosen sensors and the area with the thermostat', async () => {
    const { el, api, settle } = await setup({ room: source({ preheat_level: 'comfort' }) });
    await choose(el, settle);
    box(el, 'Temperature (display only): Study sensor').click();
    await settle();
    start(el).click();
    await settle();
    expect((api.updateRoomAsync.mock.calls[0][1] as { sensors: unknown }).sensors).toEqual({
      temperature: null,
      humidity: 'sensor.study_hum',
      window_contacts: [],
    });
    expect((api.createRoomAsync.mock.calls[0][0] as { sensors: unknown }).sensors).toEqual({
      temperature: 'sensor.study_temp',
      humidity: null,
    });
    // Comfort is the default: no step 3.
    expect(api.updateRoomAsync).toHaveBeenCalledTimes(1);
  });

  it('leaves the source in write mode "all" when its primary thermostat moves (04 step 1)', async () => {
    const { el, api, settle } = await setup({
      room: source({ zone_write_mode: 'primary', primary_zone: 'climate.study', preheat_level: 'comfort' }),
    });
    await choose(el, settle);
    start(el).click();
    await settle();
    expect(api.updateRoomAsync.mock.calls[0][1]).toMatchObject({ zone_write_mode: 'all', primary_zone: null });
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const { el, api, settle } = await setup({ confirm: false });
    await choose(el, settle);
    start(el).click();
    await settle();
    expect(api.updateRoomAsync).not.toHaveBeenCalled();
    expect(api.createRoomAsync).not.toHaveBeenCalled();
  });

  it('stops after a revision_conflict on step 1 and creates nothing', async () => {
    const { el, api, settle } = await setup();
    api.updateRoomAsync.mockResolvedValueOnce(
      failure('revision_conflict', 'conflict', { current: source({ revision: 8 }) }),
    );
    await choose(el, settle);
    start(el).click();
    await settle();
    expect(api.createRoomAsync).not.toHaveBeenCalled();
    expect(lastToast()).toBe('This room was changed elsewhere. Reload it and try again.');
    expect(el.querySelector('.step2-failed')).toBeNull();
  });

  it('stops after any other step 1 failure without creating a room', async () => {
    const { el, api, settle } = await setup();
    api.updateRoomAsync.mockResolvedValueOnce(failure('zone_in_use'));
    await choose(el, settle);
    start(el).click();
    await settle();
    expect(api.createRoomAsync).not.toHaveBeenCalled();
    expect(lastToast()).toBe('The room could not be split. Nothing was changed.');
  });
});

describe('FR-125 S-06 split room: the second step fails', () => {
  async function failSecondStep(code = 'home_assistant_error') {
    const context = await setup({ room: source({ preheat_level: 'comfort' }) });
    context.api.createRoomAsync.mockResolvedValueOnce(failure(code));
    box(context.el, 'Study TRV').click();
    setName(context.el, 'Study');
    await context.settle();
    start(context.el).click();
    await context.settle();
    return context;
  }

  it('keeps a persistent notice with Retry and Undo and says the thermostats are in no room', async () => {
    const { el } = await failSecondStep();
    const banner = el.querySelector('.step2-failed')!;
    expect(banner.textContent).toContain('The new room could not be created');
    expect(banner.textContent).toContain('Study TRV');
    expect(banner.textContent).toContain('not controlled by Heatwise');
    expect(el.querySelector('.retry')).not.toBeNull();
    expect(el.querySelector('.undo')).not.toBeNull();
    expect(el.querySelector('.start')).toBeNull();
  });

  it('Retry runs the create again only (step 1 is not repeated) and finishes the split', async () => {
    const { el, api, settle, navigation } = await failSecondStep();
    el.querySelector<HTMLButtonElement>('.retry button')!.click();
    await settle();
    expect(api.createRoomAsync).toHaveBeenCalledTimes(2);
    expect(api.updateRoomAsync).toHaveBeenCalledTimes(1);
    expect(navigation.goBackAsync).toHaveBeenCalledWith('/settings/rooms');
    expect(lastToast()).toBe('Study created');
  });

  it('Undo puts the thermostats and sensors back with the revision step 1 produced', async () => {
    const { el, api, settle } = await failSecondStep();
    el.querySelector<HTMLButtonElement>('.undo button')!.click();
    await settle();
    const calls = api.updateRoomAsync.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual([
      'src',
      {
        zones: source().zones,
        sensors: source().sensors,
        zone_write_mode: 'all',
        primary_zone: null,
      },
      6,
    ]);
    expect(lastToast()).toBe('The thermostats are back in the original room.');
    expect(el.querySelector('.step2-failed')).toBeNull();
    expect(el.querySelector('.start')).not.toBeNull();
  });

  it('keeps offering Retry and Undo when Undo fails', async () => {
    const { el, api, settle } = await failSecondStep();
    api.updateRoomAsync.mockResolvedValueOnce(failure('revision_conflict'));
    el.querySelector<HTMLButtonElement>('.undo button')!.click();
    await settle();
    expect(lastToast()).toBe('The thermostats could not be put back. Try again.');
    expect(el.querySelector('.undo')).not.toBeNull();
    expect(el.querySelector('.retry')).not.toBeNull();
  });

  it('shows a name_conflict on the name so it can be changed before Retry', async () => {
    const { el, api, settle } = await failSecondStep('name_conflict');
    expect(el.querySelector('.step2-failed')?.textContent).toContain('A room with this name already exists.');
    expect(el.querySelector('.new-name')?.textContent).toContain('A room with this name already exists.');
    setName(el, 'Study 2');
    await settle();
    el.querySelector<HTMLButtonElement>('.retry button')!.click();
    await settle();
    expect((api.createRoomAsync.mock.calls[1][0] as { name: string }).name).toBe('Study 2');
  });

  it('disables Retry and Undo while the UI is not live (IR-08)', async () => {
    const { el, ui, settle } = await failSecondStep();
    ui.socketDisconnected();
    await settle();
    expect(el.querySelector<HTMLButtonElement>('.retry button')!.disabled).toBe(true);
    expect(el.querySelector<HTMLButtonElement>('.undo button')!.disabled).toBe(true);
  });
});
