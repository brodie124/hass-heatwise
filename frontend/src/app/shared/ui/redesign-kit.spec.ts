import { readFileSync } from 'node:fs';
import { ApplicationRef, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NavigationService } from '../../core/navigation/navigation.service';
import { ActionSheetService } from './action-sheet/action-sheet.service';
import { BottomSheetService } from './bottom-sheet/bottom-sheet.service';
import { SheetHeaderComponent } from './bottom-sheet/sheet-header.component';
import { ButtonComponent } from './button/button.component';
import { IconButtonComponent } from './button/icon-button.component';
import { ChipComponent } from './chip/chip.component';
import { DayChipComponent } from './day-chip/day-chip.component';
import { HumidityComponent } from './humidity/humidity.component';
import { LargeTitleComponent } from './large-title/large-title.component';
import { ListGroupComponent } from './list-group/list-group.component';
import { ListRowComponent } from './list-row/list-row.component';
import { NavBarComponent } from './nav-bar/nav-bar.component';
import { OverlayHistoryService } from './overlay/overlay-history.service';
import { PendingDotComponent } from './pending-dot/pending-dot.component';
import { PopoverMenuComponent, PopoverMenuItem } from './popover-menu/popover-menu.component';
import { SegmentedControlComponent } from './segmented-control/segmented-control.component';
import { ToggleComponent } from './toggle/toggle.component';
import { ToastHostComponent } from './toast/toast-host.component';
import { ToastService } from './toast/toast.service';

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

function render<T extends object>(component: new () => T, inputs: Record<string, unknown> = {}) {
  const fixture = TestBed.createComponent(component);
  for (const [
    key,
    value,
  ] of Object.entries(inputs))
    fixture.componentRef.setInput(key, value);

  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('redesign kit: hw-nav-bar', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [
    provideRouter([]),
  ] }));

  it('shows a back chevron with the previous title as a real link and a Save action that follows its enabled state', () => {
    const { fixture, root } = render(NavBarComponent, {
      backLabel: 'Home',
      backTo: '/',
      actionLabel: 'Save',
      actionDisabled: true,
    });
    const back = root.querySelector('a.back') as HTMLAnchorElement;
    expect(back.textContent).toContain('Home');
    expect(back.getAttribute('aria-label')).toBe('Back to Home');
    expect(back.querySelector('hw-icon')).not.toBeNull();
    const save = root.querySelector('button.action') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fixture.componentRef.setInput('actionDisabled', false);
    fixture.detectChanges();
    expect(save.disabled).toBe(false);
    const saved = vi.fn();
    fixture.componentInstance.action.subscribe(saved);
    save.click();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('renders the back control as a button that emits `back` when there is no route', () => {
    const { fixture, root } = render(NavBarComponent, { backLabel: 'Room' });
    const back = root.querySelector('button.back') as HTMLButtonElement;
    const goBack = vi.fn();
    fixture.componentInstance.back.subscribe(goBack);
    back.click();
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(root.querySelector('button.action')).toBeNull();
  });

  it('NAV-07: a plain click on the back link goes to the parent through NavigationService, a modified click does not', () => {
    const goBackAsync = vi.fn(() => Promise.resolve());
    TestBed.overrideProvider(NavigationService, { useValue: { goBackAsync } });
    const { root } = render(NavBarComponent, { backLabel: 'Home', backTo: '/' });
    const back = root.querySelector('a.back') as HTMLAnchorElement;
    expect(back.getAttribute('href')).toContain('/');
    expect(back.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false);
    expect(goBackAsync).toHaveBeenCalledWith('/');
    goBackAsync.mockClear();
    back.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(goBackAsync).not.toHaveBeenCalled();
  });
});

describe('redesign kit: hw-large-title', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [
    provideRouter([]),
  ] }));

  it('is a level-one heading with a settings link, named "Settings, 1 alert" when there is an alert', () => {
    const { fixture, root } = render(LargeTitleComponent, { title: 'Heatwise', settingsTo: '/settings' });
    expect(root.querySelector('h1')?.textContent).toContain('Heatwise');
    const link = root.querySelector('a.settings') as HTMLAnchorElement;
    expect(link.getAttribute('aria-label')).toBe('Settings');
    expect(root.querySelector('.alert-dot')).toBeNull();
    fixture.componentRef.setInput('alert', true);
    fixture.detectChanges();
    expect(link.getAttribute('aria-label')).toBe('Settings, 1 alert');
    expect(root.querySelector('.alert-dot')).not.toBeNull();
  });
});

