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
  selectedText,
  setField,
  settle,
} from '../testing/spec-helpers';
import { LeaseSettingsPageComponent } from './lease-settings-page.component';

const MODE = 'How Heatwise keeps control';
const TIMER = 'Timer set in the Tado app';
const INTERVAL = 'Re-send every';
const JITTER = 'Random spread between thermostats';
const NUDGE = 'Nudge size';
const HOLD = 'Nudge hold time';
const ALIGNED = 'Delay after a schedule change';
const FAILURES = 'Warn after this many failed re-sends';
const MODE_SAME = 'Re-send the same temperature (recommended)';
const MODE_NUDGE = 'Briefly nudge, then restore';
const MODE_ALIGNED = 'Match the Tado schedule (no re-sends)';
const MODE_OFF = 'Off (not using Tado)';

function makeApi(settings: Settings = makeSettings()) {
  return {
    getSettingsAsync: vi.fn(() => Promise.resolve(success<SettingsResult>({ settings }))),
    setSettingsAsync: vi.fn((patch: SettingsPatch): Promise<ApiResult<SettingsResult>> =>
      Promise.resolve(success({ settings: { ...settings, lease: { ...settings.lease, ...patch.lease } } })),
    ),
  };
}

describe('S-05e Tado manual-control timer (FR-228, FR-229, FR-012)', () => {
  let fixture: ComponentFixture<LeaseSettingsPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;
  let toast: { show: ReturnType<typeof vi.fn> };

  async function create(options: { settings?: Settings; live?: boolean } = {}): Promise<void> {
    api = makeApi(options.settings);
    toast = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: toast },
      ],
    });
    goLive({}, options.live ?? true);
    fixture = TestBed.createComponent(LeaseSettingsPageComponent);
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  const saveButton = (): HTMLButtonElement | null => buttonByText(root, 'Save');
  const hasField = (label: string): boolean => fieldByLabel(root, label) !== null;

  async function edit(label: string, value: string): Promise<void> {
    setField(root, label, value);
    await settle(fixture);
  }

  it('FR-228: loads the lease mode and timing and shows the intro and the timer warning (05 S-05e)', async () => {
    await create();

    expect(selectedText(root, MODE)).toBe(MODE_SAME);
    expect(normalise(root)).toContain('Tado treats every temperature Heatwise sends as a manual change');
    expect(fieldValue(root, TIMER)).toBe('120');
    expect(fieldValue(root, INTERVAL)).toBe('90');
    expect(fieldValue(root, JITTER)).toBe('5');
    expect(fieldValue(root, FAILURES)).toBe('3');
    expect(normalise(root)).toContain('timer length below must match "Manual Control on the tado° device"');
    expect(normalise(root)).not.toContain('block boundaries');
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-228: shows only the timing fields that the chosen mode uses', async () => {
    await create();
    expect(hasField(NUDGE)).toBe(false);
    expect(hasField(HOLD)).toBe(false);
    expect(hasField(ALIGNED)).toBe(false);

    await pickOption(fixture, root, MODE, MODE_NUDGE);
    expect(hasField(NUDGE)).toBe(true);
    expect(hasField(HOLD)).toBe(true);
    expect(hasField(ALIGNED)).toBe(false);
    expect(hasField(INTERVAL)).toBe(true);

    await pickOption(fixture, root, MODE, MODE_ALIGNED);
    expect(hasField(NUDGE)).toBe(false);
    expect(hasField(ALIGNED)).toBe(true);
    // 05 S-05e: in aligned mode the fallback-schedule boundaries warning appears as well.
    expect(normalise(root)).toContain('exactly the same block boundaries');

    await pickOption(fixture, root, MODE, MODE_OFF);
    expect(hasField(TIMER)).toBe(false);
    expect(hasField(ALIGNED)).toBe(false);
    expect(normalise(root)).toContain('Choose Off only for thermostats that are not Tado.');
  });

  it('FR-229: interval must be 30..(timer - 20) and is re-checked when the timer changes', async () => {
    await create();

    await edit(INTERVAL, '101');
    expect(fieldError(root, INTERVAL)).toBe(
      'Enter a whole number of minutes from 30 to 20 less than the timer set in the Tado app.',
    );
    expect(isDisabled(saveButton())).toBe(true);

    await edit(INTERVAL, '29');
    expect(fieldError(root, INTERVAL)).not.toBeNull();

    await edit(INTERVAL, '100');
    await edit(TIMER, '130');
    expect(fieldError(root, INTERVAL)).toBeNull();

    await edit(TIMER, '110');
    expect(fieldError(root, INTERVAL)).not.toBeNull();
  });

  it('FR-012: validates timer 60..720, jitter 0..15 and interval - jitter >= 25', async () => {
    await create();

    for (const bad of [
      '59',
      '721',
      '90.5',
    ]) {
      await edit(TIMER, bad);
      expect(fieldError(root, TIMER)).toBe('Enter a whole number of minutes from 60 to 720.');
    }
    await edit(TIMER, '120');

    await edit(JITTER, '16');
    expect(fieldError(root, JITTER)).toBe('Enter a whole number of minutes from 0 to 15.');

    await edit(INTERVAL, '35');
    await edit(JITTER, '15');
    expect(fieldError(root, JITTER)).toBe('The re-send interval minus the random spread must be at least 25 minutes.');

    await edit(JITTER, '10');
    expect(fieldError(root, JITTER)).toBeNull();
    // Lowering the interval re-checks the jitter.
    await edit(INTERVAL, '30');
    expect(fieldError(root, JITTER)).toBe('The re-send interval minus the random spread must be at least 25 minutes.');
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-012: validates nudge size, nudge hold, aligned delay and the failure threshold', async () => {
    await create({ settings: makeSettings({ lease: { mode: 'renew_nudge' } }) });

    await edit(NUDGE, '1.5');
    expect(fieldError(root, NUDGE)).toBe('Enter a size from 0.1 to 1.0 °C in steps of 0.1.');
    await edit(NUDGE, '0.05');
    expect(fieldError(root, NUDGE)).not.toBeNull();
    await edit(NUDGE, '0.7');
    expect(fieldError(root, NUDGE)).toBeNull();

    await edit(HOLD, '1');
    expect(fieldError(root, HOLD)).toBe('Enter a whole number of seconds from 2 to 30.');
    await edit(HOLD, '31');
    expect(fieldError(root, HOLD)).not.toBeNull();

    await edit(FAILURES, '0');
    expect(fieldError(root, FAILURES)).toBe('Enter a whole number from 1 to 10.');
    await edit(FAILURES, '11');
    expect(fieldError(root, FAILURES)).not.toBeNull();

    await pickOption(fixture, root, MODE, MODE_ALIGNED);
    await edit(ALIGNED, '601');
    expect(fieldError(root, ALIGNED)).toBe('Enter a whole number of seconds from 0 to 600.');
    await edit(ALIGNED, '0');
    expect(fieldError(root, ALIGNED)).toBeNull();
  });

  it('FR-228: a hidden field that is invalid does not block Save and is not sent', async () => {
    await create({ settings: makeSettings({ lease: { mode: 'renew_nudge', nudge_hold_s: 5 } }) });

    await edit(HOLD, '99');
    expect(isDisabled(saveButton())).toBe(true);

    await pickOption(fixture, root, MODE, MODE_ALIGNED);
    saveButton()?.click();
    await settle(fixture);

    expect(api.setSettingsAsync).toHaveBeenCalledWith({ lease: { mode: 'aligned' } });
  });

  it('FR-011: saves only the changed lease fields through settings/set', async () => {
    await create();

    await edit(TIMER, '180');
    await edit(INTERVAL, '120');
    saveButton()?.click();
    await settle(fixture);

    expect(api.setSettingsAsync).toHaveBeenCalledWith({ lease: { timer_min: 180, interval_min: 120 } });
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Tado timer settings saved.' }));
    expect(isDisabled(saveButton())).toBe(true);
  });

  it('FR-012: maps server `invalid_setting` violations to the lease fields', async () => {
    await create();
    api.setSettingsAsync.mockResolvedValueOnce(
      failure('invalid_setting', 'invalid', {
        violations: [
          { key: 'lease.interval_min', rule: 'interval_exceeds_timer' },
          { key: 'lease.jitter_min', rule: 'jitter_spread' },
          { rule: 'unplaced_rule' },
        ],
      }),
    );

    await edit(INTERVAL, '95');
    saveButton()?.click();
    await settle(fixture);

    expect(fieldError(root, INTERVAL)).toBe('Not accepted: interval_exceeds_timer');
    expect(fieldError(root, JITTER)).toBe('Not accepted: jitter_spread');
    expect(fieldError(root, TIMER)).toBeNull();
    expect(normalise(root.querySelector('[role="alert"]') as Element)).toContain('Rejected: unplaced_rule');

    await edit(INTERVAL, '96');
    expect(fieldError(root, INTERVAL)).toBeNull();
    expect(fieldError(root, JITTER)).toBeNull();
  });

  it('IR-14: `unauthorized` is shown and never retried', async () => {
    await create();
    api.setSettingsAsync.mockResolvedValueOnce(failure('unauthorized'));

    await edit(FAILURES, '4');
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
    expect(unsaved.isDirty('lease-settings')).toBe(false);

    await edit(FAILURES, '4');
    expect(unsaved.isDirty('lease-settings')).toBe(true);

    await edit(FAILURES, '3');
    expect(unsaved.isDirty('lease-settings')).toBe(false);
  });

  it('IR-08: does not load while the connection is not live', async () => {
    await create({ live: false });

    expect(api.getSettingsAsync).not.toHaveBeenCalled();
    expect(saveButton()).toBeNull();
  });
});
