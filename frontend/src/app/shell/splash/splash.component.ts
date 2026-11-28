import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../core/strings/strings';
import { SpinnerComponent } from '../../shared/ui';

// Booting state (05 UI states): a short splash while the tokens are checked.
@Component({
  selector: 'hw-splash',
  imports: [
    SpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <hw-spinner [label]="s.splashLabel" />
    <p class="name">{{ appName }}</p>
  `,
  styles: `
    :host {
      display: flex;
      min-height: 100vh;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--hw-space-3);
    }

    .name {
      font-size: var(--hw-font-size-lg);
      font-weight: var(--hw-font-weight-bold);
    }
  `,
})
export class SplashComponent {
  private readonly _strings = inject(STRINGS);

  protected readonly s = this._strings.shell;
  protected readonly appName = this._strings.common.appName;
}
