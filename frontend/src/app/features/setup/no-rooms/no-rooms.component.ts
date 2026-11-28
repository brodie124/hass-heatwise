import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { ButtonComponent, EmptyStateComponent, ListRowComponent, ToastService } from '../../../shared/ui';
import { ImportAreasService } from '../../rooms/import-areas/import-areas.service';

// S-08 "no rooms" (05 § S-08), the Home empty state. Admins: "Add your first room" with Import from areas and Create
// room, the one-area-per-room hint, and a link to the new-thermostat prompts when thermostats without an area (or any
// other pending suggestion) are waiting (S-06). Non-admins: "No rooms yet. Ask a Home Assistant administrator to add
// them." (IR-13). Admin buttons are disabled while the UI is not live (IR-08).
@Component({
  selector: 'hw-no-rooms',
  imports: [
    ButtonComponent,
    EmptyStateComponent,
    ListRowComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (isAdmin()) {
      <hw-empty-state
        icon="home"
        [heading]="s.noRoomsTitle"
        [message]="s.noRoomsAdminHint"
      >
        <hw-button
          class="import-areas"
          variant="primary"
          [disabled]="!live()"
          (click)="importAsync()"
        >
          {{ s.importFromAreas }}
        </hw-button>
        <hw-button
          class="create-room"
          variant="secondary"
          icon="plus"
          [disabled]="!live()"
          (click)="createRoom()"
        >
          {{ s.createRoom }}
        </hw-button>
      </hw-empty-state>
      @if (pending() > 0) {
        <hw-list-row
          class="new-thermostats"
          icon="info"
          [text]="s.newThermostats"
          [secondary]="s.newThermostatsRow(pending())"
          [routerLink]="paths.manageRooms"
        />
      }
    } @else {
      <hw-empty-state
        icon="home"
        [heading]="s.noRoomsNonAdmin"
      />
    }
  `,
  styles: `
    :host {
      display: block;
      padding: var(--hw-space-6) var(--hw-space-4);
    }
  `,
})
export class NoRoomsComponent {
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _router = inject(Router);
  private readonly _imports = inject(ImportAreasService);
  private readonly _toast = inject(ToastService);

  protected readonly s = inject(STRINGS).setup;
  protected readonly rooms = inject(STRINGS).rooms;
  protected readonly paths = APP_PATHS;
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly pending = computed(() => this._store.pendingSuggestions());

  protected async importAsync(): Promise<void> {
    const created = await this._imports.openAsync();
    if (created > 0)
      this._toast.show({ message: this.rooms.importDone(created), tone: 'neutral' });
  }

  protected createRoom(): void {
    void this._router.navigateByUrl(APP_PATHS.newRoom);
  }
}
