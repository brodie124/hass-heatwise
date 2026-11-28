import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PendingDirective } from '../pending/pending.directive';
import { NavTarget, Tone } from '../ui-types';

// Card surface (home room tiles, settings groups). Content is projected. With `routerLink` it is one link, with
// `interactive` one button (use (click) on the host); `dimmed` shows non-live or unavailable data (IR-08, ST-03).
//
// `tone` tints the whole card with the state colour at low alpha (no border accent) and exposes the solid state colour
// to the projected content as `--hw-tone` (use `color: var(--hw-tone)` for the numeral and the status glyph).
// `pending` (a Tone, or true) shows a command in flight as a pulsating, dulled version of that tone (IR-06, IR-23,
// IR-24) and sets aria-busy; bind it to `RoomCommandService.pendingTone(roomId)`.
@Component({
  selector: 'hw-tile',
  imports: [
    NgTemplateOutlet,
    RouterLink,
  ],
  hostDirectives: [
    {
      directive: PendingDirective,
      inputs: [
        'hwPending: pending',
      ],
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tile.component.html',
  styleUrl: './tile.component.less',
})
export class TileComponent {
  public readonly tone = input<Tone>('neutral');
  public readonly routerLink = input<NavTarget | null>(null);
  public readonly interactive = input<boolean>(false);
  public readonly disabled = input<boolean>(false);
  public readonly dimmed = input<boolean>(false);
  // Accessible name for a link/button tile whose projected content is not a good name by itself.
  public readonly ariaLabel = input<string | null>(null);

  protected readonly busy = inject(PendingDirective).active;
}
