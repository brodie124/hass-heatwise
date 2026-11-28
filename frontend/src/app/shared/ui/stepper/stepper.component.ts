import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { IconButtonComponent } from '../button/icon-button.component';

// A − / value / + control for one number that moves in fixed steps (IR-04, IR-20, IR-21). The screen owns the
// value and the limits; the stepper only reports the direction. The value text sits in a polite live region so a
// screen reader hears the new value after each step.
@Component({
  selector: 'hw-stepper',
  imports: [
    IconButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stepper.component.html',
  styleUrl: './stepper.component.less',
})
export class StepperComponent {
  public readonly label = input.required<string>();
  public readonly valueText = input.required<string>();
  public readonly decreaseLabel = input.required<string>();
  public readonly increaseLabel = input.required<string>();
  public readonly canDecrease = input<boolean>(true);
  public readonly canIncrease = input<boolean>(true);
  public readonly disabled = input<boolean>(false);

  public readonly decrease = output<void>();
  public readonly increase = output<void>();
}
