import { ChangeDetectionStrategy, Component, input } from '@angular/core';

// Grouped inset list: `surface` (or `raised` inside a sheet), radius 12, rows divided by hairlines. Put hw-list-row,
// hw-toggle [row] or your own row elements inside. An optional section header (13 uppercase, inset 32) sits above and a
// footer (13 caption, inset 32) explains the section below.
@Component({
  selector: 'hw-list-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './list-group.component.html',
  styleUrl: './list-group.component.less',
  host: {
    '[class.raised]': 'raised()',
  },
})
export class ListGroupComponent {
  public readonly header = input<string | null>(null);
  public readonly footer = input<string | null>(null);
  // Inside a bottom sheet the group sits on `raised` instead of `surface`.
  public readonly raised = input<boolean>(false);
}
