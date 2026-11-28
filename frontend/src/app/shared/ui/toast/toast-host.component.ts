import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, viewChild } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { ButtonComponent } from '../button/button.component';
import { IconButtonComponent } from '../button/icon-button.component';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';
import { Tone } from '../ui-types';
import { Toast, ToastService } from './toast.service';

// The height of the toast stack (0 without toasts) is published here on <html>; the page reserves that room below its
// content (`padding-bottom: var(--hw-toast-inset, 0px)`), so a toast never hides controls that can no longer be scrolled
// to (a toast that stays, such as an alert, covered the next row's button; IR-20, IR-25).
export const TOAST_INSET_PROPERTY = '--hw-toast-inset';

// Render once in the app shell. The wrapper is always in the DOM so screen readers announce toasts added to
// the polite live region (IR-21); toasts never move focus.
@Component({
  selector: 'hw-toast-host',
  imports: [
    ButtonComponent,
    IconButtonComponent,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './toast-host.component.html',
  styleUrl: './toast-host.component.less',
})
export class ToastHostComponent {
  private readonly _service = inject(ToastService);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _stack = viewChild.required<ElementRef<HTMLElement>>('stack');

  protected readonly strings = inject(STRINGS).kit;
  protected readonly toasts = this._service.toasts;

  public constructor() {
    afterNextRender(() => this.publishInset());
  }

  protected iconFor(tone: Tone): IconName {
    switch (tone) {
      case 'alert':
        return 'error';
      case 'heat':
        return 'warning';
      default:
        return 'info';
    }
  }

  // A moving pointer over the toast (or focus inside it) pauses the countdown. Entering is deliberately not enough: a
  // toast that appears under a resting pointer would otherwise be held for ever, hiding what is behind it.
  protected pause(toast: Toast): void {
    this._service.pause(toast.id);
  }

  protected resume(toast: Toast): void {
    this._service.resume(toast.id);
  }

  protected dismiss(toast: Toast): void {
    this._service.dismiss(toast.id);
  }

  protected runAction(toast: Toast): void {
    this._service.runAction(toast.id);
  }

  private publishInset(): void {
    if (typeof ResizeObserver === 'undefined')
      return;

    const root = document.documentElement;
    const stack = this._stack().nativeElement;
    const observer = new ResizeObserver(() => root.style.setProperty(TOAST_INSET_PROPERTY, `${stack.offsetHeight}px`));
    observer.observe(stack);
    this._destroyRef.onDestroy(() => {
      observer.disconnect();
      root.style.removeProperty(TOAST_INSET_PROPERTY);
    });
  }
}
