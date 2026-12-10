import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { STRINGS } from '../../../core/strings/strings';
import { IconComponent } from '../icon/icon.component';
import { NavTarget } from '../ui-types';

// Nav bar, 44 px tall. Left: back chevron plus the previous screen's title as a text link in the action colour
// (`backTo` makes it a real link, without it a button that emits `back`). Middle: optional centred title. Right:
// projected content (icon buttons such as Undo) followed by the text action (Save: 17/600, action colour when enabled,
// disabled colour and disabled when not).
@Component({
  selector: 'hw-nav-bar',
  imports: [
    IconComponent,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './nav-bar.component.html',
  styleUrl: './nav-bar.component.less',
})
export class NavBarComponent {
  protected readonly strings = inject(STRINGS).kit;

  // Title of the previous screen ("Home"). No back control when null.
  public readonly backLabel = input<string | null>(null);
  public readonly backTo = input<NavTarget | null>(null);
  // Optional centred title of this screen (the large title of the screen usually says it instead).
  public readonly title = input<string | null>(null);
  // Right-hand text action ("Save", "Done"); hidden when null.
  public readonly actionLabel = input<string | null>(null);
  public readonly actionDisabled = input<boolean>(false);

  public readonly back = output<void>();
  public readonly action = output<void>();
}
