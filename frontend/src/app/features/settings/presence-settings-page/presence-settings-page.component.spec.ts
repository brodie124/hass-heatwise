import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { SettingsResult } from '../../../core/api/models/commands';
import { PresenceCandidates, Settings, SettingsPatch } from '../../../core/api/models/config';
import { makeGlobalState, makePresenceCandidates } from '../../../core/testing/fixtures';
import { ToastService } from '../../../shared/ui';
import {
  buttonByText,
  fieldError,
  fieldValue,
  goLive,
  isDisabled,
  makeSettings,
  normalise,
  pickOption,
  selectedText,
  setField,
  settle,
} from '../testing/spec-helpers';
import { PresenceSettingsPageComponent } from './presence-settings-page.component';

function makeApi(settings: Settings = makeSettings(), candidates: PresenceCandidates = makePresenceCandidates()) {
  return {
    getSettingsAsync: vi.fn(() => Promise.resolve(success<SettingsResult>({ settings }))),
    getPresenceCandidatesAsync: vi.fn(() => Promise.resolve(success(candidates))),
    setSettingsAsync: vi.fn((patch: SettingsPatch): Promise<ApiResult<SettingsResult>> =>
      Promise.resolve(success({ settings: { ...settings, presence: { ...settings.presence, ...patch.presence } } })),
    ),
  };
}

