import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { SpinnerComponent } from '../../../shared/ui';

// "Starting" (05 § UI states): Home Assistant (re)started and Heatwise is expected back within seconds. A calm,
// centred loading screen instead of the not-set-up screen; the connection service retries every few seconds and the
// shell swaps in the app as soon as Heatwise answers.
@Component({
  selector: 'hw-starting',
  imports: [
    SpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="starting"
      role="status"
      aria-live="polite"
    >
      <hw-spinner [decorative]="true" />
      <h1 class="title">{{ s.startingTitle }}</h1>
      <p class="message">{{ s.startingMessage }}</p>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    .starting {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--hw-space-3);
      max-width: 28rem;
      margin: 0 auto;
      padding: var(--hw-space-6) var(--hw-space-4);
      text-align: center;

      hw-spinner {
        --hw-icon-size: 2.5rem;
        color: var(--hw-text-muted);
      }
    }

    .title {
      margin: 0;
      font-size: var(--hw-font-size-lg);
      font-weight: var(--hw-font-weight-bold);
    }

    .message {
      margin: 0;
      color: var(--hw-text-muted);
    }
  `,
})
export class StartingComponent {
  protected readonly s = inject(STRINGS).setup;
}
