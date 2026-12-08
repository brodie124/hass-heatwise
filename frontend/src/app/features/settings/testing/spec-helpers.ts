import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Room, Settings } from '../../../core/api/models/config';
import { Snapshot } from '../../../core/api/models/state';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';

// Helpers shared by the S-05 / S-09 specs (settings and backup). Not imported by application code.

export function goLive(snapshot: Partial<Snapshot> = {}, live = true): void {
  const store = TestBed.inject(HeatwiseStore);
  const ui = TestBed.inject(UiStateService);
  store.applySnapshot(makeSnapshot(snapshot));
  if (live) {
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
  }
}

// Lets the chained promises of load -> save -> error handling run, then renders.
export async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  fixture.detectChanges();
  await new Promise(resolve => setTimeout(resolve, 0));
  await fixture.whenStable();
  fixture.detectChanges();
  await new Promise(resolve => setTimeout(resolve, 0));
  fixture.detectChanges();
}

export function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'r1',
    name: 'Living room',
    enabled: true,
    sort_order: 0,
    area_id: null,
    zones: [
      { entity_id: 'climate.living_room', profile: 'tado_homekit' },
    ],
    zone_write_mode: 'all',
    primary_zone: null,
    sensors: { temperature: null, humidity: null, window_contacts: [] },
    schedule_id: 's1',
    fallback_schedule_id: null,
    override_policy: { type: 'until_next_block' },
    away_temp: null,
    presence_enabled: false,
    window_enabled: false,
    preheat_enabled: false,
    preheat_level: 'balance',
    revision: 3,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

export function makeSettings(
  overrides: {
    general?: Partial<Settings['general']>;
    lease?: Partial<Settings['lease']>;
    presence?: Partial<Settings['presence']>;
  } = {},
): Settings {
  return {
    general: {
      temp_min: 5,
      temp_max: 25,
      frost_protection_temp: 10,
      off_strategy: 'hvac_off',
      default_override_policy: { type: 'until_next_block' },
      boost_temp: 25,
      boost_duration_min: 30,
      archive_retention_days: 30,
      new_device_repairs_issue: false,
      statistics_sensors: true,
      default_schedule: {} as Settings['general']['default_schedule'],
      away_temp_default: 16,
      ...overrides.general,
    },
    detection: {},
    lease: {
      mode: 'renew_same',
      timer_min: 120,
      interval_min: 90,
      jitter_min: 5,
      nudge_delta_c: 0.5,
      nudge_hold_s: 5,
      aligned_write_delay_s: 120,
      failure_issue_after: 3,
      ...overrides.lease,
    },
    presence: {
      source: 'ha_person',
      auto_mode: false,
      participants: [],
      approach_zone: null,
      approach_timeout_min: 60,
      ...overrides.presence,
    },
    writes: {},
  };
}

// --- DOM helpers (kit components) ----------------------------------------------------------------------------------

const text = (element: Element): string => (element.textContent ?? '').replace(/\s+/g, ' ').trim();

export function buttonByText(root: HTMLElement, label: string): HTMLButtonElement | null {
  const host = Array.from(root.querySelectorAll<HTMLElement>('hw-button')).find(element => text(element) === label);
  return host?.querySelector('button') ?? null;
}

export function clickButton(root: HTMLElement, label: string): void {
  const button = buttonByText(root, label);
  if (button === null)
    throw new Error(`No button "${label}"`);

  button.click();
}

export function isDisabled(button: HTMLButtonElement | null): boolean {
  return button === null || button.disabled;
}

// The `hw-form-field` that carries `label` (a text field or a select).
export function fieldByLabel(root: HTMLElement, label: string): HTMLElement | null {
  return (
    Array.from(root.querySelectorAll<HTMLElement>('hw-form-field')).find(field => {
      const labelElement = field.querySelector('label');
      return labelElement !== null && text(labelElement).replace(/ \*$/, '') === label;
    }) ?? null
  );
}

export function fieldError(root: HTMLElement, label: string): string | null {
  const error = fieldByLabel(root, label)?.querySelector('.error span');
  return error === null || error === undefined ? null : text(error);
}

export function setField(root: HTMLElement, label: string, value: string): void {
  const input = fieldByLabel(root, label)?.querySelector<HTMLInputElement>('input');
  if (input === null || input === undefined)
    throw new Error(`No field "${label}"`);

  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('blur'));
}

export function fieldValue(root: HTMLElement, label: string): string | null {
  return fieldByLabel(root, label)?.querySelector<HTMLInputElement>('input')?.value ?? null;
}

export function selectTrigger(root: HTMLElement, label: string): HTMLButtonElement | null {
  return fieldByLabel(root, label)?.querySelector<HTMLButtonElement>('button[role="combobox"]') ?? null;
}

// Opens a `hw-select` and picks an option (the listbox is rendered in the CDK overlay container).
export async function pickOption(
  fixture: ComponentFixture<unknown>,
  root: HTMLElement,
  label: string,
  optionText: string,
): Promise<void> {
  const trigger = selectTrigger(root, label);
  if (trigger === null)
    throw new Error(`No select "${label}"`);

  trigger.click();
  await settle(fixture);
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(element =>
    text(element).startsWith(optionText),
  );
  if (option === undefined)
    throw new Error(`No option "${optionText}"`);

  option.click();
  await settle(fixture);
}

export function selectedText(root: HTMLElement, label: string): string | null {
  const value = fieldByLabel(root, label)?.querySelector('button[role="combobox"] .value');
  return value === null || value === undefined ? null : text(value);
}

export const normalise = text;
