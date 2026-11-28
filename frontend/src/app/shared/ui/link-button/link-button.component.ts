import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

// A real link (an <a>) that looks like a button, for "go to <page>" actions such as the NAV-01 / NAV-03 "Home"
// link. Use hw-button for actions and this for navigation. The target is a router path.
@Component({
  selector: 'hw-link-button',
  imports: [
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './link-button.component.html',
  styleUrl: './link-button.component.less',
})
export class LinkButtonComponent {
  public readonly to = input.required<string>();
  public readonly variant = input<'primary' | 'secondary' | 'text'>('secondary');
}