describe('redesign kit: hw-segmented-control variants', () => {
  it('has primary and secondary variants, a caption and a caption action', () => {
    const { fixture, root } = render(SegmentedControlComponent, {
      options: [
        { value: 'weekdays', label: 'Weekdays', detail: 'Mon–Fri' },
        { value: 'weekend', label: 'Weekend', detail: 'Sat–Sun' },
      ],
      value: 'weekdays',
      variant: 'secondary',
      label: 'Repeat',
      caption: 'Set manually',
      captionAction: 'Use automatic',
    });
    expect(root.querySelector('.group.secondary')).not.toBeNull();
    expect(root.querySelector('.segment.selected')?.textContent).toContain('Weekdays');
    expect(root.querySelector('.segment.selected .detail')?.textContent).toBe('Mon–Fri');
    expect(root.querySelector('.caption-text')?.textContent).toBe('Set manually');
    const used = vi.fn();
    fixture.componentInstance.captionActionClick.subscribe(used);
    (root.querySelector('.caption-action') as HTMLButtonElement).click();
    expect(used).toHaveBeenCalledTimes(1);
  });

  it('is the primary variant by default (no secondary class)', () => {
    const { root } = render(SegmentedControlComponent, { options: [
      { value: 'a', label: 'Home' },
    ], value: 'a' });
    expect(root.querySelector('.group.secondary')).toBeNull();
    expect(root.querySelector('.caption')).toBeNull();
  });
});

describe('redesign kit: hw-list-group and hw-list-row kinds', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [
    provideRouter([]),
  ] }));

  @Component({
    imports: [
      ListGroupComponent,
      ListRowComponent,
      ToggleComponent,
    ],
    template: `
      <hw-list-group
        header="Heating"
        footer="Heating is off outside these times."
      >
        <hw-list-row
          text="Schedule"
          value="Each day"
          routerLink="/schedule"
        />
        <hw-list-row
          kind="menu"
          text="Repeat"
          value="Weekdays"
          [interactive]="true"
        />
        <hw-list-row
          kind="action"
          text="Add heating period"
          [interactive]="true"
        />
        <hw-list-row
          kind="destructive"
          text="Delete period"
          [interactive]="true"
        />
        <hw-list-row
          text="07:30 – 22:00"
          secondary="14 h 30 min"
          leadingDot="#E8896C"
          routerLink="/period"
        />
        <hw-toggle [row]="true">Only when someone’s home</hw-toggle>
      </hw-list-group>
    `,
  })
  class GroupHostComponent {}

  it('renders header, footer and every row type with real links, buttons and a switch', () => {
    const fixture = TestBed.createComponent(GroupHostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('h2.header')?.textContent).toContain('Heating');
    expect(root.querySelector('.footer')?.textContent).toContain('outside these times');
    expect(root.querySelectorAll('a.row').length).toBe(2);
    const rows = Array.from(root.querySelectorAll('hw-list-row'));
    // menu row: value plus the up/down chevron
    expect(rows[1].querySelector('.value')?.textContent).toBe('Weekdays');
    expect(rows[1].querySelector('hw-icon')).not.toBeNull();
    expect(rows[2].querySelector('.row.kind-action')).not.toBeNull();
    expect(rows[2].querySelector('hw-icon')).toBeNull();
    expect(rows[3].querySelector('.row.kind-destructive')).not.toBeNull();
    // two-line row with a band dot
    expect(rows[4].querySelector('.secondary')?.textContent).toBe('14 h 30 min');
    expect(rows[4].querySelector('.band')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('hw-toggle.row button[role="switch"]')).not.toBeNull();
  });
});

