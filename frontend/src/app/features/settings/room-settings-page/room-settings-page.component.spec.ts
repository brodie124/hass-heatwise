import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { RoomGetResult, RoomResult } from '../../../core/api/models/commands';
import { Room } from '../../../core/api/models/config';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { makeRoomState } from '../../../core/testing/fixtures';
import { ToastService } from '../../../shared/ui';
import {
  buttonByText,
  fieldByLabel,
  fieldError,
  fieldValue,
  goLive,
  isDisabled,
  makeRoom,
  makeSettings,
  normalise,
  pickOption,
  selectedText,
  setField,
  settle,
} from '../testing/spec-helpers';
import { RoomSettingsPageComponent } from './room-settings-page.component';

function makeApi(room: Room = makeRoom()) {
  return {
    getSettingsAsync: vi.fn(() =>
      Promise.resolve(
        success({
          settings: makeSettings({ general: { default_override_policy: { type: 'fixed_duration', duration_min: 45 } } }),
        }),
      ),
    ),
    getRoomAsync: vi.fn(() =>
      Promise.resolve(success<RoomGetResult>({ room, schedule: {} as never, entities: {} as never })),
    ),
    updateRoomAsync: vi.fn((_id: string, fields: Partial<Room>, _revision?: number): Promise<ApiResult<RoomResult>> =>
      Promise.resolve(success({ room: { ...room, ...fields, revision: room.revision + 1 } })),
    ),
  };
}

