import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { OverrideEnd } from '../../../core/api/models/common';
import { DurationPickerComponent } from './duration-picker.component';
import { isValidDuration, normalizeEnd, sameEnd } from './end-choice';
import { DEFAULT_CUSTOM_MIN, customStart, endOf, optionOf, stepCustom } from './keep-until';

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

// The sheet's result arrives once its history entry is popped, which takes a few ticks.
async function settleClosed(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await settle();
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const NOW = Date.parse('2026-11-22T13:14:00Z');

function setup(choice: OverrideEnd = { type: 'until_next_block' }, disabled = false) {
  const fixture = TestBed.createComponent(DurationPickerComponent);
  fixture.componentRef.setInput('choice', choice);
  fixture.componentRef.setInput('targetText', '22.0\u00b0');
  fixture.componentRef.setInput('disabled', disabled);
  fixture.componentRef.setInput('nextChangeAt', '2026-11-22T22:00:00Z');
  fixture.componentRef.setInput('timeZone', 'UTC');
  fixture.componentRef.setInput('now', NOW);
  fixture.detectChanges();
  const chosen: OverrideEnd[] = [];
  fixture.componentInstance.choiceChange.subscribe(end => chosen.push(end));
  return { fixture, chosen };
}

const row = (fixture: ComponentFixture<DurationPickerComponent>) =>
  (fixture.nativeElement as HTMLElement).querySelector('hw-list-row button') as HTMLButtonElement;
const sheet = () => document.querySelector<HTMLElement>('hw-keep-until-sheet');
const choices = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('hw-keep-until-sheet hw-list-row button, hw-keep-until-sheet .custom-pick button'));
const radio = (text: string) => choices().find(item => item.textContent?.includes(text)) as HTMLButtonElement;
const stepper = (label: string) =>
  document.querySelector<HTMLButtonElement>(`hw-keep-until-sheet [aria-label="${label}"]`) as HTMLButtonElement;
const customValue = () => document.querySelector('hw-keep-until-sheet .custom-value')?.textContent?.trim();

async function open(fixture: ComponentFixture<DurationPickerComponent>): Promise<void> {
  row(fixture).click();
  await settle();
}

afterEach(() => {
  document.querySelectorAll('.cdk-overlay-container').forEach(element => (element.innerHTML = ''));
});

describe('Keep this until row and action sheet', () => {
  it('shows the current end as the row value', () => {
    const value = (choice: OverrideEnd) => {
      const { fixture } = setup(choice);
      return row(fixture).textContent?.replace(/\s+/g, ' ').trim();
    };
    expect(value({ type: 'until_next_block' })).toContain('Keep this until Next change');
    expect(value({ type: 'until_resumed' })).toContain('I change it');
    expect(value({ type: 'fixed_duration', duration_min: 60 })).toContain('For 1 hour');
    expect(value({ type: 'fixed_duration', duration_min: 120 })).toContain('For 2 hours');
    expect(value({ type: 'fixed_duration', duration_min: 150 })).toContain('For 2 h 30 min');
  });

  it('opens a sheet titled with the target, with five choices and their end times', async () => {
    const { fixture } = setup();
    await open(fixture);
    expect(sheet()?.querySelector('.title')?.textContent?.trim()).toBe('Keep 22.0\u00b0 until');
    // the names are the visible text (WCAG 2.5.3); the chosen row says so with aria-current
    expect(choices().map(item => item.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Next schedule change 22:00',
      'For 1 hour 14:14',
      'For 2 hours 15:14',
      'I change it',
      'Custom',
    ]);
    expect(choices()[0].getAttribute('aria-current')).toBe('true');
    const text = sheet()?.textContent ?? '';
    expect(text).toContain('Next schedule change');
    expect(text).toContain('22:00');
    expect(text).toContain('14:14');
    expect(text).toContain('15:14');
    expect(text).toContain('I change it');
    expect(text).toContain('Custom');
  });

  it('does not open while disabled', async () => {
    const { fixture } = setup(undefined, true);
    await open(fixture);
    expect(sheet()).toBeNull();
  });

  it.each([
    [
      'Next schedule change',
      { type: 'until_next_block' },
    ],
    [
      'For 1 hour',
      { type: 'fixed_duration', duration_min: 60 },
    ],
    [
      'For 2 hours',
      { type: 'fixed_duration', duration_min: 120 },
    ],
    [
      'I change it',
      { type: 'until_resumed' },
    ],
  ] as [string, OverrideEnd][])('choosing %s closes the sheet with its end', async (label, end) => {
    const { fixture, chosen } = setup({ type: 'fixed_duration', duration_min: 45 });
    await open(fixture);
    radio(label).click();
    await settleClosed();
    expect(chosen).toEqual([
      end,
    ]);
    expect(sheet()).toBeNull();
  });

  it('Custom starts at 2 h 30 min, steps 5 min below an hour and 15 min from an hour, and keeps the sheet open', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    expect(customValue()).toBe('2 h 30 min');
    stepper('Longer').click();
    await settle();
    expect(customValue()).toBe('2 h 45 min');
    expect(sheet()).not.toBeNull();
    for (let i = 0; i < 7; i++) {
      stepper('Shorter').click();
      await settle();
    }
    expect(customValue()).toBe('1 h');
    stepper('Shorter').click();
    await settle();
    expect(customValue()).toBe('55 min');
    expect(chosen).toEqual([]);
    radio('Custom').click();
    await settleClosed();
    expect(chosen).toEqual([
      { type: 'fixed_duration', duration_min: 55 },
    ]);
  });

  it('Custom is checked and starts at the current length when the end is a custom duration', async () => {
    const { fixture } = setup({ type: 'fixed_duration', duration_min: 90 });
    await open(fixture);
    expect(radio('Custom').getAttribute('aria-label')).toBe('Custom, selected');
    expect(customValue()).toBe('1 h 30 min');
  });

  it('Cancel closes without a choice, discarding Custom steps', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    stepper('Longer').click();
    await settle();
    (document.querySelector('hw-keep-until-sheet .cancel-group button') as HTMLButtonElement).click();
    await settleClosed();
    expect(chosen).toEqual([]);
    expect(sheet()).toBeNull();
  });
});