describe('redesign kit: hw-toggle (switch)', () => {
  @Component({
    imports: [
      ToggleComponent,
    ],
    template: '<hw-toggle [row]="true" [(checked)]="on">Only when someone’s home</hw-toggle>',
  })
  class SwitchHostComponent {
    public readonly on = signal(false);
  }

  it('is a switch whose whole row is the control: clicking the label text toggles it', () => {
    const fixture = TestBed.createComponent(SwitchHostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = root.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('role')).toBe('switch');
    expect(button.getAttribute('aria-checked')).toBe('false');
    (root.querySelector('.text') as HTMLElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.on()).toBe(true);
    expect(button.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.knob')).not.toBeNull();
  });
});

describe('redesign kit: chips, pending dot, humidity, day chip, buttons', () => {
  it('chip: manual tone is the amber chip, neutral is the presence chip', () => {
    const manual = render(ChipComponent, { tone: 'manual', icon: 'hand' });
    expect(manual.root.querySelector('.chip')?.getAttribute('data-tone')).toBe('manual');
    expect(manual.root.querySelector('hw-icon')).not.toBeNull();
    const neutral = render(ChipComponent, { icon: 'house' });
    expect(neutral.root.querySelector('.chip')?.getAttribute('data-tone')).toBe('neutral');
  });

  it('pending dot is decorative and animates only without reduced motion', () => {
    const { root } = render(PendingDotComponent);
    expect(root.querySelector('.dot')?.getAttribute('aria-hidden')).toBe('true');
    const less = readLess('pending-dot/pending-dot.component.less');
    expect(less).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.dot\s*\{\s*animation:/);
  });

  it('humidity: droplet plus value, screen-reader name "48 percent humidity"', () => {
    const { root } = render(HumidityComponent, { value: 48 });
    const readout = root.querySelector('[role="img"]') as HTMLElement;
    expect(readout.getAttribute('aria-label')).toBe('48 percent humidity');
    expect(readout.textContent).toContain('48%');
    expect(readout.textContent).not.toContain('humidity');
  });

  it('day chip: letter, full-day name, today marker and selection state', () => {
    const { fixture, root } = render(DayChipComponent, { letter: 'M', day: 'Monday', today: true, selected: false });
    const button = root.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Monday, today');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('.dot.on')).not.toBeNull();
    fixture.componentRef.setInput('selected', true);
    fixture.detectChanges();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.classList.contains('selected')).toBe(true);
  });

  it('round icon button: size and variant classes, still labelled', () => {
    const { root } = render(IconButtonComponent, { icon: 'plus', label: 'Warmer', variant: 'raised', size: 'lg' });
    const button = root.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Warmer');
    expect(button.classList.contains('variant-raised')).toBe(true);
    expect(button.classList.contains('size-lg')).toBe(true);
  });

  it('secondary full-width button has a heating variant', () => {
    const { root } = render(ButtonComponent, { variant: 'secondary', heating: true, fullWidth: true, icon: 'chevron-up-double' });
    expect(root.querySelector('button')?.classList.contains('heating')).toBe(true);
    expect(root.querySelector('hw-icon')).not.toBeNull();
  });
});