describe('S-05b room settings (FR-218, IR-13, NAV-09)', () => {
  let fixture: ComponentFixture<RoomSettingsPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;
  let toast: { show: ReturnType<typeof vi.fn> };

  async function create(options: { admin?: boolean; live?: boolean; api?: ReturnType<typeof makeApi> } = {}) {
    api = options.api ?? makeApi();
    toast = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: toast },
      ],
    });
    goLive(
      {
        user: { id: 'u1', is_admin: options.admin ?? true, can_control: true },
        rooms: [
          makeRoomState('r1', 'Living room'),
        ],
      },
      options.live ?? true,
    );
    fixture = TestBed.createComponent(RoomSettingsPageComponent);
    fixture.componentRef.setInput('id', 'r1');
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  const saveButton = (): HTMLButtonElement | null => buttonByText(root, 'Save');

  it('FR-218: loads the room and shows its current override policy under the room name', async () => {
    await create();

    expect(api.getRoomAsync).toHaveBeenCalledWith('r1');
    expect(normalise(root.querySelector('h1') as Element)).toContain('Living room settings');
    expect(selectedText(root, 'When a room is changed by hand')).toBe('Until next schedule change');
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('design decision: the P3 fields and the Tado fallback schedule editor are absent', async () => {
    await create();

    const text = (root.textContent ?? '').toLowerCase();
    for (const hidden of [
      'window',
      'preheat',
      'fallback',
      'always revert',
    ])
      expect(text).not.toContain(hidden);

    expect(root.querySelectorAll('hw-form-field')).toHaveLength(2);
  });

  it('FR-303: shows the away temperature empty with the household default, and the presence toggle on', async () => {
    await create({ api: makeApi(makeRoom({ presence_enabled: true })) });

    expect(fieldValue(root, 'Away temperature')).toBe('');
    expect(normalise(root)).toContain('Leave empty to use the household default (16°C).');
    expect(root.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-303: saves the away temperature and the presence flag with the room revision', async () => {
    await create({ api: makeApi(makeRoom({ presence_enabled: true })) });

    setField(root, 'Away temperature', '15.5');
    (root.querySelector('[role="switch"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(isDisabled(saveButton())).toBe(false);
    saveButton()?.click();
    await settle(fixture);

    expect(api.updateRoomAsync).toHaveBeenCalledWith(
      'r1',
      { override_policy: { type: 'until_next_block' }, away_temp: 15.5, presence_enabled: false },
      3,
    );
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-303: emptying the away temperature saves null (back to the household default)', async () => {
    await create({ api: makeApi(makeRoom({ away_temp: 14 })) });
    expect(fieldValue(root, 'Away temperature')).toBe('14');

    setField(root, 'Away temperature', '');
    await settle(fixture);
    saveButton()?.click();
    await settle(fixture);

    expect(api.updateRoomAsync).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ away_temp: null }),
      3,
    );
  });

  it('FR-303: rejects an away temperature outside 5..21 °C', async () => {
    await create();

    setField(root, 'Away temperature', '22');
    await settle(fixture);
    expect(fieldError(root, 'Away temperature')).toContain('Enter a value from 5 to 21 °C');
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-218: offers "Use household default" first, then the three MVP policies and no always-revert', async () => {
    await create();

    selectedText(root, 'When a room is changed by hand');
    const trigger = root.querySelector<HTMLButtonElement>('button[role="combobox"]');
    trigger?.click();
    await settle(fixture);

    const options = Array.from(document.querySelectorAll('[role="option"]')).map(option => normalise(option));
    expect(options).toHaveLength(4);
    expect(options[0]).toBe('Use household default');
    expect(options[1]).toContain('Until next schedule change');
    expect(options[2]).toContain('For a set time');
    expect(options[3]).toContain('Until I resume');
    trigger?.click();
  });

  it('FR-218: saves a fixed duration with the room revision (expected_revision)', async () => {
    await create();

    await pickOption(fixture, root, 'When a room is changed by hand', 'For a set time');
    expect(fieldValue(root, 'Duration')).toBe('120');
    expect(isDisabled(saveButton())).toBe(false);

    setField(root, 'Duration', '90');
    await settle(fixture);
    saveButton()?.click();
    await settle(fixture);

    expect(api.updateRoomAsync).toHaveBeenCalledWith(
      'r1',
      { override_policy: { type: 'fixed_duration', duration_min: 90 } },
      3,
    );
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Room settings saved.' }));
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-218: until-resumed is sent without a duration', async () => {
    await create();

    await pickOption(fixture, root, 'When a room is changed by hand', 'Until I resume');
    saveButton()?.click();
    await settle(fixture);

    expect(api.updateRoomAsync).toHaveBeenCalledWith('r1', { override_policy: { type: 'until_resumed' } }, 3);
    expect(fieldByLabel(root, 'Duration')).toBeNull();
  });

  it('FR-012: rejects a duration outside 5..720 on the client and keeps Save disabled', async () => {
    await create();

    await pickOption(fixture, root, 'When a room is changed by hand', 'For a set time');
    setField(root, 'Duration', '4');
    await settle(fixture);

    expect(fieldError(root, 'Duration')).toBe('Enter a whole number of minutes from 5 to 720.');
    expect(isDisabled(saveButton())).toBe(true);

    setField(root, 'Duration', '721');
    await settle(fixture);
    expect(isDisabled(saveButton())).toBe(true);

    setField(root, 'Duration', '5');
    await settle(fixture);
    expect(fieldError(root, 'Duration')).toBeNull();
    expect(isDisabled(saveButton())).toBe(false);
  });

  it('FR-012: maps `invalid_setting` violations to the duration field and keeps the draft', async () => {
    await create();
    api.updateRoomAsync.mockResolvedValueOnce(
      failure('invalid_setting', 'invalid', {
        violations: [
          { key: 'override_policy.duration_min', rule: 'duration_min_out_of_range' },
          { key: 'something.else', rule: 'unexpected_rule' },
        ],
      }),
    );

    await pickOption(fixture, root, 'When a room is changed by hand', 'For a set time');
    saveButton()?.click();
    await settle(fixture);

    expect(fieldError(root, 'Duration')).toBe('Not accepted: duration_min_out_of_range');
    expect(normalise(root.querySelector('hw-banner') as Element)).toContain('Rejected: unexpected_rule');
    expect(fieldValue(root, 'Duration')).toBe('120');

    // Editing again clears the stale server message.
    setField(root, 'Duration', '60');
    await settle(fixture);
    expect(fieldError(root, 'Duration')).toBeNull();
    expect(root.querySelector('hw-banner')).toBeNull();
  });

  it('FR-218: a `revision_conflict` is shown and "Show latest" loads the current policy', async () => {
    await create();
    const current = makeRoom({ revision: 5, override_policy: { type: 'until_resumed' } });
    api.updateRoomAsync.mockResolvedValueOnce(failure('revision_conflict', 'conflict', { current }));

    await pickOption(fixture, root, 'When a room is changed by hand', 'For a set time');
    saveButton()?.click();
    await settle(fixture);

    const banner = normalise(root.querySelector('hw-banner') as Element);
    expect(banner).toContain('This room was changed elsewhere.');
    expect(toast.show).not.toHaveBeenCalled();

    buttonByText(root, 'Show latest')?.click();
    await settle(fixture);

    expect(selectedText(root, 'When a room is changed by hand')).toBe('Until I resume');
    expect(root.querySelector('hw-banner')).toBeNull();
    expect(isDisabled(saveButton())).toBe(true);

    // The next save uses the new revision.
    await pickOption(fixture, root, 'When a room is changed by hand', 'Until next schedule change');
    saveButton()?.click();
    await settle(fixture);
    expect(api.updateRoomAsync).toHaveBeenLastCalledWith('r1', { override_policy: { type: 'until_next_block' } }, 5);
  });

  it('IR-14: `unauthorized` is shown as a message and never retried', async () => {
    await create();
    api.updateRoomAsync.mockResolvedValueOnce(failure('unauthorized'));

    await pickOption(fixture, root, 'When a room is changed by hand', 'Until I resume');
    saveButton()?.click();
    await settle(fixture);

    expect(toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'You need to be a Home Assistant administrator to do this' }),
    );
    expect(api.updateRoomAsync).toHaveBeenCalledTimes(1);
  });

  it('NAV-09: reports unsaved edits to the guard registry and clears them after saving', async () => {
    await create();
    const unsaved = TestBed.inject(UnsavedChangesService);
    expect(unsaved.isDirty('room-settings:r1')).toBe(false);

    await pickOption(fixture, root, 'When a room is changed by hand', 'Until I resume');
    expect(unsaved.isDirty('room-settings:r1')).toBe(true);

    saveButton()?.click();
    await settle(fixture);
    expect(unsaved.isDirty('room-settings:r1')).toBe(false);
  });

  it('IR-08: disables Save and does not load while the connection is not live', async () => {
    await create({ live: false });

    expect(api.getRoomAsync).not.toHaveBeenCalled();
    expect(root.querySelector('[role="status"]')).not.toBeNull();
  });

  it('shows "no longer exists" for an unknown room', async () => {
    const missing = makeApi();
    missing.getRoomAsync.mockResolvedValueOnce(failure('room_not_found'));
    await create({ api: missing });

    expect(normalise(root)).toContain('This room no longer exists.');
  });

  it('IR-13: a non-admin who reaches the route sees no Save and a read-only note', async () => {
    await create({ admin: false });

    expect(saveButton()).toBeNull();
    expect(normalise(root)).toContain('Only Home Assistant administrators can change room settings.');
  });
});

