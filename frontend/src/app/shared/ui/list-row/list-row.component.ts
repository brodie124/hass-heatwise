import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';
import { NavTarget } from '../ui-types';

// Settings-style row: primary text, optional secondary text / value, leading icon, trailing chevron, and a
// dot or badge. A real link (routerLink), a real button (`interactive`, use (click) on the host) or static.
@Component({
  selector: 'hw-list-row',
  imports: [
    IconComponent,
    NgTemplateOutlet,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './list-row.component.html',
  styleUrl: './list-row.component.less',
})
export class ListRowComponent {
  public readonly text = input.required<string>();
  // navigation (default): label, value, chevron. menu: label, value, up/down chevron (opens a popover or action sheet).
  // action: label alone in the action colour. destructive: label in the destructive colour (own group at the bottom).
  public readonly kind = input<'navigation' | 'menu' | 'action' | 'destructive'>('navigation');
  // A 10 px dot before the text, any CSS colour (the temperature band colour of a period row). Decorative.
  public readonly leadingDot = input<string | null>(null);
  // Accessible name override for rows whose visible text is split over several elements.
  public readonly ariaLabel = input<string | null>(null);
  // The chosen row of a list of choices: announced as current, next to the visible check mark.
  public readonly current = input<boolean>(false);
  public readonly secondary = input<string | null>(null);
  // Right-aligned current value, for example "System" or "v1.0.0".
  public readonly value = input<string | null>(null);
  public readonly icon = input<IconName | null>(null);
  public readonly routerLink = input<NavTarget | null>(null);
  public readonly interactive = input<boolean>(false);
  public readonly disabled = input<boolean>(false);
  public readonly chevron = input<boolean | null>(null);
  public readonly badge = input<string | number | null>(null);
  // A dot needs a text alternative (for example "New thermostat found").
  public readonly dot = input<boolean>(false);
  public readonly dotLabel = input<string | null>(null);

  protected readonly showChevron = computed(() => {
    if (this.kind() === 'action' || this.kind() === 'destructive')
      return this.chevron() ?? false;

    return this.chevron() ?? (this.kind() === 'menu' || this.routerLink() !== null || this.interactive());
  });
}
