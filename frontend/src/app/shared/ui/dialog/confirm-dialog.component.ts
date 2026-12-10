import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

export interface ConfirmDialogData {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
  titleId: string;
  messageId: string;
}

// Alert (design system): 270 wide, raised, radius 14, centred title (headline) and message (13 secondary); the two
// buttons sit side by side: the safe action on the left in the action colour, the confirm action on the right (action
// colour, or destructive colour at 600 for destructive confirmations).
// Names the object and the consequence (IR-11). Title and message are bound as text only (AUTH-07, TC-05).
@Component({
  selector: 'hw-confirm-dialog',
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
