import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { EmptyStateComponent, LinkButtonComponent, PageHeaderComponent } from '../../../shared/ui';

// NAV-03: admin routes opened by a non-admin show this message with a link to Home (see adminGuard).
@Component({
  selector: 'hw-no-access-page',
  imports: [
    EmptyStateComponent,
    LinkButtonComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The page's own h1 is the header (every screen has one, 05 a11y); the empty state carries the explanation.
  template: `
    <hw-page-header [heading]="s.shell.noAccess.pageTitle" />
    <hw-empty-state icon="lock" [heading]="s.shell.noAccess.title" [message]="s.shell.noAccess.message">
      <hw-link-button [to]="homePath">{{ s.common.backToHome }}</hw-link-button>
    </hw-empty-state>
  `,
  styles: `
    :host {
      display: block;
      padding: var(--hw-space-6) var(--hw-space-4);
    }
  `,
})
export class NoAccessPageComponent {
  protected readonly s = inject(STRINGS);
  protected readonly homePath = APP_PATHS.home;
}
