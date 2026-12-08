import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { GlobalMode, SettableGlobalMode } from '../../../core/api/models/common';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { ModeCommandService } from '../../../core/state/mode-command.service';
import { RoomCommandService } from '../../../core/state/room-command.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  IconButtonComponent,
  ListRowComponent,
  OptionValue,
  PageHeaderComponent,
  PendingDirective,
  SegmentOption,
  SegmentedControlComponent,
  SkeletonComponent,
  ToastService,
  Tone,
} from '../../../shared/ui';
import { NoRoomsComponent } from '../../setup/no-rooms/no-rooms.component';
import { injectNow } from '../../room/now';
import { RoomTileComponent } from '../room-tile/room-tile.component';

// IR-10: "Heating off · Undo" stays for 8 s.
export const UNDO_MS = 8000;

// S-01 Home (05 § S-01): the global mode (Home | Away | Off) with a one-line caption saying why (presence), "Resume all" while an override exists, one tile per room
// in the admin-defined order, and the settings icon. The single banner slot belongs to the shell. The server decides
// everything shown (IR-01); a mode change is shown at once and rolled back with a toast when it fails (IR-06).
@Component({
  selector: 'hw-home-page',
  imports: [
    IconButtonComponent,
    ListRowComponent,
    NoRoomsComponent,
    PageHeaderComponent,
    PendingDirective,
    RoomTileComponent,
    SegmentedControlComponent,
    SkeletonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './home-page.component.html',
  styleUrl: './home-page.component.less',
})
export class HomePageComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _toast = inject(ToastService);
  private readonly _router = inject(Router);
  private readonly _modeCommands = inject(ModeCommandService);
  private readonly _roomCommands = inject(RoomCommandService);

  private readonly _resumingAll = signal(false);
  private readonly _modeControl = viewChild(SegmentedControlComponent);

  protected readonly s = inject(STRINGS);
  protected readonly now = injectNow();
  protected readonly unit = this._store.unit;
  protected readonly rooms = this._store.orderedRooms;
  protected readonly hasData = this._store.hasData;

  // IR-08 / FR-526 / FR-529: controls work only while live, and only for users who may control.
  protected readonly canAct = computed(() => this._ui.controlsLive() && this._store.canControl());
  // IR-06: the mode being changed to is shown at once; the control pulses in that mode's tone until the server answers.
  protected readonly modeBusy = this._modeCommands.isSending;
  protected readonly modePendingTone = this._modeCommands.pendingTone;
  protected readonly mode = computed<GlobalMode | null>(
    () => this._modeCommands.pendingMode() ?? this._store.global()?.mode ?? null,
  );
  protected readonly modeOptions: SegmentOption[] = [
    { value: 'home', label: this.s.home.modeHome },
    { value: 'away', label: this.s.home.modeAway },
    { value: 'off', label: this.s.home.modeOff },
  ];

  // One line under the control, worded from the server's `reason_text_key` (IR-01: nothing is derived here).
  protected readonly caption = computed<string | null>(() => {
    const global = this._store.global();
    switch (global?.reason_text_key) {
      case 'everyone_away':
        return this.s.home.captionEveryoneAway;
      case 'someone_arriving':
        return this.s.home.captionSomeoneArriving;
      case 'set_manually':
        return this.s.home.captionSetManually;
      default:
        return global?.house_presence === 'arriving' ? this.s.home.captionArriving : null;
    }
  });

  protected readonly overrideCount = computed(() => this._store.roomsWithOverride().length);
  protected readonly showResumeAll = computed(() => this._store.hasOverride());
  protected readonly resumingAll = this._resumingAll.asReadonly();
  // Tone of the command in flight for a room (S-02 may have sent it), shown as pending on its tile.
  protected readonly pendingTone = (roomId: string): Tone | null => this._roomCommands.pendingTone(roomId);

  // IR-13: admins see a dot on the settings icon while prompts (new thermostats, data reset) are pending.
  protected readonly needsAttention = computed(
    () =>
      this._store.isAdmin()
      && (this._store.pendingSuggestions() > 0 || this._store.dataReset() !== null || this._store.notices().length > 0),
  );
  protected readonly settingsLabel = computed(() =>
    this.needsAttention() ? this.s.home.settingsNeedsAttention : this.s.home.settings,
  );

  protected onModeChange(value: OptionValue): void {
    if (value === 'home' || value === 'away' || value === 'off')
      void this.changeModeAsync(value, true);
  }

  protected resumeAll(): void {
    void this.resumeAllAsync();
  }

  protected openSettings(): void {
    void this._router.navigateByUrl(APP_PATHS.settings);
  }

  // Applies at once; Off offers an 8 s Undo and no confirmation (IR-10, IR-12). One mode change at a time.
  private async changeModeAsync(mode: SettableGlobalMode, offerUndo: boolean): Promise<void> {
    const previous = this._store.global()?.mode ?? null;
    if (!this.canAct() || this.modeBusy() || previous === mode)
      return;

    // ModeCommandService owns the optimistic mode, the pending tone, the 10 s timeout and applying the server's global
    // state; one mode change at a time (a second submit resolves with `superseded` and changes nothing).
    const result = await this._modeCommands.submit(mode, {
      send: () => this._api.setModeAsync(mode),
      onRollback: () => {
        this._toast.show({
          message: this.s.home.modeNotChanged(this.modeLabel(previous)),
          tone: 'alert',
        });
        // The control keeps what was clicked until told otherwise; show the unchanged mode again.
        this._modeControl()?.value.set(previous);
      },
    });
    if (!result.ok)
      return;

    if (offerUndo && mode === 'off')
      this.offerUndo(previous);
  }

  private offerUndo(previous: GlobalMode | null): void {
    // Undo restores the mode before Off (IR-10).
    if (previous === null || previous === 'off')
      return;

    this._toast.show({
      message: this.s.home.heatingOff,
      durationMs: UNDO_MS,
      action: {
        label: this.s.home.undo,
        handler: () => void this.changeModeAsync(previous, false),
      },
    });
  }

  private async resumeAllAsync(): Promise<void> {
    if (!this.canAct() || this._resumingAll())
      return;

    this._resumingAll.set(true);
    const result = await this._api.resumeAllAsync();
    this._resumingAll.set(false);
    if (!result.ok)
      this._toast.show({ message: this.s.home.resumeAllFailed, tone: 'alert' });
  }

  private modeLabel(mode: GlobalMode | null): string {
    switch (mode) {
      case 'off':
        return this.s.home.modeOff;
      case 'away':
        return this.s.home.modeAway;
      default:
        return this.s.home.modeHome;
    }
  }
}
