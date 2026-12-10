import { DIALOG_DATA, Dialog, DialogRef } from '@angular/cdk/dialog';
import { ComponentType } from '@angular/cdk/overlay';
import { Injectable, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { OverlayContainerComponent } from '../overlay/overlay-container.component';
import { enableExitAnimation } from '../overlay/overlay-exit';
import { OverlayHistoryService } from '../overlay/overlay-history.service';
import { ConfirmDialogComponent, ConfirmDialogData } from './confirm-dialog.component';

// Dialog content components read their input with `inject(HW_DIALOG_DATA)` and close with
// `inject(HwDialogRef).close(result)`.
export const HW_DIALOG_DATA = DIALOG_DATA;
export { DialogRef as HwDialogRef };

export interface HwDialogConfig<D = unknown> {
  data?: D;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  // Escape and backdrop clicks are ignored (for example while a save is running).
  disableClose?: boolean;
  role?: 'dialog' | 'alertdialog';
  // CDK auto-focus target: 'first-tabbable' (default), 'dialog', 'first-heading' or a CSS selector.
  autoFocus?: string;
  // Extra panel class (the bottom sheet service adds it next to hw-sheet-pane), for example 'hw-action-sheet-pane'.
  panelClass?: string;
  // Dialog width (CSS); default min(92vw, 28rem). The alert uses the design's 270 px.
  width?: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  // IR-11: destructive confirmations use the danger style and never take the initial focus.
  destructive?: boolean;
}

let nextConfirmId = 0;

@Injectable({ providedIn: 'root' })
export class DialogService {
  private readonly _dialog = inject(Dialog);
  private readonly _history = inject(OverlayHistoryService);
  private readonly _strings = inject(STRINGS);

  public open<C, R = unknown, D = unknown>(
    component: ComponentType<C>,
    config: HwDialogConfig<D> = {},
  ): DialogRef<R, C> {
    const ref = this._dialog.open<R, D, C>(component, {
      data: config.data,
      ariaLabel: config.ariaLabel,
      ariaLabelledBy: config.ariaLabelledBy,
      ariaDescribedBy: config.ariaDescribedBy,
      disableClose: config.disableClose,
      role: config.role ?? 'dialog',
      autoFocus: config.autoFocus ?? 'first-tabbable',
      restoreFocus: true,
      container: OverlayContainerComponent,
      panelClass: 'hw-dialog-pane',
      width: config.width ?? 'min(92vw, 28rem)',
      // The history entry (NAV-08) closes the dialog on Back; CDK's own close-on-navigation would double up.
      closeOnNavigation: false,
    });
    this._history.bind(ref, enableExitAnimation(ref));
    return ref;
  }

  // Resolves with the dialog result once the dialog is closed AND its history entry is popped, so the caller may
  // navigate straight afterwards.
  public closedAsync<R, C = unknown>(ref: DialogRef<R, C>): Promise<R | undefined> {
    return this._history.afterClosedAsync(ref);
  }

  // IR-11. Escape, backdrop click and Back all resolve false.
  public async confirmAsync(options: ConfirmOptions): Promise<boolean> {
    const id = nextConfirmId++;
    const data: ConfirmDialogData = {
      title: options.title,
      message: options.message,
      confirmLabel: options.confirmLabel ?? this._strings.kit.confirm,
      cancelLabel: options.cancelLabel ?? this._strings.kit.cancel,
      destructive: options.destructive ?? false,
      titleId: `hw-confirm-title-${id}`,
      messageId: `hw-confirm-message-${id}`,
    };
    const ref = this.open<ConfirmDialogComponent, boolean, ConfirmDialogData>(ConfirmDialogComponent, {
      data,
      role: 'alertdialog',
      width: 'min(92vw, 16.875rem)',
      ariaLabelledBy: data.titleId,
      ariaDescribedBy: data.messageId,
      // The cancel button takes focus, whatever the confirm button's style.
      autoFocus: '[data-hw-initial-focus] button',
    });
    return (await this.closedAsync(ref)) === true;
  }
}
