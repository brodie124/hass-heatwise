import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { ButtonComponent } from '../button/button.component';
import { IconButtonComponent } from '../button/icon-button.component';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';
import { Tone } from '../ui-types';

export type BannerSeverity = 'info' | 'success' | 'warning' | 'error';
export type BannerLive = 'polite' | 'assertive' | 'off';

const SEVERITY_ICON: Record<BannerSeverity, IconName> = {
  info: 'info',
  success: 'check',
  warning: 'warning',
  error: 'error',
};

const SEVERITY_TONE: Record<BannerSeverity, Tone> = {
  info: 'cool',
  success: 'off',
  warning: 'heat',
  error: 'alert',
};

// Message strip for the single banner slot (ST-02) and for inline notices. Icon + text always (IR-23);
// `live` picks a polite status or an assertive alert region (IR-21).
@Component({
  selector: 'hw-banner',
  imports: [
    ButtonComponent,
    IconButtonComponent,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './banner.component.html',
  styleUrl: './banner.component.less',
})
export class BannerComponent {
  protected readonly strings = inject(STRINGS).kit;

  public readonly severity = input<BannerSeverity>('info');
  // Overrides the tint that follows the severity (for example `stale` for "Updating…", `manual`).
  public readonly tone = input<Tone | null>(null);
  public readonly icon = input<IconName | null>(null);
  public readonly heading = input<string | null>(null);
  public readonly live = input<BannerLive>('polite');
  public readonly actionLabel = input<string | null>(null);
  public readonly dismissible = input<boolean>(false);

  public readonly action = output<void>();
  public readonly dismissed = output<void>();

  protected readonly effectiveIcon = computed(() => this.icon() ?? SEVERITY_ICON[this.severity()]);
  protected readonly effectiveTone = computed(() => this.tone() ?? SEVERITY_TONE[this.severity()]);
  protected readonly role = computed(() => {
    switch (this.live()) {
      case 'assertive':
        return 'alert';
      case 'polite':
        return 'status';
      default:
        return null;
    }
  });
}
