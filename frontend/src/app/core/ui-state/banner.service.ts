import { Injectable, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { summarizeAdminNotices } from './admin-notice';
import { formatLastUpdated } from '../format/last-updated';
import { HeatwiseStore } from '../state/heatwise-store';
import { STRINGS } from '../strings/strings';
import { BannerActionId, BannerModel, selectBanner } from './banner';
import { UiStateService } from './ui-state.service';

export interface BannerView {
  model: BannerModel;
  message: string;
  // ST-03 "Last updated 14:32", for the unreachable and stale banners.
  detail: string | null;
  // `path` is where an `open-notice` action leads.
  action: { id: BannerActionId; label: string; path?: string } | null;
}

function pathOf(url: string): string {
  return url.split(/[?#]/)[0] || '/';
}

// The single banner slot (05 S-01, ST-02): at most one banner, chosen by priority.
@Injectable({ providedIn: 'root' })
export class BannerService {
  private readonly _ui = inject(UiStateService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _s = inject(STRINGS);
  private readonly _router = inject(Router);

  private readonly _path = signal(pathOf(this._router.url));

  // Admin notices still worth a banner from this page (none on Home or on the notice's own destination).
  private readonly _adminNotice = computed(() =>
    this._store.isAdmin() ? summarizeAdminNotices(this._store.notices(), this._path()) : null,
  );

  constructor() {
    this._router.events.subscribe(event => {
      if (event instanceof NavigationEnd)
        this._path.set(pathOf(event.urlAfterRedirects));
    });
  }

  public readonly banner = computed<BannerView | null>(() => {
    const model = selectBanner({
      state: this._ui.state(),
      signedOutReason: this._ui.signedOutReason(),
      versionMismatch: this._ui.versionMismatch(),
      reconnectBannerDue: this._ui.reconnectBannerDue(),
      lastUpdatedAt: this._store.receivedAt() ?? this._ui.lastUpdatedAt(),
      dataReset: this._store.dataReset() !== null,
      hasAdminNotice: this._adminNotice() !== null,
    });
    if (model === null) {
      return null;
    }
    const shell = this._s.shell;
    const showsLastUpdated = model.kind === 'unreachable' || model.kind === 'stale' || model.kind === 'reconnecting';
    return {
      model,
      message: this.message(model),
      detail:
        showsLastUpdated && model.lastUpdatedAt !== null
          ? shell.lastUpdated(formatLastUpdated(model.lastUpdatedAt, Date.now(), shell))
          : null,
      action: this.action(model),
    };
  });

  private message(model: BannerModel): string {
    const banner = this._s.shell.banner;
    switch (model.kind) {
      case 'signed-out':
        return banner.signedOut;
      case 'version-mismatch':
        if (model.detail === 'restart-pending') {
          return banner.versionRestartPending;
        }
        return model.detail === 'reload-to-update' ? banner.versionReloadToUpdate : banner.versionUpdating;
      case 'unreachable':
        return banner.unreachable;
      case 'not-set-up':
        return banner.notSetUp;
      case 'reconnecting':
        return banner.reconnecting;
      case 'stale':
        return banner.stale;
      case 'data-reset':
        // Non-admins see "Heating setup is being repaired" (05 S-08).
        return this._store.isAdmin() ? banner.dataReset : banner.dataResetNonAdmin;
      case 'admin-notice':
        return this.noticeMessage();
    }
  }

  private noticeMessage(): string {
    const summary = this._adminNotice();
    if (summary === null)
      return '';

    const banner = this._s.shell.banner;
    return banner.adminNotice[summary.kind] + (summary.more > 0 ? banner.adminNoticeMore(summary.more) : '');
  }

  private action(model: BannerModel): BannerView['action'] {
    const s = this._s;
    switch (model.action) {
      case 'open-notice': {
        const summary = this._adminNotice();
        if (summary?.kind === 'tado-settings')
          return { id: 'open-tado-checklist', label: s.shell.banner.adminNoticeAction['tado-settings'] };

        return summary === null
          ? null
          : { id: 'open-notice', label: s.shell.banner.adminNoticeAction[summary.kind], path: summary.path };
      }
      case 'open-tado-checklist':
        return null; // only ever produced from `open-notice` above
      case 'retry':
        return { id: 'retry', label: s.common.retry };
      case 'reload':
        return { id: 'reload', label: s.common.reload };
      case 'sign-in':
        return { id: 'sign-in', label: s.shell.banner.signIn };
      case 'open-backup':
        return this._store.isAdmin() ? { id: 'open-backup', label: s.shell.banner.openBackup } : null;
      case null:
        return null;
    }
  }
}
