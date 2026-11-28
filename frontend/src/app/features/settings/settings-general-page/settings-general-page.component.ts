import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import { ConnectionService } from '../../../core/connection/connection.service';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { STRINGS } from '../../../core/strings/strings';
import { ThemeService, isThemePreference } from '../../../core/theme/theme.service';
import { UI_VERSION } from '../../../core/version';
import {
  ButtonComponent,
  DialogService,
  PageHeaderComponent,
  SelectComponent,
  SelectOption,
} from '../../../shared/ui';

// S-05a General (05 § S-05, FR-532 theme, FR-533 About, FR-508 / AUTH-05 sign-out, FR-004 uninstall note).
// Visible to everyone: the theme is a per-device preference, sign-out is the user's own.
@Component({
  selector: 'hw-settings-general-page',
  imports: [
    ButtonComponent,
    PageHeaderComponent,
    SelectComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings-general-page.component.html',
  styleUrl: './settings-general-page.component.less',
})
export class SettingsGeneralPageComponent {
  private readonly _theme = inject(ThemeService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _auth = inject(AuthService);
  private readonly _connection = inject(ConnectionService);
  private readonly _dialogs = inject(DialogService);
  private readonly _signingOut = signal(false);

  protected readonly s = inject(STRINGS).settings;
  protected readonly authStrings = inject(STRINGS).auth;
  protected readonly backUrl = APP_PATHS.settings;
  protected readonly uiVersion = UI_VERSION;

  protected readonly themeOptions: SelectOption[] = [
    { value: 'system', label: this.s.themeSystem },
    { value: 'light', label: this.s.themeLight },
    { value: 'dark', label: this.s.themeDark },
  ];
  protected readonly theme = this._theme.preference;
  protected readonly signingOut = this._signingOut.asReadonly();
  protected readonly integrationVersion = computed(() => this._store.integrationVersion() ?? this.s.aboutUnknown);
  protected readonly apiVersion = computed(() => {
    const version = this._store.apiVersion();
    return version === null ? this.s.aboutUnknown : String(version);
  });
  // The HA address this UI is signed in to (the library's `hassUrl`).
  protected readonly haUrl = computed(() => this._auth.auth?.data.hassUrl ?? this.s.aboutUnknown);

  protected setTheme(value: unknown): void {
    if (isThemePreference(value))
      this._theme.setPreference(value);
  }

  // IR-11 / AUTH-05: confirm first; the text says the identity-provider session stays. `ConnectionService` runs
  // the revoke, wipes the snapshot cache and shows the SignedOut screen.
  protected async signOutAsync(): Promise<void> {
    const confirmed = await this._dialogs.confirmAsync({
      title: this.authStrings.signOutTitle,
      message: this.authStrings.signOutMessage,
      confirmLabel: this.authStrings.signOut,
      destructive: true,
    });
    if (!confirmed)
      return;

    this._signingOut.set(true);
    await this._connection.signOutAsync();
    this._signingOut.set(false);
  }
}
