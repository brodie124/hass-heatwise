import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { Router } from '@angular/router';
import { NavigationService } from '../../../core/navigation/navigation.service';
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
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './nav-bar.component.html',
  styleUrl: './nav-bar.component.less',
})
export class NavBarComponent {
  private readonly _router = inject(Router);
  private readonly _location = inject(Location);
  private readonly _navigation = inject(NavigationService);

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

  protected hrefOf(target: NavTarget): string {
    return this._location.prepareExternalUrl(
      this._router.serializeUrl(this._router.createUrlTree(typeof target === 'string' ? [
        target,
      ] : target)),
    );
  }

  // NAV-07: a plain click goes to the logical parent through NavigationService (history.back() after in-app navigation,
  // replace after a deep link); a modified click keeps the link's own behaviour (new tab).
  protected onLinkClick(event: MouseEvent, target: NavTarget): void {
    this.back.emit();
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
      return;

    event.preventDefault();
    void this._navigation.goBackAsync(target);
  }
}
