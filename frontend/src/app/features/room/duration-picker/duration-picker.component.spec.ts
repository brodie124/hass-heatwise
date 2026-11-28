import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { OverrideEnd } from '../../../core/api/models/common';
import { OverlayHistoryService } from '../../../shared/ui/overlay/overlay-history.service';
import { DurationPickerComponent } from './duration-picker.component';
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
const radio = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
    button => button.textContent?.trim() === label,
  ) as HTMLButtonElement;
const apply = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('hw-duration-sheet hw-button button')).find(button =>
    button.textContent?.includes('Apply'),
  ) as HTMLButtonElement;
const customInput = () => document.querySelector<HTMLInputElement>('hw-duration-sheet input[type="number"]');

async function open(fixture: ComponentFixture<DurationPickerComponent>): Promise<void> {
  chip(fixture).click();
  await settle();
}

async function type(minutes: string): Promise<void> {
  const input = customInput() as HTMLInputElement;
  input.value = minutes;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

describe('FR-541 / IR-26 duration picker', () => {
  afterEach(async () => {
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('shows the chip with the end and opens a sheet with the three choices (FR-512)', async () => {
    const { fixture } = setup();
    expect(chip(fixture).textContent).toContain('Until 22:00');

    await open(fixture);
    expect(sheet()).not.toBeNull();
    expect(radio('Until next schedule change')).toBeDefined();
    expect(radio('For …')).toBeDefined();
    expect(radio('Until I resume')).toBeDefined();
    expect(radio('Until next schedule change').getAttribute('aria-checked')).toBe('true');
  });

  it('Until I resume sends type until_resumed and no duration', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    radio('Until I resume').click();
    await settle();
    apply().click();
    await settleClosed();
    await settle();
    expect(chosen).toEqual([
      { type: 'until_resumed' },
    ]);
  });

  it('Until next schedule change sends type until_next_block only', async () => {
    const { fixture, chosen } = setup({ type: 'until_resumed' });
    await open(fixture);
    radio('Until next schedule change').click();
    await settle();
    apply().click();
    await settleClosed();
    await settle();
    expect(chosen).toEqual([
      { type: 'until_next_block' },
    ]);
  });

  it.each([
    [
      '1 h',
      60,
    ],
    [
      '2 h',
      120,
    ],
    [
      '3 h',
      180,
    ],
  ])('For … %s sends fixed_duration with %i minutes', async (label, minutes) => {
    const { fixture, chosen } = setup();
    await open(fixture);
    radio('For …').click();
    await settle();
    radio(label).click();
    await settle();
    apply().click();
    await settleClosed();
    await settle();
    expect(chosen).toEqual([
      { type: 'fixed_duration', duration_min: minutes },
    ]);
  });

  it('Custom accepts 15–720 minutes and nothing outside that range', async () => {
    const { fixture, chosen } = setup();
    await open(fixture);
    radio('For …').click();
    await settle();
    radio('Custom').click();
    await settle();

    for (const invalid of [
      '14',
      '721',
      '0',
      '1.5',
    ]) {
      await type(invalid);
      expect(apply().disabled).toBe(true);
    }

    await type('15');
    expect(apply().disabled).toBe(false);
    await type('720');
    expect(apply().disabled).toBe(false);

    await type('90');
    apply().click();
    await settleClosed();
    await settle();
    expect(chosen).toEqual([
      { type: 'fixed_duration', duration_min: 90 },
    ]);
  });

  it('starts at the current choice: a duration that is not 1, 2 or 3 h shows as Custom', async () => {
    const { fixture } = setup({ type: 'fixed_duration', duration_min: 45 });
    await open(fixture);
    expect(radio('For …').getAttribute('aria-checked')).toBe('true');
    expect(radio('Custom').getAttribute('aria-checked')).toBe('true');
    expect(customInput()?.value).toBe('45');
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

  it('accepts whole minutes from 15 to 720', () => {
    expect(isValidDuration(15)).toBe(true);
    expect(isValidDuration(720)).toBe(true);
    expect(isValidDuration(14)).toBe(false);
    expect(isValidDuration(721)).toBe(false);
    expect(isValidDuration(null)).toBe(false);
  });
});
