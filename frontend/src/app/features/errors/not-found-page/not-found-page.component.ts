import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { EmptyStateComponent, LinkButtonComponent, PageHeaderComponent } from '../../../shared/ui';

// NAV-01: an unknown route shows "Page not found" with a link to Home; it never redirects silently.
@Component({
  selector: 'hw-not-found-page',
  imports: [
    EmptyStateComponent,
    LinkButtonComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The page's own h1 is the header (every screen has one, 05 a11y); the empty state carries the explanation.
  template: `
    <hw-page-header [heading]="s.shell.notFound.title" />
    <hw-empty-state icon="info" [heading]="s.shell.notFound.message">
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
export class NotFoundPageComponent {
  protected readonly s = inject(STRINGS);
  protected readonly homePath = APP_PATHS.home;
}
