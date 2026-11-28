import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { IconButtonComponent } from '../button/icon-button.component';
import { NavTarget } from '../ui-types';

// Screen header: logical back (NAV-07), the page h1, and a trailing actions slot (`<ng-content />`).
@Component({
  selector: 'hw-page-header',
  imports: [
    IconButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './page-header.component.html',
  styleUrl: './page-header.component.less',
})
export class PageHeaderComponent {
  private readonly _navigation = inject(NavigationService);

  protected readonly strings = inject(STRINGS).kit;

  public readonly heading = input.required<string>();
  public readonly subtitle = input<string | null>(null);
  // Logical parent route; no back button when null (Home).
  public readonly backUrl = input<NavTarget | null>(null);

  protected goBack(): void {
    const target = this.backUrl();
    if (target !== null)
      void this._navigation.goBackAsync(target);
  }
}
