import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { ComponentType, Overlay } from '@angular/cdk/overlay';
import { Injectable, inject } from '@angular/core';
import { HwDialogConfig } from '../dialog/dialog.service';
import { OverlayContainerComponent } from '../overlay/overlay-container.component';
import { enableExitAnimation } from '../overlay/overlay-exit';
import { OverlayHistoryService } from '../overlay/overlay-history.service';

// Bottom sheet on the CDK overlay (via the CDK dialog, anchored to the bottom). Same contract as DialogService:
// content reads `inject(HW_DIALOG_DATA)` and closes with `inject(HwDialogRef).close(result)`; backdrop click and
// Escape close it; focus is trapped and restored; one history entry makes Back close it (NAV-08).
@Injectable({ providedIn: 'root' })
export class BottomSheetService {
  private readonly _dialog = inject(Dialog);
  private readonly _overlay = inject(Overlay);
  private readonly _history = inject(OverlayHistoryService);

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
      panelClass: config.panelClass === undefined ? 'hw-sheet-pane' : [
        'hw-sheet-pane',
        config.panelClass,
      ],
      width: '100%',
      maxWidth: '40rem',
      positionStrategy: this._overlay.position().global().bottom('0').centerHorizontally(),
      closeOnNavigation: false,
    });
    this._history.bind(ref, enableExitAnimation(ref));
    return ref;
  }

  public closedAsync<R, C = unknown>(ref: DialogRef<R, C>): Promise<R | undefined> {
    return this._history.afterClosedAsync(ref);
  }
}