describe('Custom length steps', () => {
  it('is 5 minutes below one hour and 15 minutes from one hour, within 5 min to 12 h', () => {
    expect(stepCustom(5, 1)).toBe(10);
    expect(stepCustom(55, 1)).toBe(60);
    expect(stepCustom(60, 1)).toBe(75);
    expect(stepCustom(75, -1)).toBe(60);
    expect(stepCustom(60, -1)).toBe(55);
    expect(stepCustom(10, -1)).toBe(5);
    expect(stepCustom(5, -1)).toBe(5);
    expect(stepCustom(705, 1)).toBe(720);
    expect(stepCustom(720, 1)).toBe(720);
  });

  it('reaches every minute count from 5 to 720 in valid steps', () => {
    let minutes = 5;
    const seen = [
      minutes,
    ];
    while (minutes < 720) {
      minutes = stepCustom(minutes, 1);
      seen.push(minutes);
    }
    expect(seen.every(isValidDuration)).toBe(true);
    expect(seen.filter(value => value < 60).length).toBe(11);
  });

  it('maps options to backend end payloads and back', () => {
    expect(endOf('next', 150)).toEqual({ type: 'until_next_block' });
    expect(endOf('ever', 150)).toEqual({ type: 'until_resumed' });
    expect(endOf('hour', 150)).toEqual({ type: 'fixed_duration', duration_min: 60 });
    expect(endOf('two_hours', 150)).toEqual({ type: 'fixed_duration', duration_min: 120 });
    expect(endOf('custom', 95)).toEqual({ type: 'fixed_duration', duration_min: 95 });
    expect(optionOf({ type: 'fixed_duration', duration_min: 95 })).toBe('custom');
    expect(optionOf({ type: 'fixed_duration', duration_min: 60 })).toBe('hour');
    expect(customStart({ type: 'until_next_block' })).toBe(DEFAULT_CUSTOM_MIN);
    expect(customStart({ type: 'fixed_duration', duration_min: 95 })).toBe(95);
  });
});

describe('IR-26 end choice helpers', () => {
  it('compares an end by type and, for a fixed duration, by minutes', () => {
    expect(sameEnd({ type: 'until_next_block' }, { type: 'until_next_block' })).toBe(true);
    expect(sameEnd({ type: 'fixed_duration', duration_min: 60 }, { type: 'fixed_duration', duration_min: 60 })).toBe(
      true,
    );
    expect(sameEnd({ type: 'fixed_duration', duration_min: 60 }, { type: 'fixed_duration', duration_min: 120 })).toBe(
      false,
    );
    expect(sameEnd({ type: 'until_resumed' }, { type: 'until_next_block' })).toBe(false);
  });

  it('keeps duration_min only for fixed_duration', () => {
    expect(normalizeEnd({ type: 'until_resumed', duration_min: 30 })).toEqual({ type: 'until_resumed' });
    expect(normalizeEnd({ type: 'fixed_duration', duration_min: 30 })).toEqual({
      type: 'fixed_duration',
      duration_min: 30,
    });
  });

  it('accepts whole minutes from 5 to 720', () => {
    expect(isValidDuration(5)).toBe(true);
    expect(isValidDuration(720)).toBe(true);
    expect(isValidDuration(4)).toBe(false);
    expect(isValidDuration(721)).toBe(false);
    expect(isValidDuration(null)).toBe(false);
  });
});
