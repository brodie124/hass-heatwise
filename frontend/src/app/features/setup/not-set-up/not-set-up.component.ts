import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { STRINGS } from '../../../core/strings/strings';
import { ButtonComponent, EmptyStateComponent } from '../../../shared/ui';

// S-08 "integration not set up or not loaded" (05 § S-08, § UI states NotSetUp). The shell renders this in place of the
// routed screen while the UI state is NotSetUp; the connection service re-checks every 10 s, so the screen disappears
// by itself once the integration loads. Administrators get a button that opens the My Home Assistant `config_flow_start`
// redirect for domain `heatwise`; non-administrators are told to ask one (IR-13).
// The role is read from the snapshot. While NotSetUp no snapshot has arrived, so unless a cached role exists the role is
// unknown: then the button is shown (Home Assistant itself refuses the config flow to non-administrators).
@Component({
  selector: 'hw-not-set-up',
  imports: [
    ButtonComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (nonAdmin()) {
      <hw-empty-state
        icon="info"
        [heading]="s.notSetUpNonAdmin"
        [headingLevel]="1"
      />
    } @else {
      <hw-empty-state
        icon="info"
        [heading]="s.notSetUpTitle"
        [headingLevel]="1"
        [message]="s.notSetUpAdminMessage"
      >
        <hw-button
          class="open-setup"
          variant="primary"
          (click)="openSetup()"
        >
          {{ s.openSetup }}
        </hw-button>
      </hw-empty-state>
    }
    <p class="starting">{{ s.notSetUpStarting }}</p>
  `,
  styles: `
    :host {
      display: block;
      padding: var(--hw-space-6) var(--hw-space-4);
    }

    .starting {
      margin-top: var(--hw-space-4);
      color: var(--hw-text-muted);
      font-size: var(--hw-font-size-sm);
      text-align: center;
    }
  `,
})
export class NotSetUpComponent {
  private readonly _store = inject(HeatwiseStore);
  private readonly _document = inject(DOCUMENT);

  protected readonly s = inject(STRINGS).setup;
  // Known and not an administrator.
  protected readonly nonAdmin = computed(() => this._store.userKnown() && !this._store.isAdmin());

  protected openSetup(): void {
    this._document.defaultView?.open(this.s.configFlowStartUrl, '_blank', 'noopener');
  }
}
