import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { EntityCandidates, Room } from '../../../core/api/models/config';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { DialogService, ToastService } from '../../../shared/ui';
import { RoomEditorSeedService } from '../model/room-editor-seed.service';
import { pickOption, selectedText } from '../../settings/testing/spec-helpers';
import { makeCandidates, makeClimate, makeRoom, makeSensor } from '../testing/room-fixtures';
import { RoomEditorComponent } from './room-editor.component';

const KEY = 'room-editor:test';

interface Options {
  roomId?: string | null;
  room?: Room;
  candidates?: EntityCandidates;
  admin?: boolean;
  live?: boolean;
  seed?: { suggestionId: string; name: string; areaId: string | null; entityId: string };
  // `heatwise/rooms/get` answers room_not_found (as the integration does for an archived room); `archive` is what
  // `heatwise/rooms/list` with include_archived returns.
  getNotFound?: boolean;
  archive?: Room[];
}

const defaultCandidates = (): EntityCandidates =>
  makeCandidates({
    climates: [
      makeClimate('climate.bed_a', 'Bedroom radiator left', { area_id: 'bedroom', area_name: 'Bedroom' }),
      makeClimate('climate.bed_b', 'Bedroom radiator right', {
        area_id: 'bedroom',
        area_name: 'Bedroom',
        suggested_profile: 'tado_homekit',
      }),
      makeClimate('climate.landing', 'Landing radiator', { area_id: 'landing', area_name: 'Landing' }),
      makeClimate('climate.lounge', 'Lounge radiator', {
        area_id: 'living',
        area_name: 'Living room',
        assigned_room_id: 'r1',
      }),
      makeClimate('climate.study', 'Study TRV'),
    ],
    temperature_sensors: [
      makeSensor('sensor.bed_temp', 'Bedroom sensor'),
    ],
    humidity_sensors: [
      makeSensor('sensor.bed_hum', 'Bedroom humidity'),
    ],
    areas: [
      { area_id: 'bedroom', name: 'Bedroom' },
      { area_id: 'landing', name: 'Landing' },
    ],
  });

function makeApi(options: Options) {
  const candidates = options.candidates ?? defaultCandidates();
  return {
    getEntityCandidatesAsync: vi.fn(() => Promise.resolve(success(candidates))),
    getRoomAsync: vi.fn(() =>
      options.getNotFound === true
        ? Promise.resolve(failure('room_not_found'))
        : Promise.resolve(success({ room: options.room ?? makeRoom('x', 'x'), schedule: {}, entities: {} })),
    ),
    listRoomsAsync: vi.fn((_includeArchived?: boolean) => Promise.resolve(success({ rooms: options.archive ?? [] }))),
    createRoomAsync: vi.fn(() => Promise.resolve(success({ room: makeRoom('new', 'Created') }))),
    updateRoomAsync: vi.fn((_id: string, _fields: unknown, _revision?: number): Promise<ApiResult<{ room: Room }>> =>
      Promise.resolve(success({ room: options.room ?? makeRoom('x', 'x') })),
    ),
    deleteRoomAsync: vi.fn(() => Promise.resolve(success({ room: makeRoom('x', 'x') }))),
    restoreRoomAsync: vi.fn(() =>
      Promise.resolve(success({ room: makeRoom('x', 'x'), dropped_zones: [] as string[] })),
    ),
    getSettingsAsync: vi.fn(() => Promise.resolve(success({ settings: { general: { archive_retention_days: 30 } } }))),
  };
}

async function setup(options: Options = {}) {
  const api = makeApi(options);
  const dialogs = {
    confirmAsync: vi.fn(() => Promise.resolve(true)),
    open: vi.fn(() => ({})),
    closedAsync: vi.fn(() => Promise.resolve<string | null | undefined>(null)),
  };
  const navigation = { goBackAsync: vi.fn(() => Promise.resolve()) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HeatwiseApiService, useValue: api },
      { provide: DialogService, useValue: dialogs },
      { provide: NavigationService, useValue: navigation },
    ],
  });
  const store = TestBed.inject(HeatwiseStore);
  const ui = TestBed.inject(UiStateService);
  store.applySnapshot(
    makeSnapshot({
      user: { id: 'u', is_admin: options.admin ?? true, can_control: true },
      rooms: [
        makeRoomState('r1', 'Living room'),
      ],
    }),
  );
  if (options.live !== false) {
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
  }
  if (options.seed !== undefined)
    TestBed.inject(RoomEditorSeedService).set(options.seed);

  const fixture = TestBed.createComponent(RoomEditorComponent);
  fixture.componentRef.setInput('roomId', options.roomId ?? null);
  fixture.componentRef.setInput('unsavedChangesKey', KEY);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  fixture.detectChanges();
  await settle();
  return {
    fixture,
    api,
    dialogs,
    navigation,
    store,
    ui,
    settle,
    el: fixture.nativeElement as HTMLElement,
    unsaved: TestBed.inject(UnsavedChangesService),
  };
}

