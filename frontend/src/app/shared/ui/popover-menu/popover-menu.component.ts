import { CdkConnectedOverlay, ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, ElementRef, input, model, output } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { OptionValue } from '../ui-types';

export interface PopoverMenuItem {
  value: OptionValue;
  label: string;
  // Sub-line under the label (13 pt, tertiary), for example "Same every day".
  detail?: string;
  disabled?: boolean;
}

// Popover menu, anchored under the element passed as `origin` (usually the menu row's button): 270 wide, radius 14,
// menu shadow, over the light scrim. Each item is a label plus an optional sub-line; the current one is checked. Tap the
// scrim or press Escape to close without choosing; Arrow keys move between items.
//
//   <hw-list-row kind="menu" #row ... (click)="open.set(true)" />
//   <hw-popover-menu [(open)]="open" [origin]="rowEl" [items]="items" [current]="v" (chosen)="pick($event)" />
@Component({
  selector: 'hw-popover-menu',
  imports: [
    CdkConnectedOverlay,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './popover-menu.component.html',
  styleUrl: './popover-menu.component.less',
})
export class PopoverMenuComponent {
  public readonly origin = input.required<HTMLElement | ElementRef<HTMLElement>>();
  public readonly items = input.required<PopoverMenuItem[]>();
  public readonly current = input<OptionValue | undefined>(undefined);
  // Accessible name of the menu.
  public readonly label = input<string | null>(null);
  public readonly open = model<boolean>(false);

  public readonly chosen = output<OptionValue>();

  protected readonly positions: ConnectedPosition[] = [
    { originX: 'center', originY: 'bottom', overlayX: 'center', overlayY: 'top', offsetY: 4 },
    { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -4 },
  ];

  protected choose(item: PopoverMenuItem): void {
    if (item.disabled)
      return;

    this.open.set(false);
    this.chosen.emit(item.value);
  }

  protected close(): void {
    this.open.set(false);
  }

  protected focusInitial(event: Event | undefined): void {
    const menu = (event?.target as HTMLElement | undefined)?.closest?.('.menu') ?? document.querySelector('.hw-popover .menu');
    const buttons = Array.from((menu as HTMLElement | null)?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    (buttons.find(button => button.getAttribute('aria-checked') === 'true') ?? buttons[0])?.focus();
  }

  protected handleKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End')
      return;

    const menu = (event.target as HTMLElement).closest('.menu');
    const buttons = Array.from(menu?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (buttons.length === 0)
      return;

    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % buttons.length;
        break;
      case 'ArrowUp':
        next = (index - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        next = 0;
        break;
      default:
        next = buttons.length - 1;
    }
    buttons[next].focus();
  }
}
