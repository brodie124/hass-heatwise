import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DialogService } from './dialog.service';

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

describe('IR-11 / NAV-09 confirm dialog spacing', () => {
  it('uses one space-5 between text and buttons and no extra strip below them', async () => {
    const pending = TestBed.inject(DialogService).confirmAsync({
      title: 'Discard changes?',
      message: 'You have unsaved changes.',
      confirmLabel: 'Discard',
      destructive: true,
    });
    await settle();
    expect(document.querySelector('.cdk-dialog-container .actions hw-sheet-action-bar')).not.toBeNull();
    // Component styles are injected as <style>; vars are unresolved in the test page, so assert the declarations.
    const css = Array.from(document.head.querySelectorAll('style'))
      .map(style => style.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ');
    expect(css).toContain('--hw-action-bar-gap: 0');
    expect(css).toMatch(/padding-block: var\(--hw-space-5\) 0/);
    expect(css).not.toMatch(/margin-block-end: calc\(-1 \* var\(--hw-space-5\)\)/);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    expect(await pending).toBe(false);
  });
});
