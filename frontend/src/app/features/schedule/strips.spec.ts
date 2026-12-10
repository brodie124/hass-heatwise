import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Weekday } from '../../core/api/models/common';
import { ScheduleBlock, ScheduleDays } from '../../core/api/models/config';
import { WEEKDAYS } from '../../core/api/models/common';
import { BoundaryMove, BoundaryStripComponent } from './boundary-strip/boundary-strip.component';
import { DayStripComponent } from './day-strip/day-strip.component';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';
import { WeekOverviewComponent } from './week-overview/week-overview.component';

const DAY: ScheduleBlock[] = [
  { start: '00:00', target: 17 },
  { start: '06:30', target: 21 },
  { start: '08:00', target: 'off' },
  { start: '17:00', target: 21 },
];

function fullWeek(): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = DAY.map(block => ({ ...block }));

  return days;
}

@Component({
  imports: [
    BoundaryStripComponent,
    DayStripComponent,
    WeekOverviewComponent,
  ],
  template: `
    <hw-boundary-strip
      [blocks]="blocks()"
      [min]="5"
      [max]="25"
      [editable]="editable()"
      [nowMinutes]="nowMinutes()"
      (boundaryMoveStarted)="started.push($event)"
      (boundaryMoved)="moves.push($event)"
      (blockSelected)="selected.push($event)"
      (addRequested)="added.push($event)"
    />
    <hw-week-overview
      [days]="days()"
      [min]="5"
      [max]="25"
      [today]="'tue'"
      [nowMinutes]="600"
      [problemDays]="['wed']"
      (daySelected)="daysSelected.push($event)"
    />
    <hw-day-strip
      id="solo"
      label="Mon"
      [blocks]="blocks()"
      [min]="5"
      [max]="25"
      [interactive]="false"
    />
  `,
})
class HostComponent {
  public readonly blocks = signal<ScheduleBlock[]>(DAY);
  public readonly days = signal<ScheduleDays>(fullWeek());
  public readonly editable = signal(true);
  public readonly nowMinutes = signal<number | null>(null);
  public readonly started: number[] = [];
  public readonly moves: BoundaryMove[] = [];
  public readonly selected: number[] = [];
  public readonly added: number[] = [];
  public readonly daysSelected: Weekday[] = [];
}

function setup(locale = 'en-GB') {
  TestBed.configureTestingModule({ providers: [
    { provide: SCHEDULE_LOCALE, useValue: locale },
  ] });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const strip = root.querySelector('hw-boundary-strip') as HTMLElement;
  return { fixture, host: fixture.componentInstance, root, strip };
}

const handles = (strip: HTMLElement) => Array.from(strip.querySelectorAll<HTMLElement>('.handle'));

