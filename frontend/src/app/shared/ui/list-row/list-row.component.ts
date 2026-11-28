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

  protected readonly showChevron = computed(() => this.chevron() ?? (this.routerLink() !== null || this.interactive()));
}
