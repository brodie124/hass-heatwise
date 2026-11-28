import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { IconButtonComponent } from '../button/icon-button.component';

// Heading row for sheet and dialog content: title + close button. The close button closes the enclosing
// sheet/dialog (when there is one) and also emits `closeRequested`.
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

  public readonly closeRequested = output<void>();

  protected requestClose(): void {
    this.closeRequested.emit();
    this._ref?.close();
  }
}
