import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DialogService } from './dialog.service';

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

describe('IR-11 / NAV-09 alert (confirm dialog) layout', () => {
  it('puts the safe action on the left and the destructive one on the right, side by side', async () => {
    const pending = TestBed.inject(DialogService).confirmAsync({
      title: 'Discard changes?',
      message: 'You have unsaved changes.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
    await settle();
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.cdk-dialog-container .actions button'));
    expect(buttons.map(button => button.textContent?.trim())).toEqual([
      'Keep editing',
      'Discard',
    ]);
    expect(buttons[1].classList.contains('destructive')).toBe(true);
    expect(document.querySelector('.cdk-dialog-container')?.getAttribute('role')).toBe('alertdialog');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    expect(await pending).toBe(false);
  });
});
