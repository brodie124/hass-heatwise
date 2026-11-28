import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ButtonComponent } from '../button/button.component';
import { SheetActionBarComponent } from '../sheet-action-bar/sheet-action-bar.component';

export interface ConfirmDialogData {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
  titleId: string;
  messageId: string;
}

// Names the object and the consequence (IR-11). Title and message are bound as text only (AUTH-07, TC-05).
@Component({
  selector: 'hw-confirm-dialog',
  imports: [
    ButtonComponent,
    SheetActionBarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './confirm-dialog.component.html',
  styleUrl: './confirm-dialog.component.less',
})
export class ConfirmDialogComponent {
  private readonly _ref = inject<DialogRef<boolean, ConfirmDialogComponent>>(DialogRef);

  protected readonly data = inject<ConfirmDialogData>(DIALOG_DATA);

  protected answer(confirmed: boolean): void {
    this._ref.close(confirmed);
  }
}
