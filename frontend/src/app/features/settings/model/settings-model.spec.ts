import { FormControl } from '@angular/forms';
import { failure } from '../../../core/api/api-error';
import { EN_STRINGS } from '../../../core/strings/en/en';
import { PolicyForm, samePolicy } from './policy-form';
import {
  FROST_RANGE_C,
  limitInUnit,
  mapSettingViolations,
  policyFromForm,
  policySummary,
  policyToForm,
  roomPolicySummary,
  temperatureInRange,
  violationKey,
} from './settings-model';

const s = EN_STRINGS.settings;

describe('settings model (FR-012, FR-218, IR-15)', () => {
  it("IR-15: converts 04's °C limits to the display unit", () => {
    expect(limitInUnit(FROST_RANGE_C.min, '°C')).toBe(5);
    expect(limitInUnit(FROST_RANGE_C.min, '°F')).toBe(41);
    expect(limitInUnit(FROST_RANGE_C.max, '°F')).toBe(53.6);
  });

  it('FR-012: temperature check enforces the range, and 0.5 steps only in °C', () => {
    const celsius = temperatureInRange(
      () => 5,
      () => 12,
      () => '°C',
    );
    const fahrenheit = temperatureInRange(
      () => 41,
      () => 53.6,
      () => '°F',
    );

    expect(celsius(new FormControl(10))).toBeNull();
    expect(celsius(new FormControl(12.5))).toEqual({ range: true });
    expect(celsius(new FormControl(10.3))).toEqual({ step: true });
    expect(celsius(new FormControl(null))).toEqual({ required: true });
    expect(fahrenheit(new FormControl(50.3))).toBeNull();
    expect(fahrenheit(new FormControl(60))).toEqual({ range: true });
  });

  it('FR-218: a policy round-trips and only fixed-duration carries a duration', () => {
    expect(policyToForm({ type: 'fixed_duration', duration_min: 90 })).toEqual({
      type: 'fixed_duration',
      duration_min: 90,
    });
    expect(policyToForm({ type: 'fixed_duration' })).toEqual({ type: 'fixed_duration', duration_min: 120 });
    expect(policyToForm({ type: 'until_resumed' })).toEqual({ type: 'until_resumed', duration_min: null });
    expect(policyFromForm({ type: 'until_resumed', duration_min: 30 })).toEqual({ type: 'until_resumed' });
    expect(policyFromForm({ type: 'fixed_duration', duration_min: 30 })).toEqual({
      type: 'fixed_duration',
      duration_min: 30,
    });
  });

  it('FR-218: summarises a policy for the settings index', () => {
    expect(policySummary({ type: 'until_next_block' }, s)).toBe('Manual: next block');
    expect(policySummary({ type: 'fixed_duration', duration_min: 45 }, s)).toBe('Manual: 45 min');
    expect(policySummary({ type: 'until_resumed' }, s)).toBe('Manual: until resumed');
  });

  it('reads the setting key of a violation from key / setting / field / path and drops a settings. prefix', () => {
    expect(violationKey({ rule: 'r', key: 'general.boost_temp' })).toBe('general.boost_temp');
    expect(violationKey({ rule: 'r', path: 'settings.lease.timer_min' })).toBe('lease.timer_min');
    expect(violationKey({ rule: 'r', field: 'lease.mode' })).toBe('lease.mode');
    expect(violationKey({ rule: 'r' })).toBeNull();
  });

  it('FR-012: maps violations to controls and keeps the rest as general lines', () => {
    const result = failure('invalid_setting', 'x', {
      violations: [
        { key: 'lease.timer_min', rule: 'too_low' },
        { key: 'lease.unknown', rule: 'odd' },
        { rule: 'global' },
      ],
    });
    const error = result.ok ? null : result.error;

    const mapped = mapSettingViolations(error as NonNullable<typeof error>, { 'lease.timer_min': 'timer' }, s);

    expect(mapped.fields).toEqual({ timer: 'Not accepted: too_low' });
    expect(mapped.general).toEqual([
      'Rejected: odd',
      'Rejected: global',
    ]);
  });

  it('ignores violations of other error codes', () => {
    const result = failure('invalid_schedule', 'x', { violations: [
      { rule: 'r', key: 'a' },
    ] });

    expect(mapSettingViolations((result.ok ? null : result.error) as never, { a: 'a' }, s)).toEqual({
      fields: {},
      general: [],
    });
  });
});

describe('settings model: use household default (FR-218)', () => {
  it('FR-218: samePolicy treats null (inherit) as its own value', () => {
    expect(samePolicy(null, null)).toBe(true);
    expect(samePolicy(null, { type: 'until_next_block' })).toBe(false);
    expect(samePolicy({ type: 'until_resumed' }, null)).toBe(false);
    expect(samePolicy({ type: 'until_resumed' }, { type: 'until_resumed' })).toBe(true);
  });

  it('FR-218: PolicyForm loads null as the inherited choice and stores it back as null', () => {
    const form = new PolicyForm();
    form.load(null);
    expect(form.typeValue()).toBe('inherit');
    expect(form.value()).toBeNull();
    expect(form.toValue()).toBeNull();
    expect(form.duration.disabled).toBe(true);
    form.load({ type: 'fixed_duration', duration_min: 30 });
    expect(form.value()).toEqual({ type: 'fixed_duration', duration_min: 30 });
  });

  it('FR-218: the room row shows the resolved household default', () => {
    expect(roomPolicySummary(null, { type: 'fixed_duration', duration_min: 90 }, s)).toBe(
      'Household default · For 90 min',
    );
    expect(roomPolicySummary(null, { type: 'until_resumed' }, s)).toBe('Household default · Until I resume');
    expect(roomPolicySummary(null, null, s)).toBe('Use household default');
    expect(roomPolicySummary({ type: 'until_resumed' }, { type: 'until_next_block' }, s)).toBe('Manual: until resumed');
  });
});