const setName = (el: HTMLElement, value: string) => {
  const input = el.querySelector<HTMLInputElement>('.name input')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
const zoneBox = (el: HTMLElement, label: string) =>
  Array.from(el.querySelectorAll<HTMLElement>('.zone hw-checkbox'))
    .find(box => box.textContent?.includes(label))!
    .querySelector<HTMLInputElement>('input')!;
const toggleZone = (el: HTMLElement, label: string) => zoneBox(el, label).click();
const save = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.save button')!;
const lastToast = () => TestBed.inject(ToastService).toasts().at(-1)?.message;

describe('FR-104 / FR-522 S-06 room editor: create', () => {
  it('loads the thermostat and sensor lists when the editor opens (DF-02)', async () => {
    const { api } = await setup();
    expect(api.getEntityCandidatesAsync).toHaveBeenCalledTimes(1);
    expect(api.getRoomAsync).not.toHaveBeenCalled();
  });

  it('waits for a live connection before loading (reads need a connection)', async () => {
    const { api, ui, settle } = await setup({ live: false });
    expect(api.getEntityCandidatesAsync).not.toHaveBeenCalled();
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
    await settle();
    expect(api.getEntityCandidatesAsync).toHaveBeenCalledTimes(1);
  });

  it('groups thermostats by area and disables one that is already in another room with "In Living room"', async () => {
    const { el } = await setup();
    const groups = Array.from(el.querySelectorAll('.group-title')).map(node => node.textContent);
    expect(groups).toEqual([
      'Bedroom',
      'Landing',
      'Living room',
      'No area',
    ]);
    expect(zoneBox(el, 'Lounge radiator').disabled).toBe(true);
    expect(el.textContent).toContain('In Living room');
    expect(zoneBox(el, 'Landing radiator').disabled).toBe(false);
  });

  it('does not offer a create-time write mode or enabled flag (04 rooms/create has neither)', async () => {
    const { el } = await setup();
    expect(el.querySelector('.write-mode')).toBeNull();
    expect(el.querySelector('.enabled')).toBeNull();
  });

  it('requires a name and at least one thermostat (FR-104) and sends nothing while invalid', async () => {
    const { el, api, settle } = await setup();
    save(el).click();
    await settle();
    expect(api.createRoomAsync).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Enter a name for the room.');
    expect(el.textContent).toContain('Pick at least one thermostat.');
  });

  it('rejects a name made of spaces only', async () => {
    const { el, api, settle } = await setup();
    setName(el, '   ');
    toggleZone(el, 'Landing radiator');
    save(el).click();
    await settle();
    expect(api.createRoomAsync).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Enter a name for the room.');
  });

  it('allows at most 8 thermostats (FR-104)', async () => {
    const climates = Array.from({ length: 9 }, (_, i) => makeClimate(`climate.t${i}`, `Thermostat ${i}`));
    const { el, api, settle } = await setup({ candidates: makeCandidates({ climates }) });
    setName(el, 'Big room');
    for (let i = 0; i < 9; i++)
      toggleZone(el, `Thermostat ${i}`);

    save(el).click();
    await settle();
    expect(el.textContent).toContain('A room can have at most 8 thermostats.');
    expect(api.createRoomAsync).not.toHaveBeenCalled();
  });

  it('creates the room with the selected zones, the suggested hardware profile and the chosen area', async () => {
    const { el, api, settle, navigation } = await setup();
    setName(el, '  Bedroom  ');
    toggleZone(el, 'Bedroom radiator left');
    toggleZone(el, 'Bedroom radiator right');
    save(el).click();
    await settle();

    expect(api.createRoomAsync).toHaveBeenCalledWith({
      name: 'Bedroom',
      zones: [
        { entity_id: 'climate.bed_a', profile: 'generic' },
        { entity_id: 'climate.bed_b', profile: 'tado_homekit' },
      ],
      area_id: null,
    });
    expect(lastToast()).toBe('Created created');
    expect(navigation.goBackAsync).toHaveBeenCalledWith('/settings/rooms');
  });

  it('is pre-filled from a new-thermostat prompt and sends from_suggestion_id (FR-124)', async () => {
    const { el, api, settle } = await setup({
      seed: { suggestionId: 's2', name: 'Study TRV', areaId: null, entityId: 'climate.study' },
    });
    expect(el.querySelector<HTMLInputElement>('.name input')!.value).toBe('Study TRV');
    expect(zoneBox(el, 'Study TRV').checked).toBe(true);
    save(el).click();
    await settle();
    expect(api.createRoomAsync).toHaveBeenCalledWith({
      name: 'Study TRV',
      zones: [
        { entity_id: 'climate.study', profile: 'generic' },
      ],
      area_id: null,
      from_suggestion_id: 's2',
    });
  });

  it('shows name_conflict next to the name and keeps the form (FR-103)', async () => {
    const { el, api, settle } = await setup();
    api.createRoomAsync.mockResolvedValueOnce(failure('name_conflict'));
    setName(el, 'Bedroom');
    toggleZone(el, 'Landing radiator');
    save(el).click();
    await settle();
    expect(el.querySelector('.name')?.textContent).toContain('A room with this name already exists.');

    // Changing the name clears the message.
    setName(el, 'Bedroom 2');
    await settle();
    expect(el.querySelector('.name')?.textContent).not.toContain('already exists');
  });

  it('shows zone_in_use on the thermostat list and refreshes the candidates (FR-104)', async () => {
    const { el, api, settle } = await setup();
    api.createRoomAsync.mockResolvedValueOnce(failure('zone_in_use'));
    setName(el, 'Landing');
    toggleZone(el, 'Landing radiator');
    save(el).click();
    await settle();
    expect(el.querySelector('.zones')?.textContent).toContain('now belongs to another room');
    expect(api.getEntityCandidatesAsync).toHaveBeenCalledTimes(2);
  });

  it('shows entity_not_eligible on the thermostat list', async () => {
    const { el, api, settle } = await setup();
    api.createRoomAsync.mockResolvedValueOnce(failure('entity_not_eligible'));
    setName(el, 'Landing');
    toggleZone(el, 'Landing radiator');
    save(el).click();
    await settle();
    expect(el.querySelector('.zones')?.textContent).toContain('can no longer be used');
  });

  it('shows invalid_format as a form-level error', async () => {
    const { el, api, settle } = await setup();
    api.createRoomAsync.mockResolvedValueOnce(failure('invalid_format'));
    setName(el, 'Landing');
    toggleZone(el, 'Landing radiator');
    save(el).click();
    await settle();
    expect(el.textContent).toContain('Some of the values are not valid.');
  });

  it('never offers an external sensor as a control input (FR-523): the sensor is labelled display only', async () => {
    const { el } = await setup();
    expect(el.querySelector('.temperature-sensor')?.textContent).toContain('Temperature (display only)');
    expect(el.querySelector('.temperature-sensor')?.textContent).toContain(
      'Shown on screen only; thermostats still regulate with their own sensor.',
    );
  });
});

describe('FR-522 / NAV-09 S-06 room editor: unsaved changes', () => {
  it('reports unsaved edits to the guard registry and clears them after saving', async () => {
    const { el, unsaved, settle } = await setup();
    expect(unsaved.isDirty(KEY)).toBe(false);
    setName(el, 'Bedroom');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(true);
    toggleZone(el, 'Landing radiator');
    save(el).click();
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(false);
  });

  it('does not treat a pre-filled create form as an edit, but a change from it is (NAV-09)', async () => {
    const { el, unsaved, settle } = await setup({
      seed: { suggestionId: 's2', name: 'Study TRV', areaId: null, entityId: 'climate.study' },
    });
    expect(unsaved.isDirty(KEY)).toBe(false);
    setName(el, 'Study');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(true);
    setName(el, 'Study TRV');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(false);
  });

  it('is not dirty on a blank create form until the user edits it, and reverting clears it (NAV-09)', async () => {
    const { el, unsaved, settle } = await setup();
    expect(unsaved.isDirty(KEY)).toBe(false);
    setName(el, 'A');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(true);
    setName(el, '');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(false);
  });

  it('does not prompt when an existing room is opened and left unchanged; edit and revert toggle it (NAV-09)', async () => {
    const { el, unsaved, settle } = await setup({ roomId: 'r2', room: makeRoom('r2', 'Bedroom') });
    expect(unsaved.isDirty(KEY)).toBe(false);
    setName(el, 'Master');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(true);
    setName(el, 'Bedroom');
    await settle();
    expect(unsaved.isDirty(KEY)).toBe(false);
  });
});

describe('FR-522 / FR-106 / FR-107 S-06 room editor: edit', () => {
  const room = () =>
    makeRoom('r2', 'Bedroom', {
      zones: [
        { entity_id: 'climate.bed_a', profile: 'generic' },
        { entity_id: 'climate.bed_b', profile: 'tado_homekit' },
      ],
      revision: 7,
    });

  it('loads the room and the candidate lists together on open', async () => {
    const { api, el } = await setup({ roomId: 'r2', room: room() });
    expect(api.getRoomAsync).toHaveBeenCalledWith('r2');
    expect(api.getEntityCandidatesAsync).toHaveBeenCalledTimes(1);
    expect(el.querySelector<HTMLInputElement>('.name input')!.value).toBe('Bedroom');
    expect(zoneBox(el, 'Bedroom radiator left').checked).toBe(true);
    expect(zoneBox(el, 'Landing radiator').checked).toBe(false);
  });

  it('keeps Save disabled until something changed, then sends only the changed fields with expected_revision', async () => {
    const { el, api, settle } = await setup({ roomId: 'r2', room: room() });
    expect(save(el).disabled).toBe(true);
    setName(el, 'Master bedroom');
    await settle();
    expect(save(el).disabled).toBe(false);
    save(el).click();
    await settle();
    expect(api.updateRoomAsync).toHaveBeenCalledWith('r2', { name: 'Master bedroom' }, 7);
  });

  it('sends the new zone list when a thermostat is added', async () => {
    const { el, api, settle } = await setup({ roomId: 'r2', room: room() });
    toggleZone(el, 'Landing radiator');
    await settle();
    save(el).click();
    await settle();
    const [
      , fields,
      revision,
    ] = api.updateRoomAsync.mock.calls[0];
    expect(revision).toBe(7);
    expect(fields).toEqual({
      zones: [
        { entity_id: 'climate.bed_a', profile: 'generic' },
        { entity_id: 'climate.bed_b', profile: 'tado_homekit' },
        { entity_id: 'climate.landing', profile: 'generic' },
      ],
    });
  });

  it('offers the write mode from two zones on (FR-106)', async () => {
    const { el } = await setup({ roomId: 'r2', room: room() });
    expect(el.querySelector('.write-mode')).not.toBeNull();
  });

  it('offers Reload or Overwrite on a revision_conflict (FR-520 style, 04 expected_revision)', async () => {
    const current = { ...room(), name: 'Bedroom (other)', revision: 9 };
    const { el, api, dialogs, settle } = await setup({ roomId: 'r2', room: room() });
    api.updateRoomAsync.mockResolvedValueOnce(failure('revision_conflict', 'conflict', { current }));
    dialogs.closedAsync.mockResolvedValueOnce('overwrite');
    setName(el, 'Master bedroom');
    await settle();
    save(el).click();
    await settle();
    expect(dialogs.open).toHaveBeenCalledTimes(1);
    // Overwrite resends the user's change on top of the current revision.
    expect(api.updateRoomAsync).toHaveBeenLastCalledWith('r2', { name: 'Master bedroom' }, 9);
  });

  it('Reload replaces the form with the current version', async () => {
    const current = { ...room(), name: 'Bedroom (other)', revision: 9 };
    const { el, api, dialogs, settle, unsaved } = await setup({ roomId: 'r2', room: room() });
    api.updateRoomAsync.mockResolvedValueOnce(failure('revision_conflict', 'conflict', { current }));
    dialogs.closedAsync.mockResolvedValueOnce('reload');
    setName(el, 'Master bedroom');
    await settle();
    save(el).click();
    await settle();
    expect(el.querySelector<HTMLInputElement>('.name input')!.value).toBe('Bedroom (other)');
    expect(unsaved.isDirty(KEY)).toBe(false);
    expect(api.updateRoomAsync).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft when the conflict dialog is dismissed', async () => {
    const current = { ...room(), revision: 9 };
    const { el, api, dialogs, settle } = await setup({ roomId: 'r2', room: room() });
    api.updateRoomAsync.mockResolvedValueOnce(failure('revision_conflict', 'conflict', { current }));
    dialogs.closedAsync.mockResolvedValueOnce(null);
    setName(el, 'Master bedroom');
    await settle();
    save(el).click();
    await settle();
    expect(el.querySelector<HTMLInputElement>('.name input')!.value).toBe('Master bedroom');
    expect(api.updateRoomAsync).toHaveBeenCalledTimes(1);
  });

  it('shows "unauthorized" as a toast and never retries (IR-14)', async () => {
    const { el, api, settle } = await setup({ roomId: 'r2', room: room() });
    api.updateRoomAsync.mockResolvedValueOnce(failure('unauthorized'));
    setName(el, 'Master bedroom');
    await settle();
    save(el).click();
    await settle();
    expect(lastToast()).toBe('You need to be a Home Assistant administrator to do this');
    expect(api.updateRoomAsync).toHaveBeenCalledTimes(1);
  });

  it('shows a missing room instead of an empty form (room_not_found)', async () => {
    const { el, api, settle, fixture } = await setup({ roomId: 'gone', room: room() });
    api.getRoomAsync.mockResolvedValueOnce(failure('room_not_found'));
    fixture.componentRef.setInput('roomId', 'gone2');
    await settle();
    expect(el.textContent).toContain('Room not found');
  });
});

describe('FR-110 / IR-11 S-06 room editor: delete', () => {
  const room = () => makeRoom('r2', 'Bedroom', { revision: 7 });

  it('asks for confirmation naming the room and the retention period before deleting', async () => {
    const { el, api, dialogs, settle, navigation } = await setup({ roomId: 'r2', room: room() });
    el.querySelector<HTMLButtonElement>('.delete button')!.click();
    await settle();
    const options = dialogs.confirmAsync.mock.calls[0] as unknown as [
      { title: string; message: string; destructive: boolean; confirmLabel: string },
    ];
    expect(options[0].title).toBe('Delete Bedroom?');
    expect(options[0].message).toContain('archived for 30 days');
    expect(options[0].message).toContain('You can restore it until');
    expect(options[0].destructive).toBe(true);
    expect(api.deleteRoomAsync).toHaveBeenCalledWith('r2');
    expect(navigation.goBackAsync).toHaveBeenCalledWith('/settings/rooms');
    expect(lastToast()).toBe('Bedroom deleted');
  });

  it('deletes nothing when the confirmation is cancelled', async () => {
    const { el, api, dialogs, settle } = await setup({ roomId: 'r2', room: room() });
    dialogs.confirmAsync.mockResolvedValueOnce(false);
    el.querySelector<HTMLButtonElement>('.delete button')!.click();
    await settle();
    expect(api.deleteRoomAsync).not.toHaveBeenCalled();
  });

  it('is disabled while the UI is not live (IR-08)', async () => {
    const { el, ui, settle } = await setup({ roomId: 'r2', room: room() });
    ui.socketDisconnected();
    await settle();
    expect(el.querySelector<HTMLButtonElement>('.delete button')!.disabled).toBe(true);
    expect(save(el).disabled).toBe(true);
  });

  it('opens Split room for a room with at least two thermostats (FR-125)', async () => {
    const two = makeRoom('r2', 'Bedroom', {
      zones: [
        { entity_id: 'climate.bed_a', profile: 'generic' },
        { entity_id: 'climate.bed_b', profile: 'generic' },
      ],
    });
    const { el, settle } = await setup({ roomId: 'r2', room: two });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    el.querySelector<HTMLButtonElement>('.split button')!.click();
    await settle();
    expect(navigate).toHaveBeenCalledWith('/settings/rooms/r2/split');
  });

  it('cannot split a room with one thermostat', async () => {
    const { el } = await setup({ roomId: 'r2', room: room() });
    expect(el.querySelector<HTMLButtonElement>('.split button')!.disabled).toBe(true);
  });
});

describe('FR-111 S-06 room editor: archived room (restore view)', () => {
  const archived = () => makeRoom('old', 'Attic', { deleted_at: '2026-11-10T08:00:00Z' });

  it('shows a read-only restore view without Save and restores with heatwise/rooms/restore', async () => {
    const { el, api, settle, navigation } = await setup({ roomId: 'old', room: archived() });
    expect(el.querySelector('.save')).toBeNull();
    expect(el.querySelector('form')).toBeNull();
    expect(el.textContent).toContain('This room was deleted on');
    el.querySelector<HTMLButtonElement>('.restore button')!.click();
    await settle();
    expect(api.restoreRoomAsync).toHaveBeenCalledWith('old');
    expect(navigation.goBackAsync).toHaveBeenCalledWith('/settings/rooms');
  });
});

describe('FR-106 / IR-25 S-06 room editor: write mode and enabled switch', () => {
  const twoZoneRoom = () =>
    makeRoom('r2', 'Bedroom', {
      zones: [
        { entity_id: 'climate.bed_a', profile: 'generic' },
        { entity_id: 'climate.bed_b', profile: 'tado_homekit' },
      ],
      revision: 3,
    });

  it('offers the write mode as a select (a segmented control breaks at 200 % text) and sends primary mode with its zone', async () => {
    const { fixture, el, api, settle } = await setup({ roomId: 'r2', room: twoZoneRoom() });
    expect(el.querySelector('hw-segmented-control')).toBeNull();
    expect(selectedText(el, 'Write to thermostats')).toBe('All');

    await pickOption(fixture, el, 'Write to thermostats', 'Primary only');
    await pickOption(fixture, el, 'Primary thermostat', 'Bedroom radiator right');
    save(el).click();
    await settle();

    expect(api.updateRoomAsync).toHaveBeenCalledWith('r2', { zone_write_mode: 'primary', primary_zone: 'climate.bed_b' }, 3);
  });

  it('hides the write mode for a one-zone room', async () => {
    const { el } = await setup({ roomId: 'r1', room: makeRoom('r1', 'Study', { zones: [
      { entity_id: 'climate.study', profile: 'generic' },
    ] }) });
    expect(el.querySelector('.write-mode')).toBeNull();
  });

  it('labels the enabled switch outside the kit toggle so the label wraps instead of collapsing', async () => {
    const { el } = await setup({ roomId: 'r2', room: twoZoneRoom() });
    const row = el.querySelector('.enabled .toggle-row');
    expect(row?.querySelector('.toggle-label')?.textContent).toContain('Room enabled');
    expect(row?.querySelector('hw-toggle button')?.getAttribute('aria-label')).toBe('Room enabled');
  });
});

describe('NAV-02 / FR-111 S-06 room editor: archived room that rooms/get does not return', () => {
  const archived = () => makeRoom('old', 'Attic', { deleted_at: '2026-11-10T08:00:00Z' });

  it('finds the archived room in the archive list and shows the restore view', async () => {
    const { el, api } = await setup({ roomId: 'old', getNotFound: true, archive: [
      archived(),
    ] });
    expect(api.listRoomsAsync).toHaveBeenCalledWith(true);
    expect(el.textContent).toContain('This room was deleted on');
    expect(el.querySelector('.restore button')).not.toBeNull();
  });

  it('says the room no longer exists when it is in neither list', async () => {
    const { el } = await setup({ roomId: 'gone', getNotFound: true, archive: [
      archived(),
    ] });
    expect(el.textContent).toContain('Room not found');
    expect(el.querySelector('.restore')).toBeNull();
  });

  it('never looks in the archive for a non-admin', async () => {
    const { el, api } = await setup({ roomId: 'old', getNotFound: true, archive: [
      archived(),
    ], admin: false });
    expect(api.listRoomsAsync).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Room not found');
  });

  it('does not treat an active room returned by the archive list as archived', async () => {
    const { el } = await setup({ roomId: 'live', getNotFound: true, archive: [
      makeRoom('live', 'Study'),
    ] });
    expect(el.textContent).toContain('Room not found');
  });
});

describe('IR-13 / DF-03 S-06 room editor: non-admin', () => {
  it('shows the editor read-only with no Save for a non-admin and sends nothing', async () => {
    const { el, api } = await setup({ admin: false });
    expect(el.querySelector('.save')).toBeNull();
    expect(zoneBox(el, 'Landing radiator').disabled).toBe(true);
    expect(api.createRoomAsync).not.toHaveBeenCalled();
  });
});
