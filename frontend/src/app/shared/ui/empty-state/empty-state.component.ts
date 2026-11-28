import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';

// Centered icon + heading + message with projected actions (S-08 setup and empty states, NAV-01/02 pages).
@Component({
  selector: 'hw-empty-state',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './empty-state.component.html',
  styleUrl: './empty-state.component.less',
})
export class EmptyStateComponent {
  public readonly heading = input.required<string>();
  public readonly message = input<string | null>(null);
  public readonly icon = input<IconName | null>(null);
  // 1 on a screen that has no page header of its own (signed out, not set up), so the page still has its one h1.
  public readonly headingLevel = input<1 | 2>(2);
}