describe('redesign kit: bottom sheet, action sheet, popover, toast', () => {
  afterEach(async () => {
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  @Component({
    imports: [
      SheetHeaderComponent,
    ],
    template: '<hw-sheet-header heading="Edit period" [done]="true" cancelLabel="Cancel" />',
  })
  class DoneSheetComponent {}

  it('bottom sheet: centred title, Done closes it, and a tap on the scrim closes it too', async () => {
    const sheets = TestBed.inject(BottomSheetService);
    let ref = sheets.open(DoneSheetComponent);
    await settle();
    expect(document.querySelector('.hw-sheet-pane')).not.toBeNull();
    expect(document.querySelector('hw-sheet-header .centred')?.textContent).toContain('Edit period');
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('hw-sheet-header .text-button'));
    expect(buttons.map(button => button.textContent?.trim())).toEqual([
      'Cancel',
      'Done',
    ]);
    let closed = sheets.closedAsync(ref);
    buttons[1].click();
    await closed;
    await settle();
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();

    ref = sheets.open(DoneSheetComponent);
    await settle();
    closed = sheets.closedAsync(ref);
    (document.querySelector('.cdk-overlay-backdrop') as HTMLElement).click();
    await closed;
    await settle();
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('action sheet: title, check on the current item, values, returns the choice; Cancel and scrim return undefined', async () => {
    const service = TestBed.inject(ActionSheetService);
    const options = {
      title: 'Keep this until',
      current: 'hour',
      items: [
        { value: 'next', label: 'Next schedule change' },
        { value: 'hour', label: 'For 1 hour', detail: 'until 14:00' },
        { value: null, label: 'I change it' },
      ],
    };
    let pending = service.chooseAsync(options);
    await settle();
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('hw-action-sheet .items .item'));
    expect(document.querySelector('hw-action-sheet .title')?.textContent).toContain('Keep this until');
    expect(items.map(item => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(items[1].querySelector('hw-icon')).not.toBeNull();
    expect(items[0].querySelector('hw-icon')).toBeNull();
    expect(items[1].querySelector('.detail')?.textContent).toBe('until 14:00');
    items[2].click();
    expect(await pending).toEqual({ value: null });
    await settle();

    pending = service.chooseAsync(options);
    await settle();
    (document.querySelector('hw-action-sheet .cancel') as HTMLButtonElement).click();
    expect(await pending).toBeUndefined();
    await settle();

    pending = service.chooseAsync(options);
    await settle();
    (document.querySelector('.cdk-overlay-backdrop') as HTMLElement).click();
    expect(await pending).toBeUndefined();
  });

  @Component({
    imports: [
      PopoverMenuComponent,
    ],
    template: `
      <button
        #anchor
        type="button"
      >
        Repeat
      </button>
      <hw-popover-menu
        [origin]="anchor"
        [items]="items"
        current="week"
        label="Repeat"
        [(open)]="open"
        (chosen)="picked = $event"
      />
    `,
  })
  class PopoverHostComponent {
    public readonly items: PopoverMenuItem[] = [
      { value: 'day', label: 'Same every day', detail: 'One schedule' },
      { value: 'week', label: 'Weekdays & weekend', detail: 'Two schedules' },
    ];

    public readonly open = signal(false);
    public picked: unknown = null;
  }

  it('popover menu: anchored menu with item and sub-line, current checked, choosing closes it, scrim closes it', async () => {
    const fixture = TestBed.createComponent(PopoverHostComponent);
    fixture.detectChanges();
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const menu = document.querySelector('.hw-popover [role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.getAttribute('aria-label')).toBe('Repeat');
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    expect(items.map(item => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
    ]);
    expect(items[0].querySelector('.detail')?.textContent).toBe('One schedule');
    items[0].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.picked).toBe('day');
    expect(fixture.componentInstance.open()).toBe(false);
    await settle();
    expect(document.querySelector('.hw-popover [role="menu"]')).toBeNull();

    fixture.componentInstance.open.set(true);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    expect(document.querySelector('.hw-popover [role="menu"]')).not.toBeNull();
    (document.querySelector('.hw-popover-backdrop') as HTMLElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.open()).toBe(false);
  });

  it('toast: message left, Undo right; auto-hides after the configured time and runs Undo once', () => {
    vi.useFakeTimers();
    try {
      const fixture = TestBed.createComponent(ToastHostComponent);
      fixture.detectChanges();
      const service = TestBed.inject(ToastService);
      const undo = vi.fn();
      service.show({ message: 'Heating off', action: { label: 'Undo', handler: undo }, durationMs: 8000 });
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('.toast .message')?.textContent).toBe('Heating off');
      expect(root.querySelector('.toast button.action')?.textContent).toContain('Undo');
      vi.advanceTimersByTime(7000);
      fixture.detectChanges();
      expect(root.querySelectorAll('.toast').length).toBe(1);
      vi.advanceTimersByTime(1500);
      fixture.detectChanges();
      expect(root.querySelectorAll('.toast').length).toBe(0);
      expect(undo).not.toHaveBeenCalled();

      service.show({ message: 'Period deleted', action: { label: 'Undo', handler: undo }, durationMs: 5000 });
      fixture.detectChanges();
      (root.querySelector('.toast button.action') as HTMLButtonElement).click();
      expect(undo).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

function readLess(path: string): string {
  return readFileSync(`src/app/shared/ui/${path}`, 'utf8');
}