describe('S-05d Presence settings (FR-330 to FR-333, IR-01, IR-08)', () => {
  let fixture: ComponentFixture<PresenceSettingsPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;
  let toast: { show: ReturnType<typeof vi.fn> };

  async function create(options: { api?: ReturnType<typeof makeApi>; live?: boolean; admin?: boolean } = {}) {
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
        global: makeGlobalState({
          house_presence: 'arriving',
          phones: [
            {
              device_id: 'person.anna',
              name: 'Anna',
              state: 'home',
              state_since: '2026-11-22T09:00:00Z',
              stale: false,
            },
            {
              device_id: 'person.ben',
              name: 'Ben',
              state: 'approaching',
              state_since: '2026-11-22T09:30:00Z',
              stale: true,
            },
          ],
        }),
      },
      options.live ?? true,
    );
    fixture = TestBed.createComponent(PresenceSettingsPageComponent);
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  const saveButton = (): HTMLButtonElement | null => buttonByText(root, 'Save');
  const checkboxes = (): HTMLInputElement[] =>
    Array.from(root.querySelectorAll<HTMLInputElement>('hw-checkbox input[type="checkbox"]'));
  const autoSwitch = (): HTMLButtonElement =>
    root.querySelector<HTMLButtonElement>('[role="switch"]') as HTMLButtonElement;

  it('FR-331: lists the HA persons with their current state and ticks the saved participants', async () => {
    await create({ api: makeApi(makeSettings({ presence: { participants: [
      'person.anna',
    ] } })) });

    expect(api.getPresenceCandidatesAsync).toHaveBeenCalled();
    const rows = Array.from(root.querySelectorAll('.people li')).map(row => normalise(row));
    expect(rows).toEqual([
      'Anna Home',
      'Ben Away',
    ]);
    expect(checkboxes().map(box => box.checked)).toEqual([
      true,
      false,
    ]);
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('IR-01: shows the house presence and each participant status as the server reports it', async () => {
    await create();

    const text = normalise(root);
    expect(text).toContain('House: Someone is on the way home');
    const status = Array.from(root.querySelectorAll('.status li')).map(row => normalise(row));
    expect(status).toEqual([
      'Anna Home',
      'Ben On the way home · not heard from recently',
    ]);
  });

  it('FR-333: the automatic Home/Away switch is the first option, above the status and participants', async () => {
    await create();

    const toggle = root.querySelector('hw-toggle') as Element;
    const status = root.querySelector('#presence-status') as Element;
    const participants = root.querySelector('#presence-participants') as Element;
    expect(toggle.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle.compareDocumentPosition(participants) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const firstField = root.querySelector('hw-checkbox, hw-select, hw-text-field') as Element;
    expect(toggle.compareDocumentPosition(firstField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('FR-332: offers None plus the zones with their radius, and never zone.home even if the server returns it', async () => {
    await create({
      api: makeApi(
        makeSettings(),
        makePresenceCandidates({
          zones: [
            { entity_id: 'zone.home', name: 'Home', radius_m: 100 },
            { entity_id: 'zone.school', name: 'School', radius_m: 250 },
          ],
        }),
      ),
    });

    expect(selectedText(root, 'Approach zone')).toBe('None');
    const trigger = root.querySelector<HTMLButtonElement>('button[role="combobox"]');
    trigger?.click();
    await settle(fixture);
    const options = Array.from(document.querySelectorAll('[role="option"]')).map(option => normalise(option));
    expect(options).toEqual([
      expect.stringContaining('None'),
      expect.stringContaining('School'),
    ]);
    expect(options[1]).toContain('250 m');
    trigger?.click();
  });

  it('FR-331 / FR-332 / FR-333: saves only the changed presence keys', async () => {
    await create();

    checkboxes()[1].click();
    await settle(fixture);
    await pickOption(fixture, root, 'Approach zone', 'School');
    setField(root, 'Approach timeout', '90');
    autoSwitch().click();
    await settle(fixture);
    expect(isDisabled(saveButton())).toBe(false);

    saveButton()?.click();
    await settle(fixture);

    expect(api.setSettingsAsync).toHaveBeenCalledWith({
      presence: {
        auto_mode: true,
        approach_zone: 'zone.school',
        approach_timeout_min: 90,
        participants: [
          'person.ben',
        ],
      },
    });
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Presence settings saved.' }));
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-333: the approach timeout is a whole number of minutes from 10 to 240', async () => {
    await create();
    expect(fieldValue(root, 'Approach timeout')).toBe('60');

    for (const bad of [
      '9',
      '241',
      '60.5',
    ]) {
      setField(root, 'Approach timeout', bad);
      await settle(fixture);
      expect(fieldError(root, 'Approach timeout')).toBe('Enter a whole number of minutes from 10 to 240.');
      expect(isDisabled(saveButton())).toBe(true);
    }

    setField(root, 'Approach timeout', '10');
    await settle(fixture);
    expect(fieldError(root, 'Approach timeout')).toBeNull();
    expect(isDisabled(saveButton())).toBe(false);
  });

  it('shows an empty state when Home Assistant has no persons', async () => {
    await create({ api: makeApi(makeSettings(), makePresenceCandidates({ persons: [] })) });

    expect(normalise(root)).toContain('No people found in Home Assistant');
    expect(checkboxes()).toHaveLength(0);
  });

  it('keeps a saved participant that Home Assistant no longer lists so it can be removed', async () => {
    await create({ api: makeApi(makeSettings({ presence: { participants: [
      'person.gone',
    ] } })) });

    expect(normalise(root)).toContain('person.gone');
    expect(checkboxes()).toHaveLength(3);
  });

  it("FR-012: shows the server's violation next to the field and keeps the draft", async () => {
    const own = makeApi();
    own.setSettingsAsync.mockResolvedValueOnce(
      failure('invalid_setting', 'invalid', {
        violations: [
          { key: 'presence.approach_timeout_min', rule: 'range 10..240' },
        ],
      }),
    );
    await create({ api: own });

    setField(root, 'Approach timeout', '100');
    await settle(fixture);
    saveButton()?.click();
    await settle(fixture);

    expect(fieldError(root, 'Approach timeout')).toBe('Not accepted: range 10..240');
    expect(fieldValue(root, 'Approach timeout')).toBe('100');
  });

  it('IR-14: a rejected save shows the error toast', async () => {
    const own = makeApi();
    own.setSettingsAsync.mockResolvedValueOnce(failure('unauthorized', 'no'));
    await create({ api: own });

    setField(root, 'Approach timeout', '100');
    await settle(fixture);
    saveButton()?.click();
    await settle(fixture);

    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ tone: 'alert' }));
  });

  it('IR-08: does not load or offer Save while the connection is not live', async () => {
    await create({ live: false });

    expect(api.getSettingsAsync).not.toHaveBeenCalled();
    expect(api.getPresenceCandidatesAsync).not.toHaveBeenCalled();
    expect(buttonByText(root, 'Save')).toBeNull();
  });

  it('FR-529: a non-admin sees no Save button', async () => {
    await create({ admin: false });

    expect(buttonByText(root, 'Save')).toBeNull();
    expect(checkboxes().every(box => box.disabled)).toBe(true);
  });

  it('a candidates failure does not block the page: saved choices show with a notice and Retry', async () => {
    const own = makeApi(makeSettings({ presence: { participants: [
      'person.anna',
    ], approach_zone: 'zone.school' } }));
    own.getPresenceCandidatesAsync.mockResolvedValueOnce(failure('home_assistant_error'));
    await create({ api: own });

    const text = normalise(root);
    expect(text).toContain("Couldn't load the list of people and zones from Home Assistant.");
    expect(text).not.toContain('Could not load the presence settings.');
    expect(Array.from(root.querySelectorAll('.people li')).map(row => normalise(row))).toEqual([
      'person.anna Unknown',
    ]);
    expect(checkboxes().map(box => box.checked)).toEqual([
      true,
    ]);
    expect(selectedText(root, 'Approach zone')).toBe('zone.school');

    buttonByText(root, 'Retry')?.click();
    await settle(fixture);
    expect(normalise(root)).not.toContain("Couldn't load the list");
    expect(checkboxes()).toHaveLength(2);
  });

  it('shows the failed state only when the settings themselves cannot be loaded', async () => {
    const own = makeApi();
    own.getSettingsAsync.mockResolvedValueOnce(failure('home_assistant_error'));
    await create({ api: own });

    expect(normalise(root)).toContain('Could not load the presence settings.');
    buttonByText(root, 'Retry')?.click();
    await settle(fixture);
    expect(normalise(root)).toContain('Who counts');
  });
});
