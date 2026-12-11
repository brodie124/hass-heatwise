import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BarEdgeMove, DayBarComponent } from './day-bar/day-bar.component';
import { Period } from './model/periods';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';
import { PeriodListComponent } from './period-list/period-list.component';

const MORNING: Period = { start: 450, end: 1320, target: 21.5, respectPresence: true };

@Component({
  imports: [
    DayBarComponent,
  ],
  template: `
    <hw-day-bar
      [periods]="periods()"
      [selectedIndex]="selected()"
      [nowMinutes]="now()"
      [editable]="editable()"
      (periodToggled)="toggled.push($event)"
      (gapTapped)="gaps.push($event)"
      (edgeDragStarted)="events.push('start')"
      (edgeMoved)="moves.push($event)"
      (edgeDragEnded)="events.push('end')"
      (edgeNudged)="nudges.push($event)"
    />
  `,
})
class BarHostComponent {
  public readonly periods = signal<readonly Period[]>([
    MORNING,
  ]);
  public readonly selected = signal<number | null>(null);
  public readonly now = signal<number | null>(null);
  public readonly editable = signal(true);
  public readonly toggled: number[] = [];
  public readonly gaps: number[] = [];
  public readonly moves: BarEdgeMove[] = [];
  public readonly nudges: BarEdgeMove[] = [];
  public readonly events: string[] = [];
}

describe('24-hour bar', () => {
  let fixture: ComponentFixture<BarHostComponent>;
  let root: HTMLElement;
  let host: BarHostComponent;

  function setup(): void {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
    fixture = TestBed.createComponent(BarHostComponent);
    host = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    // jsdom has no layout: a 1440 px wide track makes one pixel one minute.
    (root.querySelector('.track') as HTMLElement).getBoundingClientRect = () =>
      ({ left: 0, right: 1440, width: 1440, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) });
  }

  const segments = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.segment'));
  const gapButtons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.gap'));
  const handles = () => Array.from(root.querySelectorAll<HTMLElement>('[role="slider"]'));
  const pointer = (element: HTMLElement, type: string, clientX = 0) =>
    element.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true }));

  beforeEach(setup);

  it('draws a band-coloured segment per period, gaps as buttons, and the axis 00 06 12 18 24', () => {
    expect(segments()).toHaveLength(1);
    expect(segments()[0].style.background).toContain('--hw-band-comfort');
    expect(segments()[0].getAttribute('aria-label')).toBe('07:30 to 22:00, 21.5 degrees. Adjust on the bar');
    expect(gapButtons().map(gap => gap.getAttribute('aria-label'))).toEqual([
      'Off 00:00 to 07:30. Add heating here',
      'Off 22:00 to 24:00. Add heating here',
    ]);
    expect(Array.from(root.querySelectorAll('.axis span')).map(tick => tick.textContent)).toEqual([
      '00',
      '06',
      '12',
      '18',
      '24',
    ]);
  });

  it('tapping a period reports it; it is a toggle button', () => {
    segments()[0].click();
    expect(host.toggled).toEqual([
      0,
    ]);
    host.selected.set(0);
    fixture.detectChanges();
    expect(segments()[0].getAttribute('aria-pressed')).toBe('true');
  });

  it('shows two slider handles only for the selected period, with minutes and a time value text', () => {
    expect(handles()).toHaveLength(0);
    host.selected.set(0);
    fixture.detectChanges();
    expect(handles().map(handle => handle.getAttribute('aria-label'))).toEqual([
      'Start time',
      'End time',
    ]);
    expect(handles().map(handle => handle.getAttribute('aria-valuenow'))).toEqual([
      '450',
      '1320',
    ]);
    expect(handles().map(handle => handle.getAttribute('aria-valuetext'))).toEqual([
      '07:30',
      '22:00',
    ]);
  });

  it('moves a handle with the arrow keys in 15-minute steps, one nudge per press', () => {
    host.selected.set(0);
    fixture.detectChanges();
    const [
      start,
      end,
    ] = handles();
    start.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    end.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    end.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
    expect(host.nudges).toEqual([
      { index: 0, edge: 'start', minutes: 435 },
      { index: 0, edge: 'end', minutes: 1335 },
    ]);
  });

  it('reports a drag as start, moves snapped to 15 minutes, end', () => {
    host.selected.set(0);
    fixture.detectChanges();
    const start = handles()[0];
    pointer(start, 'pointerdown', 450);
    pointer(start, 'pointermove', 400);
    pointer(start, 'pointermove', 407);
    pointer(start, 'pointerup', 407);
    expect(host.events).toEqual([
      'start',
      'end',
    ]);
    expect(host.moves.map(move => move.minutes)).toEqual([
      405,
      405,
    ]);
    expect(host.moves[0]).toEqual({ index: 0, edge: 'start', minutes: 405 });
  });

  it('ignores moves without a pointer-down', () => {
    host.selected.set(0);
    fixture.detectChanges();
    pointer(handles()[0], 'pointermove', 300);
    expect(host.moves).toEqual([]);
  });

  it('reports the tapped minute of a gap, and the middle of the gap for a keyboard activation', () => {
    gapButtons()[1].dispatchEvent(new MouseEvent('click', { clientX: 1380, detail: 1, bubbles: true }));
    gapButtons()[0].click();
    expect(host.gaps).toEqual([
      1380,
      225,
    ]);
  });

  it('shows the now line only when given a time', () => {
    expect(root.querySelector('.now')).toBeNull();
    host.now.set(794);
    fixture.detectChanges();
    expect((root.querySelector('.now') as HTMLElement).style.left).toContain('55.1');
  });

  it('is inert when not editable: disabled segments and gaps, no handles', () => {
    host.selected.set(0);
    host.editable.set(false);
    fixture.detectChanges();
    expect(segments()[0].disabled).toBe(true);
    expect(gapButtons().every(gap => gap.disabled)).toBe(true);
    expect(handles()).toHaveLength(0);
  });
});

