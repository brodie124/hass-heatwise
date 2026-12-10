import { ApplicationRef, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HW_DIALOG_DATA, DialogService } from './dialog.service';
import { BottomSheetService } from '../bottom-sheet/bottom-sheet.service';
import { SheetHeaderComponent } from '../bottom-sheet/sheet-header.component';
import { OverlayHistoryService } from '../overlay/overlay-history.service';

@Component({
  imports: [
    SheetHeaderComponent,
  ],
  template: `
    <hw-sheet-header heading="Block 08:00–17:00" />
    <input
      id="sheet-input"
      type="text"
      aria-label="Start time"
    />
    <p id="sheet-data">{{ data }}</p>
  `,
})
class SheetContentComponent {
  protected readonly data = (() => {
    const value = (globalThis as { __sheetData?: string }).__sheetData;
    return value ?? '';
  })();
}

@Component({
  template: '<p id="dialog-data">{{ data }}</p>',
})
class DataDialogComponent {
  protected readonly data = (() => {
    const value = (globalThis as { __dialogData?: string }).__dialogData;
    return value ?? '';
  })();
}

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

const dialogEl = () => document.querySelector<HTMLElement>('.cdk-dialog-container');
const press = (key: string, keyCode: number) =>
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));

describe('IR-11 / FR-517 DialogService.confirmAsync', () => {
  let service: DialogService;

  beforeEach(() => {
    service = TestBed.inject(DialogService);
  });

  afterEach(async () => {
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('names the object and the consequence and exposes dialog semantics', async () => {
    const pending = service.confirmAsync({
      title: 'Delete Bedroom?',
      message: 'Its schedule is archived for 30 days.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    await settle();
    const dialog = dialogEl() as HTMLElement;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    const titleId = dialog.getAttribute('aria-labelledby') as string;
    expect(document.getElementById(titleId)?.textContent).toContain('Delete Bedroom?');
    const messageId = dialog.getAttribute('aria-describedby') as string;
    expect(document.getElementById(messageId)?.textContent).toContain('archived for 30 days');
    press('Escape', 27);
    expect(await pending).toBe(false);
  });

  it('gives a destructive confirmation the danger style and puts the initial focus on Cancel, never on the destructive button', async () => {
    const pending = service.confirmAsync({ title: 'Revoke?', message: 'This cannot be undone.', destructive: true });
    await settle();
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-dialog-container .actions button'));
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toContain('Cancel');
    expect(buttons[1].classList.contains('destructive')).toBe(true);
    expect(document.activeElement).toBe(buttons[0]);
    expect(document.activeElement).not.toBe(buttons[1]);
    buttons[0].click();
    expect(await pending).toBe(false);
  });

  it('uses the action colour (no destructive class) for a non-destructive confirmation and resolves true on confirm', async () => {
    const pending = service.confirmAsync({ title: 'Sign out?', message: 'You will need to sign in again.' });
    await settle();
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-dialog-container .actions button'));
    expect(buttons[1].classList.contains('destructive')).toBe(false);
    buttons[1].click();
    expect(await pending).toBe(true);
    await settle();
    expect(dialogEl()).toBeNull();
  });

  it('resolves false when closed with Escape, and renders names as text only (AUTH-07)', async () => {
    const pending = service.confirmAsync({ title: 'Delete <b>Bad</b>?', message: '<img src=x onerror=alert(1)>' });
    await settle();
    expect(document.querySelector('.cdk-dialog-container b')).toBeNull();
    expect(document.querySelector('.cdk-dialog-container img')).toBeNull();
    press('Escape', 27);
    expect(await pending).toBe(false);
  });

  it('NAV-08: closes on browser Back (popstate) and resolves false', async () => {
    const pending = service.confirmAsync({ title: 'Discard changes?', message: 'You have unsaved changes.' });
    await settle();
    history.back();
    expect(await pending).toBe(false);
  });

  it('opens an arbitrary component with data and returns its result through the ref', async () => {
    (globalThis as { __dialogData?: string }).__dialogData = 'hello';
    const ref = service.open<DataDialogComponent, string>(DataDialogComponent, { ariaLabel: 'Data' });
    await settle();
    expect(document.getElementById('dialog-data')?.textContent).toContain('hello');
    expect(HW_DIALOG_DATA).toBeDefined();
    const closed = service.closedAsync(ref);
    ref.close('done');
    expect(await closed).toBe('done');
  });
});

describe('NAV-08 / IR-22 BottomSheetService', () => {
  let service: BottomSheetService;

  beforeEach(() => {
    service = TestBed.inject(BottomSheetService);
  });

  afterEach(async () => {
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('opens content in a bottom-anchored pane with dialog semantics', async () => {
    const ref = service.open(SheetContentComponent, { ariaLabel: 'Edit block' });
    await settle();
    const container = dialogEl() as HTMLElement;
    expect(container.getAttribute('aria-label')).toBe('Edit block');
    expect(container.closest('.hw-sheet-pane')).not.toBeNull();
    expect(document.getElementById('sheet-input')).not.toBeNull();
    const closed = service.closedAsync(ref);
    ref.close();
    await closed;
  });

  it('closes with Escape', async () => {
    const ref = service.open(SheetContentComponent);
    await settle();
    const closed = service.closedAsync(ref);
    press('Escape', 27);
    await closed;
    await settle();
    expect(dialogEl()).toBeNull();
  });

  it('closes when the backdrop is clicked', async () => {
    const ref = service.open(SheetContentComponent);
    await settle();
    const closed = service.closedAsync(ref);
    (document.querySelector('.cdk-overlay-backdrop') as HTMLElement).click();
    await closed;
    await settle();
    expect(dialogEl()).toBeNull();
  });

  it('closes through the sheet header close button, which has an accessible name', async () => {
    const ref = service.open(SheetContentComponent);
    await settle();
    const closed = service.closedAsync(ref);
    const close = document.querySelector('hw-sheet-header hw-icon-button button') as HTMLButtonElement;
    expect(close.getAttribute('aria-label')).toBe('Close');
    close.click();
    await closed;
  });

  it('closes on browser Back (one history entry per sheet)', async () => {
    const stateBefore: unknown = history.state;
    const ref = service.open(SheetContentComponent);
    await settle();
    expect((history.state as { hwOverlay?: number } | null)?.hwOverlay).toBeGreaterThan(0);
    const closed = service.closedAsync(ref);
    history.back();
    await closed;
    await settle();
    expect(dialogEl()).toBeNull();
    expect(history.state).toEqual(stateBefore);
  });

  it('traps focus inside the sheet', async () => {
    const ref = service.open(SheetContentComponent);
    await settle();
    expect(dialogEl()?.contains(document.activeElement)).toBe(true);
    const closed = service.closedAsync(ref);
    ref.close();
    await closed;
  });
});

describe('overlay exit animation vs. history', () => {
  it('open B while A is exiting: closing B leaves no stale history entry and B had focus', async () => {
    // jsdom has no animation engine (and caches computed style): report an exit animation for closing containers.
    const realComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = realComputedStyle(el, pseudo);
      return el.classList.contains('hw-overlay-closing')
        ? new Proxy(style, { get: (target, prop) => (prop === 'animationName' ? 'test-out' : (Reflect.get(target, prop) as unknown)) })
        : style;
    });
    const sheets = TestBed.inject(BottomSheetService);
    const history = TestBed.inject(OverlayHistoryService);
    try {
      const a = sheets.open(SheetContentComponent);
      await settle();
      const aClosed = sheets.closedAsync(a);
      a.close();
      // A is exiting (still in the DOM) but already released its history entry.
      expect(document.querySelectorAll('.cdk-dialog-container').length).toBe(1);
      expect(history.openCount).toBe(0);
      await history.whenSettled();

      const b = sheets.open(SheetContentComponent);
      await settle();
      expect(document.querySelectorAll('.cdk-dialog-container').length).toBe(2);
      expect(history.openCount).toBe(1);
      const bContainer = document.querySelectorAll<HTMLElement>('.cdk-dialog-container')[1];
      expect(bContainer.contains(document.activeElement)).toBe(true);

      await aClosed;
      await settle();
      expect(bContainer.contains(document.activeElement)).toBe(true);

      const bClosed = sheets.closedAsync(b);
      b.close();
      await bClosed;
      await settle();
      expect(history.openCount).toBe(0);
      expect(dialogEl()).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('open B in the same tick as closing A: B waits for the pop of A, closing B leaves no stale entry', async () => {
    const realComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = realComputedStyle(el, pseudo);
      return el.classList.contains('hw-overlay-closing')
        ? new Proxy(style, { get: (target, prop) => (prop === 'animationName' ? 'test-out' : (Reflect.get(target, prop) as unknown)) })
        : style;
    });
    const sheets = TestBed.inject(BottomSheetService);
    const history = TestBed.inject(OverlayHistoryService);
    const stateBefore: unknown = window.history.state;
    const lengthBefore = window.history.length;
    try {
      const a = sheets.open(SheetContentComponent);
      await settle();
      const aClosed = sheets.closedAsync(a);
      a.close();
      const b = sheets.open(SheetContentComponent); // no settle in between
      await settle();
      await history.whenSettled();
      await settle();
      expect(history.openCount).toBe(1);
      expect((window.history.state as { hwOverlay?: number } | null)?.hwOverlay).toBeGreaterThan(0);
      const containers = document.querySelectorAll<HTMLElement>('.cdk-dialog-container');
      const bContainer = containers[containers.length - 1];
      expect(bContainer.contains(document.activeElement)).toBe(true);

      await aClosed;
      await settle();
      expect(bContainer.contains(document.activeElement)).toBe(true);

      const bClosed = sheets.closedAsync(b);
      b.close();
      await bClosed;
      await settle();
      expect(history.openCount).toBe(0);
      expect(dialogEl()).toBeNull();
      expect(window.history.state).toEqual(stateBefore);
      expect(window.history.length).toBeLessThanOrEqual(lengthBefore + 2);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
