import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';

@Component({
  selector: 'hw-icon-button',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './icon-button.component.html',
  styleUrl: './icon-button.component.less',
  host: {
    '[class.hw-inactive]': 'disabled()',
  },
})
export class IconButtonComponent {
  public readonly icon = input.required<IconName>();
  // Icon-only controls need an accessible name (IR-21); required on purpose.
  public readonly label = input.required<string>();
  // plain: no background (nav bar, dial steps). surface: round button on the canvas. raised: round button inside a sheet.
  public readonly variant = input<'plain' | 'surface' | 'raised'>('plain');
  // md: 44 px target. lg: 56 px round button (sheet value stepper).
  public readonly size = input<'md' | 'lg'>('md');
  // Colour of a plain icon: the action colour (nav bar), or muted.
  public readonly tone = input<'default' | 'action' | 'muted'>('default');
  public readonly pressed = input<boolean | null>(null);
  public readonly disabled = input<boolean>(false);
  public readonly type = input<'button' | 'submit' | 'reset'>('button');

  protected readonly ariaPressed = computed(() => {
    const pressed = this.pressed();
    return pressed === null ? null : String(pressed);
  });

  constructor() {
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.addEventListener(
      'click',
      event => {
        if (this.disabled())
          event.stopImmediatePropagation();
      },
      true,
    );
  }
}