describe('S-05b room settings: use household default (FR-218)', () => {
  let fixture: ComponentFixture<RoomSettingsPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;

  async function create(room: Room): Promise<void> {
    api = makeApi(room);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: { show: vi.fn() } },
      ],
    });
    goLive({
      user: { id: 'u1', is_admin: true, can_control: true },
      rooms: [
        makeRoomState('r1', 'Living room'),
      ],
    });
    fixture = TestBed.createComponent(RoomSettingsPageComponent);
    fixture.componentRef.setInput('id', 'r1');
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  it('FR-218: a room without a policy shows the inherited choice, with no phantom unsaved change', async () => {
    await create(makeRoom({ override_policy: null }));

    expect(selectedText(root, 'When a room is changed by hand')).toBe('Use household default');
    expect(root.querySelector('hw-text-field')).toBeNull();
    expect(isDisabled(buttonByText(root, 'Save'))).toBe(true);
    expect(TestBed.inject(UnsavedChangesService).isDirty('room-settings:r1')).toBe(false);
  });

  it('FR-218: choosing the household default saves a null policy', async () => {
    await create(makeRoom());

    await pickOption(fixture, root, 'When a room is changed by hand', 'Use household default');
    expect(fieldByLabel(root, 'Duration')).toBeNull();
    buttonByText(root, 'Save')?.click();
    await settle(fixture);

    expect(api.updateRoomAsync).toHaveBeenCalledWith('r1', { override_policy: null }, 3);
  });

  it('FR-218: moving from the inherited choice to a concrete policy saves that policy', async () => {
    await create(makeRoom({ override_policy: null }));

    await pickOption(fixture, root, 'When a room is changed by hand', 'Until I resume');
    buttonByText(root, 'Save')?.click();
    await settle(fixture);

    expect(api.updateRoomAsync).toHaveBeenCalledWith('r1', { override_policy: { type: 'until_resumed' } }, 3);
  });
});
