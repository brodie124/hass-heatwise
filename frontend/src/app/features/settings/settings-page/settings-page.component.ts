import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { Room, Settings } from '../../../core/api/models/config';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { SettingsCacheService } from '../../../core/state/settings-cache.service';
import { STRINGS } from '../../../core/strings/strings';
import { ThemeService } from '../../../core/theme/theme.service';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { BottomSheetService, ListRowComponent, PageHeaderComponent, ToastService } from '../../../shared/ui';
import { TadoChecklistSheetComponent } from '../../../shell/tado-checklist-sheet/tado-checklist-sheet.component';
import { roomPolicySummary } from '../model/settings-model';

// S-05 Settings index (05 § S-05, FR-521, FR-529, IR-13). Admin sections are hidden for everyone else, never shown
// disabled; the server enforces (IR-14). Current values (room policy, lease mode) are read when live and admin.
@Component({
  selector: 'hw-settings-page',
  imports: [
    ListRowComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings-page.component.html',
  styleUrl: './settings-page.component.less',
})
export class SettingsPageComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _theme = inject(ThemeService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _sheets = inject(BottomSheetService);
  private readonly _toast = inject(ToastService);
  private readonly _strings = inject(STRINGS);
  // Seeded from the settings cache so a second visit renders at once; the load below revalidates quietly.
  private readonly _apiRooms = signal<readonly Room[] | null>(this._cache.rooms());
  private readonly _settings = signal<Settings | null>(this._cache.settings());
  private _loaded = false;

  protected readonly s = inject(STRINGS).settings;
  protected readonly paths = APP_PATHS;

  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly userKnown = computed(() => this._store.userKnown());
  protected readonly pending = computed(() => this._store.pendingSuggestions());
  protected readonly integrationVersion = computed(() => this._store.integrationVersion());
  protected readonly themeValue = computed(() => {
    switch (this._theme.preference()) {
      case 'light':
        return this.s.themeLight;
      case 'dark':
        return this.s.themeDark;
      default:
        return this.s.themeSystem;
    }
  });
  protected readonly versionValue = computed(() => {
    const version = this.integrationVersion();
    return version === null ? null : `v${version}`;
  });
  // The rooms in display order, with the stored policy once it has loaded.
  protected readonly rooms = computed(() => {
    const policies = new Map((this._apiRooms() ?? []).map(room => [
      room.id,
      room,
    ] as const));
    return this._store.orderedRooms().map(room => {
      const detail = policies.get(room.room_id);
      return {
        id: room.room_id,
        name: room.name,
        value:
          detail === undefined
            ? null
            : roomPolicySummary(
              detail.override_policy,
              this._settings()?.general.default_override_policy ?? null,
              this.s,
            ),
      };
    });
  });
  // The reminder only exists while a room uses a tado° thermostat.
  protected readonly hasTadoRoom = computed(() =>
    (this._apiRooms() ?? []).some(room => room.zones.some(zone => zone.profile === 'tado_homekit')),
  );
  protected readonly leaseValue = computed(() => {
    switch (this._settings()?.lease.mode) {
      case 'renew_same':
        return this.s.leaseValueRenewSame;
      case 'renew_nudge':
        return this.s.leaseValueRenewNudge;
      case 'aligned':
        return this.s.leaseValueAligned;
      case 'disabled':
        return this.s.leaseValueDisabled;
      default:
        return null;
    }
  });
  protected readonly backUrl = APP_PATHS.home;

  constructor() {
    // Reads need a connection (05 UI states); failures just leave the row values out.
    effect(() => {
      const live = this._ui.controlsLive();
      const admin = this.isAdmin();
      untracked(() => {
        if (live && admin && !this._loaded) {
          this._loaded = true;
          void this.loadAsync();
        }
      });
    });
  }

  private async loadAsync(): Promise<void> {
    const [
      rooms,
      settings,
    ] = await Promise.all([
      this._api.listRoomsAsync(),
      this._api.getSettingsAsync(),
    ]);
    if (rooms.ok) {
      this._cache.setRooms(rooms.value.rooms, false);
      this._apiRooms.set(rooms.value.rooms);
    }

    if (settings.ok) {
      this._cache.setSettings(settings.value.settings);
      this._settings.set(settings.value.settings);
    }

    this._loaded = rooms.ok || settings.ok;
  }

  protected openTadoChecklist(): void {
    this._sheets.open(TadoChecklistSheetComponent, { ariaLabel: this._strings.shell.banner.tadoChecklist.title });
  }

  // Show the "check the tado° app" reminder again; the banner returns when a tado_homekit room exists.
  protected async remindTadoAsync(): Promise<void> {
    const result = await this._api.resetNoticeAsync('tado_settings');
    if (!result.ok) {
      this._toast.show({ message: this.s.tadoChecklistRemindFailed, tone: 'alert' });
      return;
    }

    const state = await this._api.getStateAsync();
    if (state.ok)
      this._store.applySnapshot(state.value);

    this._toast.show({ message: this.s.tadoChecklistReminded, tone: 'neutral' });
  }

  protected roomLink(roomId: string): string {
    return APP_PATHS.roomSettings(roomId);
  }
}
