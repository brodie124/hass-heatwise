import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { ConnectionService } from '../../core/connection/connection.service';
import { APP_PATHS } from '../../core/navigation/app-paths';
import { HeatwiseApiService } from '../../core/api/heatwise-api.service';
import { ServiceWorkerService } from '../../core/pwa/service-worker.service';
import { HeatwiseStore } from '../../core/state/heatwise-store';
import { STRINGS } from '../../core/strings/strings';
import { BannerView } from '../../core/ui-state/banner.service';
import { BannerService } from '../../core/ui-state/banner.service';
import { BannerComponent, BannerSeverity, BottomSheetService, ToastService } from '../../shared/ui';
import { TadoChecklistSheetComponent } from '../tado-checklist-sheet/tado-checklist-sheet.component';

// The single banner slot (05 S-01, ST-02): renders the highest-priority banner of BannerService, if any.
@Component({
  selector: 'hw-banner-slot',
  imports: [
    BannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The shell reads the kind to pin only urgent banners (app.component.less).
  host: {
    '[attr.data-banner-kind]': 'banners.banner()?.model?.kind ?? null',
  },
  templateUrl: './banner-slot.component.html',
  styleUrl: './banner-slot.component.less',
})
export class BannerSlotComponent {
  private readonly _connection = inject(ConnectionService);
  private readonly _serviceWorker = inject(ServiceWorkerService);
  private readonly _router = inject(Router);
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _toast = inject(ToastService);
  private readonly _setup = inject(STRINGS).setup;
  private readonly _s = inject(STRINGS);
  private readonly _sheets = inject(BottomSheetService);

  protected readonly banners = inject(BannerService);

  protected severity(view: BannerView): BannerSeverity {
    return view.model.tone === 'info' ? 'info' : view.model.tone === 'warning' ? 'warning' : 'error';
  }

  // S-08 / 04 `data_reset`: the persistent "Your Heatwise data was reset" banner stays until an administrator
  // acknowledges it (`heatwise/notices/ack`). Non-administrators cannot (DF-03) and see no dismiss control.
  protected canAcknowledge(view: BannerView): boolean {
    return view.model.kind === 'data-reset' && this._store.isAdmin();
  }

  protected async acknowledgeAsync(view: BannerView): Promise<void> {
    if (!this.canAcknowledge(view))
      return;

    const result = await this._api.ackNoticeAsync('data_reset');
    if (!result.ok) {
      this._toast.show({ message: this._setup.dataResetAckFailed, tone: 'alert' });
      return;
    }

    // The banner follows the snapshot's `data_reset`: fetch it again so it clears at once.
    const state = await this._api.getStateAsync();
    if (state.ok)
      this._store.applySnapshot(state.value);

    this._toast.show({ message: this._setup.dataResetAcknowledged, tone: 'neutral' });
  }

  protected handleAction(view: BannerView): void {
    switch (view.action?.id) {
      case 'retry':
        void this._connection.retryAsync();
        break;
      case 'reload':
        this._serviceWorker.reload();
        break;
      case 'sign-in':
        void this._connection.signInAsync();
        break;
      case 'open-backup':
        void this._router.navigateByUrl(APP_PATHS.backup);
        break;
      case 'open-tado-checklist':
        void this._sheets.open(TadoChecklistSheetComponent, { ariaLabel: this._s.shell.banner.tadoChecklist.title });
        break;
      case 'open-notice':
        void this._router.navigateByUrl(view.action.path ?? APP_PATHS.settings);
        break;
      default:
        break;
    }
  }
}
