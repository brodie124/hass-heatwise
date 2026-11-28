import { CdkDropList } from '@angular/cdk/drag-drop';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { Room, Suggestion } from '../../../core/api/models/config';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { BottomSheetService, ToastService } from '../../../shared/ui';
import { ImportAreasService } from '../import-areas/import-areas.service';
import { RoomEditorSeedService } from '../model/room-editor-seed.service';
import { makeRoom, makeSuggestion } from '../testing/room-fixtures';
import { RoomManagementPageComponent } from './room-management-page.component';

interface Options {
  rooms?: Room[];
  suggestions?: Suggestion[];
  admin?: boolean;
  live?: boolean;
  retention?: number;
}

function makeApi(options: Options) {
  return {
    listRoomsAsync: vi.fn(() => Promise.resolve(success({ rooms: options.rooms ?? [] }))),
    listSuggestionsAsync: vi.fn(() =>
      Promise.resolve(success({ pending: options.suggestions ?? [], ignored_count: 0 })),
    ),
    getSettingsAsync: vi.fn(() =>
      Promise.resolve(success({ settings: { general: { archive_retention_days: options.retention ?? 30 } } })),
    ),
    reorderRoomsAsync: vi.fn((ids: string[]) =>
      Promise.resolve(
        success({
          rooms: ids.map((id, index) => ({
            ...(options.rooms ?? []).find(room => room.id === id)!,
            sort_order: index,
          })),
        }),
      ),
    ),
    restoreRoomAsync: vi.fn(() =>
      Promise.resolve(success({ room: makeRoom('x', 'x'), dropped_zones: [] as string[] })),
    ),
    acceptSuggestionAsync: vi.fn(() => Promise.resolve(success({ room: makeRoom('r1', 'Bedroom') }))),
    dismissSuggestionAsync: vi.fn(() => Promise.resolve(success({}))),
  };
}

async function setup(options: Options = {}) {
  const api = makeApi(options);
  const sheets = { open: vi.fn(() => ({})), closedAsync: vi.fn(() => Promise.resolve<string | undefined>(undefined)) };
  const imports = { openAsync: vi.fn(() => Promise.resolve(0)) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HeatwiseApiService, useValue: api },
      { provide: BottomSheetService, useValue: sheets },
      { provide: ImportAreasService, useValue: imports },
    ],
  });
  const store = TestBed.inject(HeatwiseStore);
  const ui = TestBed.inject(UiStateService);
  const unavailable = makeRoomState('r1', 'Living room');
  unavailable.zones = [
    { ...unavailable.zones[0], available: false },
  ];
  store.applySnapshot(
    makeSnapshot({
      user: { id: 'u', is_admin: options.admin ?? true, can_control: true },
      rooms: [
        unavailable,
      ],
    }),
  );
  if (options.live !== false) {
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
  }
  const fixture = TestBed.createComponent(RoomManagementPageComponent);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  fixture.detectChanges();
  await settle();
  return { fixture, api, sheets, imports, store, ui, el: fixture.nativeElement as HTMLElement, settle };
}

const names = (el: HTMLElement) =>
  Array.from(el.querySelectorAll('.room:not(.archived) .text')).map(node => node.textContent);
const button = (el: HTMLElement, selector: string) => el.querySelector<HTMLButtonElement>(`${selector} button`)!;
const lastToast = () => TestBed.inject(ToastService).toasts().at(-1)?.message;

const threeRooms = () => [
  makeRoom('a', 'Bedroom', { sort_order: 0 }),
  makeRoom('b', 'Kitchen', { sort_order: 1 }),
  makeRoom('c', 'Study', { sort_order: 2 }),
];

