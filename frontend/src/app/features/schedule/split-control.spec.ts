import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ScheduleBlock } from '../../core/api/models/config';
import { BoundaryStripComponent } from './boundary-strip/boundary-strip.component';
import { daySplitPoints, nearestPoint, splitBlock, splitPoints, stepPoint } from './model/day-ops';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';
import { MAX_BLOCKS_PER_DAY } from './model/time';

const DAY: ScheduleBlock[] = [
  { start: '00:00', target: 17 },
  { start: '06:30', target: 21 },
  { start: '08:00', target: 'off' },
  { start: '17:00', target: 21 },
];

function fullDay(count: number): ScheduleBlock[] {
  // 24 blocks of one hour, alternating targets.
  return Array.from({ length: count }, (_unused, i) => ({
    start: `${String(i).padStart(2, '0')}:00`,
    target: i % 2 === 0 ? 17 : 21,
  }));
}

@Component({
  imports: [
    BoundaryStripComponent,
  ],
  template: `
    <hw-boundary-strip
      [blocks]="blocks()"
      [min]="5"
      [max]="25"
      [editable]="true"
      (addRequested)="added.push($event)"
    />
  `,
})
class HostComponent {
  public readonly blocks = signal<ScheduleBlock[]>(DAY);
  public readonly added: number[] = [];
}

