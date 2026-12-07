import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HeatwiseApiService } from '../../core/api/heatwise-api.service';
import { APP_PATHS } from '../../core/navigation/app-paths';
import { HeatwiseStore } from '../../core/state/heatwise-store';
import { STRINGS } from '../../core/strings/strings';
import { ButtonComponent, HwDialogRef, SheetHeaderComponent, ToastService } from '../../shared/ui';

// FR-013 checklist sheet: the settings to check in the tado° app (docs/08 items 1-5), as plain text. "I've checked
// these" acknowledges the `tado_settings` notice; "Not now" closes without a change.
@Component({
  selector: 'hw-tado-checklist-sheet',
  imports: [
    ButtonComponent,
    SheetHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tado-checklist-sheet.component.html',
  styleUrl: './tado-checklist-sheet.component.less',
})
export class TadoChecklistSheetComponent {
  private readonly _ref = inject<HwDialogRef<boolean>>(HwDialogRef);
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _toast = inject(ToastService);
  private readonly _router = inject(Router);

  protected readonly s = inject(STRINGS).shell.banner.tadoChecklist;
  protected readonly busy = signal(false);

  protected async confirmAsync(): Promise<void> {
    if (this.busy())
      return;

    this.busy.set(true);
    const result = await this._api.ackNoticeAsync('tado_settings');
    if (!result.ok) {
      this.busy.set(false);
      this._toast.show({ message: this.s.ackFailed, tone: 'alert' });
      return;
    }

    // The banner follows the snapshot's notices: fetch it again so it clears at once.
    const state = await this._api.getStateAsync();
    if (state.ok)
      this._store.applySnapshot(state.value);

    this._ref.close(true);
  }

  protected later(): void {
    this._ref.close(false);
  }

  protected openLease(): void {
    this._ref.close(false);
    void this._router.navigateByUrl(APP_PATHS.lease);
  }
}
