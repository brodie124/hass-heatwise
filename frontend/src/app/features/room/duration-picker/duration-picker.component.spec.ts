import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { OverrideEnd } from '../../../core/api/models/common';
import { DurationPickerComponent } from './duration-picker.component';
import { isValidDuration, normalizeEnd, sameEnd } from './end-choice';
import { optionOf } from './keep-until';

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
const slider = () =>
  document.querySelector<HTMLInputElement>('hw-keep-until-sheet input[type="range"]') as HTMLInputElement;
const readout = () =>
  Array.from(document.querySelectorAll('hw-keep-until-sheet .readout span'))
    .map(item => item.textContent?.trim())
    .join(' ');
const press = async (key: string, times = 1) => {
  for (let i = 0; i < times; i++) {
    slider().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await settle();
  }
};
const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('hw-keep-until-sheet button')).find(item =>
    item.textContent?.trim() === text,
  ) as HTMLButtonElement;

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

  it('opens a sheet titled with the target, with the slider, a readout, Apply and Cancel', async () => {
    const { fixture } = setup();
    await open(fixture);
    expect(sheet()?.querySelector('.title')?.textContent?.trim()).toBe('Keep 22.0\u00b0 until');
    expect(slider().getAttribute('aria-label')).toBe('How long the change lasts');
    // the slider starts on "Next schedule change", with the time of the next change
    expect(slider().getAttribute('aria-valuetext')).toBe('Next schedule change, 22:00');
    expect(readout()).toBe('Until 22:00 Next schedule change');
    expect(button('Apply')).toBeTruthy();
    expect(button('Cancel')).toBeTruthy();
  });

  it('does not open while disabled', async () => {
    const { fixture } = setup(undefined, true);
    await open(fixture);
    expect(sheet()).toBeNull();
  });

  it.each([
    [
      'a timed stop',
      { type: 'fixed_duration', duration_min: 45 },
      'Home',
      0,
      { type: 'fixed_duration', duration_min: 5 },
    ],
    [
      'one step shorter',
      { type: 'fixed_duration', duration_min: 120 },
      'ArrowLeft',
      0,
      { type: 'fixed_duration', duration_min: 105 },
    ],
    [
      'Next schedule change',
      { type: 'fixed_duration', duration_min: 45 },
      'End',
      1,
      { type: 'until_next_block' },
    ],
    [
      'I change it',
      { type: 'fixed_duration', duration_min: 45 },
      'End',
      0,
      { type: 'until_resumed' },
    ],
  ] as [string, OverrideEnd, string, number, OverrideEnd][])(
    'Apply returns the end of %s',
    async (_label, start, key, back, end) => {
      const { fixture, chosen } = setup(start);
      await open(fixture);
      await press(key);
      await press('ArrowLeft', back);
      button('Apply').click();
      await settleClosed();
      expect(chosen).toEqual([
        end,
      ]);
      expect(sheet()).toBeNull();
    },
  );

  it('starts on the stop nearest the current duration and reads out the length and the end time', async () => {
    const { fixture } = setup({ type: 'fixed_duration', duration_min: 150 });
    await open(fixture);
    expect(slider().getAttribute('aria-valuetext')).toBe('2 h 30 min, Until 15:44');
    expect(readout()).toBe('Until 15:44 2 h 30 min');
    await press('ArrowRight');
    expect(readout()).toBe('Until 15:59 2 h 45 min');
    await press('Home');
    expect(readout()).toBe('Until 13:19 5 min');
  });

  it('keyboard steps stop by stop, End is "I change it" and one step back is the next schedule change', async () => {
    const { fixture } = setup({ type: 'fixed_duration', duration_min: 60 });
    await open(fixture);
    await press('End');
    expect(slider().getAttribute('aria-valuetext')).toBe('I change it');
    await press('ArrowLeft');
    expect(slider().getAttribute('aria-valuetext')).toBe('Next schedule change, 22:00');
    await press('ArrowLeft');
    expect(slider().getAttribute('aria-valuetext')).toBe('12 h, Until Mon 01:14');
  });

  it('shows no time for the next change when it is unknown', async () => {
    const { fixture } = setup();
    fixture.componentRef.setInput('nextChangeAt', null);
    fixture.detectChanges();
    await open(fixture);
    expect(slider().getAttribute('aria-valuetext')).toBe('Next schedule change');
  });

  it('Cancel closes without a choice, discarding slider moves', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    await press('Home');
    button('Cancel').click();
    await settleClosed();
    expect(chosen).toEqual([]);
    expect(sheet()).toBeNull();
  });
});

describe('Keep until end options', () => {
  it('names the current end', () => {
    expect(optionOf({ type: 'fixed_duration', duration_min: 95 })).toBe('custom');
    expect(optionOf({ type: 'fixed_duration', duration_min: 60 })).toBe('hour');
    expect(optionOf({ type: 'fixed_duration', duration_min: 120 })).toBe('two_hours');
    expect(optionOf({ type: 'until_next_block' })).toBe('next');
    expect(optionOf({ type: 'until_resumed' })).toBe('ever');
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
