import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';

// Thin indeterminate progress bar for "something is loading" (05 UI states: Loading). Always named (IR-21); the
// motion only exists when the user allows it (IR-24).
@Component({
  selector: 'hw-progress-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './progress-bar.component.html',
  styleUrl: './progress-bar.component.less',
})
export class ProgressBarComponent {
  private readonly _strings = inject(STRINGS);

  public readonly label = input<string>(this._strings.kit.loading);
}
