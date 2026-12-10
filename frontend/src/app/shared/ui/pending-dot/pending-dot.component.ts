import { ChangeDetectionStrategy, Component } from '@angular/core';

// The pulsing 8 px dot of a pending change ("Setting to 21.0°, waiting for the thermostat"). Decorative: the text next to
// it says what is pending. Opacity 1 -> 0.25 -> 1 over 1.2 s; no animation under reduced motion (a static dot).
@Component({
  selector: 'hw-pending-dot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<span class="dot" aria-hidden="true"></span>',
  styleUrl: './pending-dot.component.less',
})
export class PendingDotComponent {}
