import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ConnectionService } from '../../core/connection/connection.service';
import { STRINGS } from '../../core/strings/strings';
import { UiStateService } from '../../core/ui-state/ui-state.service';
import { ButtonComponent, EmptyStateComponent } from '../../shared/ui';

// SignedOut screen (05 UI states): first launch redirects by itself; after an auth error the user presses Sign in.
// AUTH-03 / AUTH-04 hints. FR-507 (local-account link) is limited to the hint text: whether getAuth can use a
// skip_oidc_redirect authorize URL is Unverified (05 AUTH-04).
@Component({
  selector: 'hw-signed-out',
  imports: [
    ButtonComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './signed-out.component.html',
  styleUrl: './signed-out.component.less',
})
export class SignedOutComponent {
  private readonly _connection = inject(ConnectionService);
  private readonly _ui = inject(UiStateService);

  protected readonly s = inject(STRINGS).shell.signedOut;

  protected readonly isFirstLaunch = computed(() => this._ui.signedOutReason() === 'first-launch');
  protected readonly isOtherTab = computed(() => this._ui.signedOutReason() === 'other-tab');

  protected signIn(): void {
    void this._connection.signInAsync();
  }
}
