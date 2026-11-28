import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ICON_PATHS, IconName } from './icons';

@Component({
  selector: 'hw-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './icon.component.html',
  styleUrl: './icon.component.less',
})
export class IconComponent {
  public readonly name = input.required<IconName>();
  // Decorative by default (aria-hidden). A label turns it into role="img" (IR-21, IR-23).
  public readonly label = input<string | null>(null);

  protected readonly paths = computed<readonly string[]>(() => ICON_PATHS[this.name()]);
}
