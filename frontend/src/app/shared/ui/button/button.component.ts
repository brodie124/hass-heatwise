import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';
import { SpinnerComponent } from '../spinner/spinner.component';

export type ButtonVariant = 'primary' | 'secondary' | 'text' | 'danger';

@Component({
  selector: 'hw-button',
  imports: [
    IconComponent,
    SpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './button.component.html',
  styleUrl: './button.component.less',
  host: {
    '[class.hw-block]': 'fullWidth()',
    '[class.hw-inactive]': 'isInactive()',
  },
})
export class ButtonComponent {
  public readonly variant = input<ButtonVariant>('secondary');
  public readonly type = input<'button' | 'submit' | 'reset'>('button');
  public readonly icon = input<IconName | null>(null);
  public readonly loading = input<boolean>(false);
  public readonly disabled = input<boolean>(false);
  public readonly fullWidth = input<boolean>(false);
  // Secondary button of a thing that is actively heating (Boost running): heating surface, heating text, 1px heating inset.
  public readonly heating = input<boolean>(false);
  public readonly ariaLabel = input<string | null>(null);
  // For disclosure buttons: null leaves the attribute off.
  public readonly ariaExpanded = input<boolean | null>(null);
  public readonly ariaControls = input<string | null>(null);

  protected readonly isInactive = computed(() => this.disabled() || this.loading());

  constructor() {
    // Capture phase on the host itself runs before a parent's (click) binding: an inactive button must not leak clicks.
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.addEventListener(
      'click',
      event => {
        if (this.isInactive())
          event.stopImmediatePropagation();
      },
      true,
    );
  }
}
