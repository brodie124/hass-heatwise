import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { OverrideEnd } from '../../../core/api/models/common';
import { OverlayHistoryService } from '../../../shared/ui/overlay/overlay-history.service';
import { DurationPickerComponent } from './duration-picker.component';
import {
  NEXT_STOP_INDEX,
  RESUME_STOP_INDEX,
  STOP_POSITIONS,
  TIMED_STOPS_MIN,
  nearestTimedIndex,
} from './duration-stops';
import { isValidDuration, normalizeEnd, sameEnd } from './end-choice';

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

interface Setup {
  fixture: ComponentFixture<DurationPickerComponent>;
  chosen: OverrideEnd[];
}

function setup(choice: OverrideEnd = { type: 'until_next_block' }, disabled = false): Setup {
  const fixture = TestBed.createComponent(DurationPickerComponent);
  fixture.componentRef.setInput('label', 'Until 22:00');
  fixture.componentRef.setInput('choice', choice);
  fixture.componentRef.setInput('disabled', disabled);
  fixture.detectChanges();
  const chosen: OverrideEnd[] = [];
  fixture.componentInstance.choiceChange.subscribe(end => chosen.push(end));
  return { fixture, chosen };
}

const chip = (fixture: ComponentFixture<DurationPickerComponent>) =>
  (fixture.nativeElement as HTMLElement).querySelector('hw-chip button') as HTMLButtonElement;
const sheet = () => document.querySelector<HTMLElement>('hw-duration-sheet');
const slider = () =>
  document.querySelector<HTMLInputElement>('hw-duration-sheet input[type="range"]') as HTMLInputElement;
const apply = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('hw-duration-sheet hw-button button')).find(button =>
    button.textContent?.includes('Apply'),
  ) as HTMLButtonElement;
const readout = () => ({
  main: document.querySelector('hw-duration-sheet .readout .main')?.textContent?.trim(),
  sub: document.querySelector('hw-duration-sheet .readout .caption')?.textContent?.trim() || null,
});

async function open(fixture: ComponentFixture<DurationPickerComponent>): Promise<void> {
  chip(fixture).click();
  await settle();
}

// The slider runs in 0..1000 with weighted positions: drag to a stop's position.
async function dragToStop(index: number): Promise<void> {
  const input = slider();
  input.value = String(Math.round(STOP_POSITIONS[index] * 1000));
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

async function applyAndClose(): Promise<void> {
  apply().click();
  await settleClosed();
  await settle();
}

describe('FR-541 / IR-26 duration picker', () => {
  afterEach(async () => {
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('shows the chip with the end and opens a sheet with one slider (FR-512)', async () => {
    const { fixture } = setup();
    expect(chip(fixture).textContent).toContain('Until 22:00');

    await open(fixture);
    expect(sheet()).not.toBeNull();
    expect(slider().value).toBe(String(Math.round(STOP_POSITIONS[NEXT_STOP_INDEX] * 1000)));
    expect(slider().getAttribute('aria-valuetext')).toBe('Until next schedule change');
  });

  it('reads out the next schedule change time', async () => {
    const { fixture } = setup();
    fixture.componentRef.setInput('nextChangeAt', '2026-11-22T18:00:00Z');
    fixture.componentRef.setInput('timeZone', 'UTC');
    fixture.detectChanges();
    await open(fixture);
    expect(readout().main).toBe('Until next schedule change');
    expect(readout().sub).toMatch(/^\d{1,2}:\d{2} [AP]M$|^\w{3} \d{1,2}:\d{2} [AP]M$/);
    expect(slider().getAttribute('aria-valuetext')).toBe(`Until next schedule change, ${readout().sub}`);
  });

  it('falls back to plain text when no next change is known', async () => {
    const { fixture } = setup();
    await open(fixture);
    expect(readout()).toEqual({ main: 'Until next schedule change', sub: null });
  });

  it('the far-right stop sends until_resumed and no duration', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    await dragToStop(RESUME_STOP_INDEX);
    expect(readout()).toEqual({ main: 'Until I resume', sub: null });
    await applyAndClose();
    expect(chosen).toEqual([
      { type: 'until_resumed' },
    ]);
  });

  it('the next-change stop sends until_next_block only', async () => {
    const { fixture, chosen } = setup({ type: 'until_resumed' });
    await open(fixture);
    expect(slider().value).toBe('1000');
    await dragToStop(NEXT_STOP_INDEX);
    await applyAndClose();
    expect(chosen).toEqual([
      { type: 'until_next_block' },
    ]);
  });

  it('a timed stop sends fixed_duration and reads out the duration and end time', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    await dragToStop(nearestTimedIndex(150));
    expect(readout().main).toBe('2h 30m 00s');
    expect(readout().sub).toMatch(/^Until (\w{3} )?\d{1,2}:\d{2} [AP]M$/);
    expect(slider().getAttribute('aria-valuetext')).toBe(`2 h 30 min, ${readout().sub}`);
    await applyAndClose();
    expect(chosen).toEqual([
      { type: 'fixed_duration', duration_min: 150 },
    ]);
  });

  it('shows whole hours and short durations with leading zeroes', async () => {
    const { fixture } = setup();
    await open(fixture);
    await dragToStop(nearestTimedIndex(240));
    expect(readout().main).toBe('4h 00m 00s');
    await dragToStop(nearestTimedIndex(5));
    expect(readout().main).toBe('0h 05m 00s');
  });

  it('draws no divider tick between 12 h and Next', async () => {
    const { fixture } = setup();
    await open(fixture);
    const ticks = document.querySelectorAll('hw-duration-sheet .ticks .tick');
    expect(ticks.length).toBe(document.querySelectorAll('hw-duration-sheet .ticks .tick-label').length);
  });

  it('centres the resume tick label on its tick line instead of end-aligning it', async () => {
    const { fixture } = setup();
    await open(fixture);
    const labels = document.querySelectorAll('hw-duration-sheet .ticks .tick-label');
    expect(labels.length).toBeGreaterThan(0);
    expect(document.querySelectorAll('hw-duration-sheet .ticks .tick-label.end').length).toBe(0);
  });

  it('starts at the nearest stop to the current fixed duration', async () => {
    const { fixture } = setup({ type: 'fixed_duration', duration_min: 47 });
    await open(fixture);
    expect(Number(slider().value)).toBe(Math.round(STOP_POSITIONS[TIMED_STOPS_MIN.indexOf(45)] * 1000));
  });

  it('keeps the same rows whichever stop is selected', async () => {
    const { fixture } = setup();
    await open(fixture);
    const rows = () => sheet()?.querySelectorAll('.body > *').length;
    const before = rows();
    await dragToStop(0);
    await dragToStop(RESUME_STOP_INDEX);
    expect(rows()).toBe(before);
  });

  it('Escape closes the sheet without choosing anything (NAV-08)', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    await settle();
    expect(chosen).toEqual([]);
    expect(sheet()).toBeNull();
  });

  it('does not open while the dial is disabled', async () => {
    const { fixture } = setup({ type: 'until_next_block' }, true);
    await open(fixture);
    expect(sheet()).toBeNull();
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
