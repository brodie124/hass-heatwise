import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';

@Component({
  selector: 'hw-spinner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './spinner.component.html',
  styleUrl: './spinner.component.less',
})
export class SpinnerComponent {
  private readonly _strings = inject(STRINGS);

  public readonly label = input<string>(this._strings.kit.loading);
  // A decorative spinner (for example inside a button that already says what is happening) is hidden from AT.
  public readonly decorative = input<boolean>(false);
}