@Component({
  imports: [
    PeriodListComponent,
  ],
  template: `
    <hw-period-list
      [periods]="periods()"
      [interactive]="interactive()"
      (periodSelected)="selected.push($event)"
    />
  `,
})
class ListHostComponent {
  public readonly periods = signal<readonly Period[]>([
    { start: 450, end: 1320, target: 21.5, respectPresence: true },
    { start: 1380, end: 1410, target: 19, respectPresence: false },
  ]);
  public readonly interactive = signal(true);
  public readonly selected: number[] = [];
}

describe('periods list rows', () => {
  let fixture: ComponentFixture<ListHostComponent>;
  let root: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
    fixture = TestBed.createComponent(ListHostComponent);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  const rows = () => Array.from(root.querySelectorAll<HTMLElement>('.row'));

  it('shows range, duration, "When home" for presence periods only, the temperature and a band dot', () => {
    expect(rows()).toHaveLength(2);
    expect(rows()[0].querySelector('.range')?.textContent).toBe('07:30 – 22:00');
    expect(rows()[0].querySelector('.sub')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('14 h 30 min When home');
    expect(rows()[0].querySelector('.temperature')?.textContent).toBe('21.5°');
    expect((rows()[0].querySelector('.band') as HTMLElement).style.background).toContain('--hw-band-comfort');
    expect(rows()[1].querySelector('.sub')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('30 min');
    expect(rows()[1].querySelector('.temperature')?.textContent).toBe('19.0°');
    expect((rows()[1].querySelector('.band') as HTMLElement).style.background).toContain('--hw-band-comfort');
  });

  it('is a named button that reports the row index', () => {
    // no aria-label: the name is the visible text (WCAG 2.5.3)
    expect(rows()[0].getAttribute('aria-label')).toBeNull();
    expect(rows()[0].textContent?.replace(/\s+/g, ' ').trim()).toContain('07:30 – 22:00');
    rows()[1].click();
    expect(fixture.componentInstance.selected).toEqual([
      1,
    ]);
  });

  it('says "Off all day" for an empty day', () => {
    fixture.componentInstance.periods.set([]);
    fixture.detectChanges();
    expect(root.textContent).toContain('Off all day');
  });

  it('renders plain rows (no buttons) when read-only', () => {
    fixture.componentInstance.interactive.set(false);
    fixture.detectChanges();
    expect(root.querySelectorAll('button')).toHaveLength(0);
    expect(rows()).toHaveLength(2);
  });
});
