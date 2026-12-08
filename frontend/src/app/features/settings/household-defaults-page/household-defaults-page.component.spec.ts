import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { SettingsResult } from '../../../core/api/models/commands';
import { Settings, SettingsPatch } from '../../../core/api/models/config';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { ToastService } from '../../../shared/ui';
import {
  buttonByText,
  fieldByLabel,
  fieldError,
  fieldValue,
  goLive,
  isDisabled,
  makeSettings,
  normalise,
  pickOption,
  setField,
  settle,
} from '../testing/spec-helpers';
import { HouseholdDefaultsPageComponent } from './household-defaults-page.component';

const FROST = 'Frost protection temperature';
const BOOST_TEMP = 'Boost temperature';
const BOOST_DURATION = 'Boost duration';
const POLICY = 'Default override policy';

function makeApi(settings: Settings = makeSettings()) {
  return {
    getSettingsAsync: vi.fn(() => Promise.resolve(success<SettingsResult>({ settings }))),
    setSettingsAsync: vi.fn((patch: SettingsPatch): Promise<ApiResult<SettingsResult>> =>
      Promise.resolve(success({ settings: { ...settings, general: { ...settings.general, ...patch.general } } })),
    ),
  };
}

describe('S-05c household defaults (FR-011, FR-012, FR-215, FR-218, FR-241)', () => {
  let fixture: ComponentFixture<HouseholdDefaultsPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;
  let toast: { show: ReturnType<typeof vi.fn> };

  async function create(options: { unit?: '°C' | '°F'; settings?: Settings; live?: boolean } = {}): Promise<void> {
    api = makeApi(options.settings);
    toast = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: toast },
      ],
    });
    goLive({ unit: options.unit ?? '°C' }, options.live ?? true);
    fixture = TestBed.createComponent(HouseholdDefaultsPageComponent);
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  const saveButton = (): HTMLButtonElement | null => buttonByText(root, 'Save');

  async function edit(label: string, value: string): Promise<void> {
    setField(root, label, value);
    await settle(fixture);
  }

  it('FR-241 / FR-215: loads frost protection, boost target and duration, and the default policy', async () => {
    await create();

    expect(fieldValue(root, FROST)).toBe('10');
    expect(fieldValue(root, BOOST_TEMP)).toBe('25');
    expect(fieldValue(root, BOOST_DURATION)).toBe('30');
    expect(normalise(fieldByLabel(root, POLICY) as Element)).toContain('Until next schedule change');
    expect(normalise(fieldByLabel(root, POLICY) as Element)).toContain(
      'Applies to every room set to "Use household default"',
    );
    expect(root.textContent).not.toContain('Used for new rooms');
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('design decision: the phone allow-list is absent', async () => {
    await create();

    const text = (root.textContent ?? '').toLowerCase();
    for (const hidden of [
      'phone',
      'allow-list',
      'allow list',
    ])
      expect(text).not.toContain(hidden);
  });

  it('FR-012: validates the frost protection range 5..12 °C in steps of 0.5', async () => {
    await create();

    await edit(FROST, '4');
    expect(fieldError(root, FROST)).toBe('Enter a value from 5 to 12 °C.');
    expect(isDisabled(saveButton())).toBe(true);

    await edit(FROST, '12.5');
    expect(fieldError(root, FROST)).toBe('Enter a value from 5 to 12 °C.');

    await edit(FROST, '10.25');
    expect(fieldError(root, FROST)).toBe('Use steps of 0.5.');

    await edit(FROST, '');
    expect(fieldError(root, FROST)).toBe('Enter a value from 5 to 12 °C.');

    await edit(FROST, '12');
    expect(fieldError(root, FROST)).toBeNull();
    expect(isDisabled(saveButton())).toBe(false);
  });

  it('FR-012: validates the boost target against temp_min..temp_max and the duration 5..180', async () => {
    await create({ settings: makeSettings({ general: { temp_min: 6, temp_max: 24 } }) });

    await edit(BOOST_TEMP, '25');
    expect(fieldError(root, BOOST_TEMP)).toBe('Enter a value from 6 to 24 °C.');
    await edit(BOOST_TEMP, '5.5');
    expect(fieldError(root, BOOST_TEMP)).toBe('Enter a value from 6 to 24 °C.');
    await edit(BOOST_TEMP, '23.5');
    expect(fieldError(root, BOOST_TEMP)).toBeNull();

    for (const bad of [
      '4',
      '181',
      '30.5',
    ]) {
      await edit(BOOST_DURATION, bad);
      expect(fieldError(root, BOOST_DURATION)).toBe('Enter a whole number of minutes from 5 to 180.');
    }

    await edit(BOOST_DURATION, '60');
    expect(fieldError(root, BOOST_DURATION)).toBeNull();
  });

  it("IR-15: shows the limits in HA's unit (°F) and checks against them", async () => {
    await create({
      unit: '°F',
      settings: makeSettings({ general: { frost_protection_temp: 50, temp_min: 41, temp_max: 77, boost_temp: 77 } }),
    });

    expect(normalise(fieldByLabel(root, FROST) as Element)).toContain('41 to 53.6 °F');
    await edit(FROST, '40');
    expect(fieldError(root, FROST)).toBe('Enter a value from 41 to 53.6 °F.');
    await edit(FROST, '53.6');
    expect(fieldError(root, FROST)).toBeNull();
  });

  it('FR-011: saves only the changed fields through settings/set', async () => {
    await create();

    await edit(FROST, '8');
    expect(isDisabled(saveButton())).toBe(false);
    saveButton()?.click();
    await settle(fixture);

    expect(api.setSettingsAsync).toHaveBeenCalledWith({ general: { frost_protection_temp: 8 } });
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Household defaults saved.' }));
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-303: loads the default away temperature, validates 5..21 °C in steps of 0.5 and saves it', async () => {
    await create();
    expect(fieldValue(root, 'Default away temperature')).toBe('16');

    for (const bad of [
      '4.5',
      '21.5',
      '16.3',
    ]) {
      await edit('Default away temperature', bad);
      expect(fieldError(root, 'Default away temperature')).not.toBeNull();
      expect(isDisabled(saveButton())).toBe(true);
    }

    await edit('Default away temperature', '17.5');
    expect(fieldError(root, 'Default away temperature')).toBeNull();
    saveButton()?.click();
    await settle(fixture);

    expect(api.setSettingsAsync).toHaveBeenCalledWith({ general: { away_temp_default: 17.5 } });
  });

  it('FR-218: saves the default override policy with its duration', async () => {
    await create();

    await pickOption(fixture, root, POLICY, 'For a set time');
    await edit('Duration', '45');
    saveButton()?.click();
    await settle(fixture);

    expect(api.setSettingsAsync).toHaveBeenCalledWith({
      general: { default_override_policy: { type: 'fixed_duration', duration_min: 45 } },
    });
  });

  it('FR-012: maps server `invalid_setting` violations to their fields and keeps the draft', async () => {
    await create();
    api.setSettingsAsync.mockResolvedValueOnce(
      failure('invalid_setting', 'invalid', {
        violations: [
          { key: 'general.frost_protection_temp', rule: 'frost_above_boost' },
          { key: 'general.boost_duration_min', rule: 'duration_range' },
          { rule: 'whole_request_rule' },
        ],
      }),
    );

    await edit(FROST, '11');
    await edit(BOOST_DURATION, '40');
    saveButton()?.click();
    await settle(fixture);

    expect(fieldError(root, FROST)).toBe('Not accepted: frost_above_boost');
    expect(fieldError(root, BOOST_DURATION)).toBe('Not accepted: duration_range');
    expect(fieldError(root, BOOST_TEMP)).toBeNull();
    expect(normalise(root.querySelector('hw-banner') as Element)).toContain('Rejected: whole_request_rule');
    expect(fieldValue(root, FROST)).toBe('11');

    await edit(FROST, '9');
    expect(fieldError(root, FROST)).toBeNull();
    expect(root.querySelector('hw-banner')).toBeNull();
  });

  it('IR-14: `unauthorized` is shown and never retried', async () => {
    await create();
    api.setSettingsAsync.mockResolvedValueOnce(failure('unauthorized'));

    await edit(FROST, '9');
    saveButton()?.click();
    await settle(fixture);

    expect(toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'You need to be a Home Assistant administrator to do this' }),
    );
    expect(api.setSettingsAsync).toHaveBeenCalledTimes(1);
  });

  it('NAV-09: reports unsaved edits to the guard registry', async () => {
    await create();
    const unsaved = TestBed.inject(UnsavedChangesService);
    expect(unsaved.isDirty('household-defaults')).toBe(false);

    await edit(FROST, '9');
    expect(unsaved.isDirty('household-defaults')).toBe(true);

    await edit(FROST, '10');
    expect(unsaved.isDirty('household-defaults')).toBe(false);
  });

  it('IR-08: does not load or allow saving while the connection is not live', async () => {
    await create({ live: false });

    expect(api.getSettingsAsync).not.toHaveBeenCalled();
    expect(saveButton()).toBeNull();
  });

  it('offers Retry when the settings cannot be loaded', async () => {
    await create();
    api.getSettingsAsync.mockResolvedValueOnce(failure('timeout'));
    (fixture.componentInstance as unknown as { retry(): void }).retry();
    await settle(fixture);

    expect(normalise(root)).toContain('Could not load the household defaults.');
    buttonByText(root, 'Retry')?.click();
    await settle(fixture);

    expect(fieldValue(root, FROST)).toBe('10');
  });
});