describe('FR-522 S-06 room list', () => {
  it('lists active rooms in order with zone counts and a warning for an unavailable thermostat', async () => {
    const { el } = await setup({
      rooms: [
        makeRoom('b', 'Kitchen', { sort_order: 1 }),
        makeRoom('r1', 'Living room', {
          sort_order: 0,
          zones: [
            { entity_id: 'climate.a', profile: 'generic' },
            { entity_id: 'climate.b', profile: 'generic' },
          ],
        }),
      ],
    });
    expect(names(el)).toEqual([
      'Living room',
      'Kitchen',
    ]);
    expect(el.textContent).toContain('2 thermostats');
    expect(el.textContent).toContain('A thermostat is not responding');
  });

  it('binds room names as text only (TC-05)', async () => {
    const { el } = await setup({ rooms: [
      makeRoom('a', '<img src=x onerror=alert(1)>'),
    ] });
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('loads nothing and sends nothing while the UI is not live (IR-08)', async () => {
    const { el, api } = await setup({ rooms: threeRooms(), live: false });
    expect(api.listRoomsAsync).not.toHaveBeenCalled();
    expect(el.querySelector('hw-skeleton')).not.toBeNull();
  });

  it('links each room to its editor by UUID (NAV-06)', async () => {
    const { el } = await setup({ rooms: threeRooms() });
    const links = Array.from(el.querySelectorAll<HTMLAnchorElement>('.room-link a')).map(link =>
      link.getAttribute('href'),
    );
    expect(links).toEqual([
      '/settings/rooms/a',
      '/settings/rooms/b',
      '/settings/rooms/c',
    ]);
  });
});

describe('FR-522 / FR-103 S-06 reorder (drag and keyboard alternative, IR-22)', () => {
  it('sends the full new order to heatwise/rooms/reorder after a drag', async () => {
    const { fixture, api, settle, el } = await setup({ rooms: threeRooms() });
    fixture.debugElement
      .query(By.directive(CdkDropList))
      .triggerEventHandler('cdkDropListDropped', { previousIndex: 0, currentIndex: 2 });
    await settle();
    expect(api.reorderRoomsAsync).toHaveBeenCalledWith([
      'b',
      'c',
      'a',
    ]);
    expect(names(el)).toEqual([
      'Kitchen',
      'Study',
      'Bedroom',
    ]);
    expect(el.querySelector('[aria-live="polite"]')?.textContent).toContain('Bedroom moved to position 3 of 3');
  });

  it('moves a room with the Move down and Move up buttons', async () => {
    const { api, settle, el } = await setup({ rooms: threeRooms() });
    button(el, '.room:nth-child(1) .move-down').click();
    await settle();
    expect(api.reorderRoomsAsync).toHaveBeenLastCalledWith([
      'b',
      'a',
      'c',
    ]);
    button(el, '.room:nth-child(2) .move-up').click();
    await settle();
    expect(api.reorderRoomsAsync).toHaveBeenLastCalledWith([
      'a',
      'b',
      'c',
    ]);
  });

  it('disables Move up on the first row and Move down on the last', async () => {
    const { el } = await setup({ rooms: threeRooms() });
    expect(button(el, '.room:nth-child(1) .move-up').disabled).toBe(true);
    expect(button(el, '.room:nth-child(3) .move-down').disabled).toBe(true);
  });

  it('rolls back and shows a toast when the order cannot be saved', async () => {
    const { api, settle, el } = await setup({ rooms: threeRooms() });
    api.reorderRoomsAsync.mockResolvedValueOnce(failure('home_assistant_error'));
    button(el, '.room:nth-child(1) .move-down').click();
    await settle();
    expect(names(el)).toEqual([
      'Bedroom',
      'Kitchen',
      'Study',
    ]);
    expect(lastToast()).toBe('The order could not be saved.');
  });

  it('sends nothing when a row is dropped where it was', async () => {
    const { fixture, api, settle } = await setup({ rooms: threeRooms() });
    fixture.debugElement
      .query(By.directive(CdkDropList))
      .triggerEventHandler('cdkDropListDropped', { previousIndex: 1, currentIndex: 1 });
    await settle();
    expect(api.reorderRoomsAsync).not.toHaveBeenCalled();
  });
});

describe('FR-111 / FR-522 S-06 archived rooms and restore', () => {
  const archived = () => makeRoom('old', 'Attic', { deleted_at: '2026-11-10T08:00:00Z', zones: [] });

  it('shows the deletion and expiry dates and restores with heatwise/rooms/restore', async () => {
    const { api, settle, el } = await setup({ rooms: [
      ...threeRooms(),
      archived(),
    ], retention: 30 });
    const row = el.querySelector('.archived')!;
    expect(row.textContent).toContain('Attic');
    expect(row.textContent).toMatch(/Deleted .* · expires /);

    button(el, '.archived .restore').click();
    await settle();
    expect(api.restoreRoomAsync).toHaveBeenCalledWith('old');
    expect(lastToast()).toBe('Attic restored');
  });

  it('reports zones that were dropped because another room now uses them', async () => {
    const { api, settle, el } = await setup({ rooms: [
      archived(),
    ] });
    api.restoreRoomAsync.mockResolvedValueOnce(success({ room: archived(), dropped_zones: [
      'climate.taken',
    ] }));
    button(el, '.archived .restore').click();
    await settle();
    expect(lastToast()).toContain('climate.taken');
  });

  it('explains a name_conflict on restore', async () => {
    const { api, settle, el } = await setup({ rooms: [
      archived(),
    ] });
    api.restoreRoomAsync.mockResolvedValueOnce(failure('name_conflict'));
    button(el, '.archived .restore').click();
    await settle();
    expect(lastToast()).toContain('another room already uses this name');
  });
});

describe('FR-114 / FR-115 / FR-124 / FR-542 S-06 new-thermostat prompts', () => {
  const inArea = () =>
    makeSuggestion('s1', {
      kind: 'add_to_room',
      area_id: 'bedroom',
      area_name: 'Bedroom',
      target_room_id: 'a',
      entity_id: 'climate.bed_2',
      device_name: 'Bed TRV 2',
    });
  const noArea = () => makeSuggestion('s2');

  it('shows "New thermostat in Bedroom" with Add to "Bedroom" and accepts into the target room', async () => {
    const { api, settle, el } = await setup({ rooms: threeRooms(), suggestions: [
      inArea(),
    ] });
    const card = el.querySelector('hw-suggestion-card')!;
    expect(card.textContent).toContain('New thermostat in Bedroom: add to a room?');
    expect(card.querySelector('.add-to-room')?.textContent).toContain('Add to "Bedroom"');
    button(el, '.add-to-room').click();
    await settle();
    expect(api.acceptSuggestionAsync).toHaveBeenCalledWith({ suggestion_id: 's1', room_id: 'a' });
  });

  it('STATE-BUG-1: a suggestions event with an unchanged pending_count reloads the open prompts', async () => {
    const { api, store, settle } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    const before = api.listSuggestionsAsync.mock.calls.length;

    store.applyEvent({ type: 'suggestions', data: { pending_count: store.pendingSuggestions() } });
    await settle();

    expect(api.listSuggestionsAsync.mock.calls.length).toBe(before + 1);
  });

  it('shows "New thermostat: Study TRV" with Create room "Study TRV" for a thermostat with no area', async () => {
    const { el } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    const card = el.querySelector('hw-suggestion-card')!;
    expect(card.textContent).toContain('New thermostat: Study TRV');
    expect(card.querySelector('.create-room')?.textContent).toContain('Create room "Study TRV"');
    expect(card.querySelector('.add-to-room')).toBeNull();
    expect(card.querySelector('.choose-room')).not.toBeNull();
    expect(card.querySelector('.ignore')).not.toBeNull();
  });

  it('opens the editor pre-filled with the device name and the thermostat when Create room is chosen', async () => {
    const { el, settle } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    button(el, '.create-room').click();
    await settle();
    expect(navigate).toHaveBeenCalledWith('/settings/rooms/new');
    expect(TestBed.inject(RoomEditorSeedService).take()).toEqual({
      suggestionId: 's2',
      name: 'Study TRV',
      areaId: null,
      entityId: 'climate.study_trv',
    });
  });

  it('accepts into the room picked with Choose room…', async () => {
    const { api, sheets, el, settle } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    sheets.closedAsync.mockResolvedValueOnce('c');
    button(el, '.choose-room').click();
    await settle();
    expect(api.acceptSuggestionAsync).toHaveBeenCalledWith({ suggestion_id: 's2', room_id: 'c' });
  });

  it('ignores a prompt with heatwise/suggestions/dismiss and removes the card', async () => {
    const { api, el, settle } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    button(el, '.ignore').click();
    await settle();
    expect(api.dismissSuggestionAsync).toHaveBeenCalledWith('s2');
    expect(el.querySelector('hw-suggestion-card')).toBeNull();
  });

  it('refreshes the prompts when one is no longer current (suggestion_not_found)', async () => {
    const { api, el, settle } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    api.dismissSuggestionAsync.mockResolvedValueOnce(failure('suggestion_not_found'));
    button(el, '.ignore').click();
    await settle();
    expect(api.listSuggestionsAsync).toHaveBeenCalledTimes(2);
    expect(lastToast()).toBe('This prompt is no longer current.');
  });

  it('disables the prompt actions while the UI is not live (IR-08)', async () => {
    const { el, ui, settle } = await setup({ rooms: threeRooms(), suggestions: [
      noArea(),
    ] });
    ui.socketDisconnected();
    await settle();
    expect(button(el, '.create-room').disabled).toBe(true);
    expect(button(el, '.ignore').disabled).toBe(true);
  });
});

describe('FR-522 S-06 entry points', () => {
  it('opens Import from areas and reloads when rooms were created', async () => {
    const { imports, api, el, settle } = await setup({ rooms: threeRooms() });
    imports.openAsync.mockResolvedValueOnce(2);
    button(el, '.import-areas').click();
    await settle();
    expect(imports.openAsync).toHaveBeenCalled();
    expect(api.listRoomsAsync).toHaveBeenCalledTimes(2);
  });

  it('navigates to the new-room editor with Add room', async () => {
    const { el } = await setup({ rooms: threeRooms() });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    button(el, '.add-room').click();
    expect(navigate).toHaveBeenCalledWith('/settings/rooms/new');
  });
});
