import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { IconButtonComponent } from '../button/icon-button.component';

// Heading row for sheet and dialog content. Default: title (left) + close icon button. Design-system layout
// (`done`): optional text button on the start (`cancelLabel`, "Cancel"), the title centred, **Done** on the end in
// the action colour. Changes apply live in such sheets, so Done is the only way out besides the scrim. Every
// button closes the enclosing sheet/dialog (when there is one); Done emits `closeRequested`, Cancel emits `cancelRequested`.
@Component({
  selector: 'hw-sheet-header',
  imports: [
    IconButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sheet-header.component.html',
  styleUrl: './sheet-header.component.less',
})
export class SheetHeaderComponent {
  private readonly _ref = inject(DialogRef, { optional: true });

  protected readonly strings = inject(STRINGS).kit;

  public readonly heading = input.required<string>();
  public readonly headingId = input<string | null>(null);
  // Design-system layout: centred title and a text Done button instead of the close icon.
  public readonly done = input<boolean>(false);
  public readonly doneLabel = input<string | null>(null);
  // Optional text button on the start side (done layout only), for example "Cancel".
  public readonly cancelLabel = input<string | null>(null);

  public readonly closeRequested = output<void>();
  public readonly cancelRequested = output<void>();

  protected requestClose(): void {
    this.closeRequested.emit();
    this._ref?.close();
  }

  protected requestCancel(): void {
    this.cancelRequested.emit();
    this._ref?.close();
  }
}
