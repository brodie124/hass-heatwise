import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { STRINGS } from '../../../core/strings/strings';
import { IconComponent } from '../icon/icon.component';
import { NavTarget } from '../ui-types';

// Large title row (Home): the h1 (34/700) on the left, the settings icon button on the right of the same row. With
// `alert` a red dot (9 px, 2 px canvas ring) sits on the icon and the link's name becomes "Settings, 1 alert".
// Extra controls can be projected into the row end.
@Component({
  selector: 'hw-large-title',
  imports: [
    IconComponent,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './large-title.component.html',
  styleUrl: './large-title.component.less',
})
export class LargeTitleComponent {
  protected readonly strings = inject(STRINGS).kit;

  public readonly title = input.required<string>();
  // Route of the settings page; no settings button when null.
  public readonly settingsTo = input<NavTarget | null>(null);
  public readonly alert = input<boolean>(false);
}