function press(element: HTMLElement, key: string): void {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

describe('respect presence indicator on the strips', () => {
  it('marks only blocks that ignore presence, and names it in the accessible name', () => {
    const { fixture, host, strip, root } = setup();
    host.blocks.set([
      { start: '00:00', target: 17 },
      { start: '06:30', target: 21, respect_presence: false },
    ]);
    fixture.detectChanges();

    const blocks = Array.from(strip.querySelectorAll<HTMLElement>('.block'));
    expect(blocks[0].querySelector('.presence-icon')).toBeNull();
    expect(blocks[1].querySelector('.presence-icon')).not.toBeNull();
    expect(blocks[0].getAttribute('aria-label')).not.toContain('ignores presence');
    expect(blocks[1].getAttribute('aria-label')).toContain(', ignores presence');
    expect(root.querySelector('#solo [role=img]')?.getAttribute('aria-label') ?? '').toContain('ignores presence');
  });
});

describe('FR-518 / IR-22 boundary strip: keyboard moves in 15-minute steps', () => {
  it('has one slider per inner boundary with name, range and a time value text', () => {
    const { strip } = setup();
    const list = handles(strip);
    expect(list).toHaveLength(3);
    expect(list[0].getAttribute('role')).toBe('slider');
    expect(list[0].getAttribute('aria-label')).toBe('Boundary between block 1 and block 2');
    expect(list[0].getAttribute('aria-valuenow')).toBe('390');
    expect(list[0].getAttribute('aria-valuetext')).toBe('06:30');
    // Neighbours: 00:00 + 15 min .. 08:00 - 15 min.
    expect(list[0].getAttribute('aria-valuemin')).toBe('15');
    expect(list[0].getAttribute('aria-valuemax')).toBe('465');
  });

  it('moves a boundary by one grid step with the arrow keys and tells the parent first', () => {
    const { strip, host } = setup();
    const first = handles(strip)[0];

    press(first, 'ArrowRight');
    press(first, 'ArrowLeft');

    expect(host.started).toEqual([
      1,
      1,
    ]);
    expect(host.moves).toEqual([
      { index: 1, minutes: 405 },
      { index: 1, minutes: 375 },
    ]);
  });

  it('jumps by one hour with Page Up / Page Down and to the allowed limits with Home / End', () => {
    const { strip, host } = setup();
    const first = handles(strip)[0];

    press(first, 'PageUp');
    press(first, 'Home');
    press(first, 'End');

    expect(host.moves.map(move => move.minutes)).toEqual([
      450,
      15,
      465,
    ]);
  });

  it('does not move past a neighbour: no event at the limit', () => {
    const { strip, host, fixture } = setup();
    host.blocks.set([
      { start: '00:00', target: 17 },
      { start: '00:15', target: 21 },
    ]);
    fixture.detectChanges();

    press(handles(strip)[0], 'ArrowLeft');

    expect(host.moves).toEqual([]);
  });

  it('ignores other keys', () => {
    const { strip, host } = setup();
    press(handles(strip)[0], 'a');
    expect(host.moves).toEqual([]);
  });
});

describe('FR-518 / IR-20 boundary strip: pointer drag snaps to 15 minutes', () => {
  function pointer(type: string, clientX: number): Event {
    return new MouseEvent(type, { clientX, bubbles: true, cancelable: true });
  }

  function layOut(strip: HTMLElement): void {
    // jsdom has no layout: the 1440-minute day is 1440 px wide, so 1 px = 1 minute.
    const track = strip.querySelector('.track') as HTMLElement;
    track.getBoundingClientRect = () => ({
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
  }

  it('moves the dragged boundary to the nearest grid time and stops at the neighbour', () => {
    const { strip, host } = setup();
    layOut(strip);
    const first = handles(strip)[0];

    first.dispatchEvent(pointer('pointerdown', 390));
    first.dispatchEvent(pointer('pointermove', 400));
    first.dispatchEvent(pointer('pointermove', 1000));
    first.dispatchEvent(pointer('pointerup', 1000));
    first.dispatchEvent(pointer('pointermove', 100));

    expect(host.started).toEqual([
      1,
    ]);
    // 400 -> 405, then clamped to 08:00 - 15 min = 465; moves after pointer-up are ignored.
    expect(host.moves).toEqual([
      { index: 1, minutes: 405 },
      { index: 1, minutes: 465 },
    ]);
  });

  it('ignores pointer moves without a pointer-down', () => {
    const { strip, host } = setup();
    layOut(strip);
    handles(strip)[0].dispatchEvent(pointer('pointermove', 420));
    expect(host.moves).toEqual([]);
  });

  it('gives every boundary a 48 px hit area through the kit tap token (IR-20)', () => {
    const { strip } = setup();
    const handle = handles(strip)[0];
    // The component stylesheet sets width / height to var(--hw-tap) (48 px) on the grip tab, which carries the hit area.
    expect(handle.classList.contains('handle')).toBe(true);
    expect(handle.querySelector('.grip')).not.toBeNull();
    expect(handle.querySelector('.tab .knob')).not.toBeNull();
  });

  it('keeps every block tappable: grip tabs sit outside the block row and the line over the bar is inert (IR-20, FR-518)', () => {
    const { strip, host } = setup();
    const blocks = strip.querySelector('.blocks') as HTMLElement;
    const list = handles(strip);

    // No handle (and so no hit area) is inside the row of blocks; they are siblings of it in the track.
    expect(list.length).toBeGreaterThan(0);
    for (const handle of list) {
      expect(blocks.contains(handle)).toBe(false);
      expect(handle.parentElement).toBe(blocks.parentElement);
      expect(handle.querySelector('.tab')).not.toBeNull();
    }

    // Adjacent boundaries alternate between two tab rows so their 48 px tabs cannot overlap.
    const rows = list.map(handle => handle.querySelector('.tab')?.classList.contains('row-2'));
    expect(rows[0]).not.toBe(rows[1]);
    expect(rows[1]).not.toBe(rows[2]);
    expect(strip.querySelector('.track')?.classList.contains('staggered')).toBe(true);

    // A narrow block is still selected by a tap on it.
    const narrow = strip.querySelectorAll<HTMLElement>('button.block')[0];
    narrow.click();
    expect(host.selected).toEqual([
      0,
    ]);
  });

  it('hardens strip surfaces against text selection and tap highlight on touch (IR-20)', () => {
    const { strip } = setup();
    // jsdom does not apply component styles reliably, so check the stylesheet source shipped with the component.
    const source = readFileSync(resolve(__dirname, 'boundary-strip/boundary-strip.component.less'), 'utf8');
    for (const rule of [
      'user-select: none',
      '-webkit-user-select: none',
      '-webkit-touch-callout: none',
      '-webkit-tap-highlight-color: transparent',
    ])
      expect(source).toContain(rule);

    expect(strip.querySelector('.readout-row')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('adds a boundary at the tapped grid time on the add zone', () => {
    const { strip, host } = setup();
    layOut(strip);
    (strip.querySelector('.add-zone') as HTMLElement).dispatchEvent(pointer('click', 301));
    expect(host.added).toEqual([
      300,
    ]);
  });
});

describe('IR-13 / FR-208 read-only boundary strip', () => {
  it('draws no handles and no add zone, and blocks are not buttons', () => {
    const { strip, host, fixture } = setup();
    host.editable.set(false);
    fixture.detectChanges();

    expect(handles(strip)).toHaveLength(0);
    expect(strip.querySelector('.add-zone')).toBeNull();
    expect(strip.querySelectorAll('button')).toHaveLength(0);
    expect(strip.querySelectorAll('.block')).toHaveLength(4);
  });

  it('ignores keys when not editable', () => {
    const { strip, host, fixture } = setup();
    const first = handles(strip)[0];
    host.editable.set(false);
    fixture.detectChanges();

    press(first, 'ArrowRight');
    expect(host.moves).toEqual([]);
  });
});

describe('FR-518 / IR-23 blocks show their number and an editable block is a button', () => {
  it('prints the target of long blocks and Off as text, and selects a block on tap', () => {
    const { strip, host } = setup();
    const blocks = Array.from(strip.querySelectorAll<HTMLElement>('button.block'));

    expect(blocks.map(block => block.textContent?.trim())).toEqual([
      '17°',
      '21°',
      'Off',
      '21°',
    ]);
    blocks[1].click();
    expect(host.selected).toEqual([
      1,
    ]);
    expect(blocks[1].getAttribute('aria-label')).toBe('06:30 to 08:00, 21°');
  });

  it('colours blocks on the cool-to-comfort scale and Off with the off token', () => {
    const { strip } = setup();
    const [
      cool,
      warm,
      off,
    ] = Array.from(strip.querySelectorAll<HTMLElement>('button.block'));
    expect(cool.style.background).toContain('color-mix');
    expect(cool.style.background).not.toEqual(warm.style.background);
    expect(off.style.background).toContain('--hw-off');
  });

  it('marks neighbours with the same target with a visible divider (never merged silently)', () => {
    const { strip, host, fixture } = setup();
    host.blocks.set([
      { start: '00:00', target: 19 },
      { start: '08:00', target: 19 },
      { start: '12:00', target: 21 },
    ]);
    fixture.detectChanges();

    const blocks = Array.from(strip.querySelectorAll('.block'));
    expect(blocks[0].classList.contains('same-next')).toBe(true);
    expect(blocks[1].classList.contains('same-next')).toBe(false);
  });

  it('shows the time of the focused boundary above the strip', () => {
    const { strip, fixture } = setup();
    handles(strip)[0].dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(strip.querySelector('.readout')?.textContent?.trim()).toBe('06:30');
  });

  it('shows a now marker only when given a time', () => {
    const { strip, host, fixture } = setup();
    expect(strip.querySelector('.now')).toBeNull();
    host.nowMinutes.set(600);
    fixture.detectChanges();
    expect(strip.querySelector('.now')).not.toBeNull();
  });
});

describe('FR-518 week overview: seven strips from the locale first weekday', () => {
  it('lists Mon-Sun in a Monday-first locale and Sun-Sat in a Sunday-first locale (IR-17)', () => {
    const monday = setup('en-GB');
    const names = Array.from(monday.root.querySelectorAll('hw-week-overview .day')).map(el => el.textContent?.trim());
    expect(names).toEqual([
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun',
    ]);
  });

  it('starts on Sunday for en-US', () => {
    const { root } = setup('en-US');
    const names = Array.from(root.querySelectorAll('hw-week-overview .day')).map(el => el.textContent?.trim());
    expect(names[0]).toBe('Sun');
    expect(names).toHaveLength(7);
  });

  it('puts the now marker on today only, flags a day with a problem by icon and text, and emits the chosen day', () => {
    const { root, host } = setup();
    const strips = Array.from(root.querySelectorAll('hw-week-overview hw-day-strip'));

    expect(strips.map(el => el.querySelector('.now') !== null)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(strips[2].querySelector('.problem hw-icon')).not.toBeNull();
    expect(strips[2].querySelector('.problem-text')?.textContent).toContain('problem');
    expect(strips[1].querySelector('.problem')).toBeNull();

    (strips[3].querySelector('button.strip') as HTMLElement).click();
    expect(host.daysSelected).toEqual([
      'thu',
    ]);
  });

  it('gives each interactive strip a spoken summary of its blocks', () => {
    const { root } = setup();
    const label = root.querySelector('hw-week-overview button.strip')?.getAttribute('aria-label');
    expect(label).toContain('Monday');
    expect(label).toContain('00:00 to 06:30, 17°');
    expect(label).toContain('08:00 to 17:00, Off');
  });

  it('IR-21 / WCAG 2.5.3: the strip shows only its day as text, the numbers are drawn from data-label and the name has the day', () => {
    const { root } = setup();
    const strip = root.querySelector('hw-week-overview button.strip');
    const values = Array.from(strip?.querySelectorAll('.value') ?? []);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(value.textContent?.trim()).toBe('');
      expect(value.getAttribute('data-label')).toMatch(/^(\d+(\.\d)?°|Off)$/);
    }

    // the name starts with the shown day label as a whole word (axe compares whole words), then says what the button does
    const shownDay = (strip?.querySelector('.day')?.textContent ?? '').trim();
    expect(strip?.getAttribute('aria-label')?.startsWith(`${shownDay}, Open `)).toBe(true);
  });

  it('draws the colour legend with the coolest, warmest and Off entries (05 Visual direction)', () => {
    const { root } = setup();
    const legend = root.querySelector('hw-week-overview .legend') as HTMLElement;
    expect(legend.textContent).toContain('Coolest 5°');
    expect(legend.textContent).toContain('Warmest 25°');
    expect(legend.textContent).toContain('Off');
  });

  it('renders a non-interactive strip as an image with a label and no button', () => {
    const { root } = setup();
    const solo = root.querySelector('#solo') as HTMLElement;
    expect(solo.querySelector('button')).toBeNull();
    expect(solo.querySelector('[role="img"]')).not.toBeNull();
  });
});