function setup() {
  TestBed.configureTestingModule({ providers: [
    { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
  ] });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const strip = (fixture.nativeElement as HTMLElement).querySelector('hw-boundary-strip') as HTMLElement;
  // jsdom has no layout: the 1440-minute day is 1440 px wide, so 1 px = 1 minute.
  (strip.querySelector('.track') as HTMLElement).getBoundingClientRect = () => ({
    left: 0,
    width: 1440,
    top: 0,
    height: 64,
    right: 1440,
    bottom: 64,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const zone = () => strip.querySelector('.add-zone') as HTMLButtonElement;
  const text = () => zone().querySelector('.split-text')?.textContent?.trim();
  const marker = () => strip.querySelector<HTMLElement>('.split-marker');
  const readout = () => strip.querySelector<HTMLElement>('.readout');
  const announced = () => strip.querySelector('[role="status"]')?.textContent?.trim();
  const pointer = (type: string, clientX: number): void => {
    zone().dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  };
  const press = (key: string): void => {
    zone().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  };
  return { fixture, host: fixture.componentInstance, strip, zone, text, marker, readout, announced, pointer, press };
}

describe('FR-518 / IR-16 / IR-22 split points of a day (09 SCH-1, SCH-3, SCH-4)', () => {
  it('lists every grid time that can take a boundary: not an existing boundary, not the ends', () => {
    const points = daySplitPoints(DAY);
    expect(points[0]).toBe(15);
    expect(points[points.length - 1]).toBe(1425);
    expect(points).not.toContain(0);
    expect(points).not.toContain(390);
    expect(points).not.toContain(480);
    expect(points).not.toContain(1020);
    expect(points).toContain(375);
    expect(points).toContain(405);
    expect(points.every(point => point % 15 === 0)).toBe(true);
  });

  it('finds the nearest point (the earlier one on a tie) and steps over a boundary', () => {
    const points = daySplitPoints(DAY);
    expect(nearestPoint(points, 392)).toBe(405);
    expect(nearestPoint(points, 388)).toBe(375);
    expect(nearestPoint([], 100)).toBeNull();
    expect(stepPoint(points, 375, 1)).toBe(405);
    expect(stepPoint(points, 405, -1)).toBe(375);
    expect(stepPoint(points, 1425, 1)).toBe(1425);
    expect(stepPoint(points, 15, -1)).toBe(15);
    expect(stepPoint([], 15, 1)).toBeNull();
  });

  it('offers no split once a day has 24 blocks, so the editor cannot build an SCH-1 violation', () => {
    const twentyThree = fullDay(MAX_BLOCKS_PER_DAY - 1);
    const split = splitBlock(twentyThree, 0, 30);
    expect(split).toHaveLength(MAX_BLOCKS_PER_DAY);
    expect(daySplitPoints(split)).toEqual([]);
    expect(splitPoints(split, 0)).toEqual([]);
    expect(splitBlock(split, 1, 90)).toBe(split);
  });
});

describe('FR-518 / IR-16 split control names the time and marks it on the strip (issue 4)', () => {
  it('is named "Split at HH:MM" from the start, defaulting to noon', () => {
    const { text, zone, marker } = setup();
    expect(text()).toBe('Split at 12:00');
    expect(zone().disabled).toBe(false);
    expect(marker()).toBeNull();
  });

  it('follows the pointer, snapped to the grid, with the marker at exactly the named time', () => {
    const { text, marker, readout, pointer } = setup();

    pointer('pointermove', 872);

    // 872 snaps to 870 = 14:30.
    expect(text()).toBe('Split at 14:30');
    expect(parseFloat(marker()?.style.left ?? '')).toBeCloseTo((870 / 1440) * 100, 3);
    expect(readout()?.textContent?.trim()).toBe('Split at 14:30');
    expect(readout()?.classList.contains('split')).toBe(true);
  });

  it('snaps to a time that can take a boundary: never onto an existing one', () => {
    const { text, pointer } = setup();
    // 391 snaps onto the 06:30 boundary; 06:15 and 06:45 tie, the earlier one wins.
    pointer('pointermove', 391);
    expect(text()).toBe('Split at 06:15');
  });

  it('hides the marker when the pointer leaves, and keeps the last time in the name', () => {
    const { text, marker, pointer } = setup();
    pointer('pointermove', 600);
    expect(marker()).not.toBeNull();

    pointer('pointerleave', 600);

    expect(marker()).toBeNull();
    expect(text()).toBe('Split at 10:00');
  });

  it('adds the boundary at the time the marker showed when it is clicked', () => {
    const { host, pointer } = setup();
    pointer('pointermove', 872);
    pointer('click', 872);
    expect(host.added).toEqual([
      870,
    ]);
  });

  it('shifts the time label by its own percentage so it never clips at the ends of the strip', () => {
    const { readout, pointer } = setup();
    pointer('pointermove', 5);
    expectShift(readout(), 15);

    pointer('pointermove', 1440);
    expectShift(readout(), 1425);
  });
});

describe('IR-21 / IR-22 split control: keyboard and screen reader path', () => {
  it('moves the time one grid step with the arrow keys and announces it, showing the marker', () => {
    const { text, marker, announced, press } = setup();

    press('ArrowRight');
    expect(text()).toBe('Split at 12:15');
    expect(announced()).toBe('Split at 12:15');
    expect(marker()).not.toBeNull();

    press('ArrowLeft');
    press('ArrowLeft');
    expect(text()).toBe('Split at 11:45');
    expect(announced()).toBe('Split at 11:45');
  });

  it('steps over an existing boundary, and jumps with Page Up/Down and Home/End', () => {
    const { text, press, pointer } = setup();
    pointer('pointermove', 375);
    pointer('pointerleave', 375);
    press('ArrowRight');
    expect(text()).toBe('Split at 06:45');

    press('PageUp');
    expect(text()).toBe('Split at 07:45');
    press('PageDown');
    expect(text()).toBe('Split at 06:45');
    press('Home');
    expect(text()).toBe('Split at 00:15');
    press('End');
    expect(text()).toBe('Split at 23:45');
    press('ArrowRight');
    expect(text()).toBe('Split at 23:45');
  });

  it('adds at the chosen time with Enter, and tells the screen reader the boundary was added', () => {
    const { host, zone, announced, press, fixture } = setup();
    press('ArrowRight');
    press('Enter');
    // The browser turns Enter on a button into a click without coordinates.
    zone().click();
    fixture.detectChanges();

    expect(host.added).toEqual([
      735,
    ]);
    expect(announced()).toBe('Boundary added at 12:15');
  });

  it('adds where the pointer is when an unfinished key press was followed by a pointer click', () => {
    const { host, pointer, press } = setup();
    press('Enter');
    pointer('pointermove', 872);
    pointer('click', 872);
    expect(host.added).toEqual([
      870,
    ]);
  });

  it('describes how to use it and ignores other keys', () => {
    const { zone, strip, text, press } = setup();
    const hint = strip.querySelector(`#${zone().getAttribute('aria-describedby')}`);
    expect(hint?.textContent).toContain('arrow keys');

    press('a');
    expect(text()).toBe('Split at 12:00');
  });

  it('is disabled and says why when the day already has 24 blocks (SCH-1)', () => {
    const { host, zone, text, fixture } = setup();
    host.blocks.set(fullDay(MAX_BLOCKS_PER_DAY));
    fixture.detectChanges();

    expect(zone().disabled).toBe(true);
    expect(text()).toBe('A day can have at most 24 blocks.');
  });

  it('keeps working after a boundary was added: the new boundary is no longer a split point', () => {
    const { host, text, press, pointer, fixture } = setup();
    pointer('pointermove', 720);
    pointer('click', 720);
    host.blocks.set([
      ...DAY.slice(0, 3),
      { start: '12:00', target: 'off' },
      DAY[3],
    ]);
    fixture.detectChanges();

    expect(text()).not.toBe('Split at 12:00');
    press('ArrowRight');
    expect(text()).toBe('Split at 12:15');
  });
});

function expectShift(label: HTMLElement | null | undefined, minutes: number): void {
  const percent = (minutes / 1440) * 100;
  expect(Number.parseFloat(label?.style.left ?? '')).toBeCloseTo(percent, 3);
  const shift = /translateX\(-([\d.]+)%\)/.exec(label?.style.transform ?? '');
  expect(Number.parseFloat(shift?.[1] ?? '')).toBeCloseTo(percent, 3);
}
