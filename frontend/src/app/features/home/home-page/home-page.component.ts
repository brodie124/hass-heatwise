import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { GlobalMode, SettableGlobalMode, Target } from '../../../core/api/models/common';
import { RoomState } from '../../../core/api/models/state';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { ModeCommandService } from '../../../core/state/mode-command.service';
import { RoomCommandService } from '../../../core/state/room-command.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  ButtonComponent,
  IconComponent,
  LargeTitleComponent,
  OptionValue,
  PendingDirective,
  SegmentOption,
  SegmentedControlComponent,
  SkeletonComponent,
  ToastService,
  Tone,
} from '../../../shared/ui';
import { NoRoomsComponent } from '../../setup/no-rooms/no-rooms.component';
import { injectNow } from '../../room/now';
import { hasResumableOverride } from '../room-tile/room-card-status';
import { RoomTileComponent } from '../room-tile/room-tile.component';

// IR-10: "Heating off · Undo" stays for 8 s.
export const UNDO_MS = 8000;

// S-01 Home (05 § S-01, redesign Home.html): large title with the settings link, the global mode (Home | Away | Off) with a caption saying where it came from, "N rooms on manual" with Resume all from two manual rooms on, one card per room
// in the admin-defined order, and the settings icon. The single banner slot belongs to the shell. The server decides
// everything shown (IR-01); a mode change is shown at once and rolled back with a toast when it fails (IR-06).
@Component({
  selector: 'hw-home-page',
  imports: [
    ButtonComponent,
    IconComponent,
    LargeTitleComponent,
    NoRoomsComponent,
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
  private readonly _modeCommands = inject(ModeCommandService);
  private readonly _roomCommands = inject(RoomCommandService);

  private readonly _resumingAll = signal(false);
  private readonly _switchingAutomatic = signal(false);
  private readonly _modeControl = viewChild(SegmentedControlComponent);

  protected readonly s = inject(STRINGS);
  protected readonly now = injectNow();
  protected readonly unit = this._store.unit;
  protected readonly timeZone = this._store.timeZone;
  protected readonly settingsLink = APP_PATHS.settings;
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

  // One line under the control, worded from the server's `reason_text_key` and `mode_source` (IR-01: nothing is derived
  // here). "Use automatic" sits beside the manual caption (see `useAutomaticLabel`).
  protected readonly caption = computed<string | null>(() => {
    const global = this._store.global();
    if (global === null)
      return null;

    switch (global.reason_text_key) {
      case 'everyone_away':
        return this.s.home.captionEveryoneAway;
      case 'someone_arriving':
        return this.s.home.captionSomeoneArriving;
      case 'set_manually':
        return this.s.home.captionSetManually;
      default:
        break;
    }

    if (global.mode_source === 'manual')
      return this.s.home.captionSetManually;

    return global.house_presence === 'arriving' ? this.s.home.captionArriving : this.s.home.captionAutomatic;
  });

  // "Use automatic" ends the manual hold (`heatwise/mode/auto`, FR-312): offered exactly while the caption says "Set
  // manually", and only to users who may control (same rule as the mode control itself).
  protected readonly useAutomaticLabel = computed<string | null>(() =>
    this.canAct() && this.caption() === this.s.home.captionSetManually ? this.s.home.useAutomatic : null,
  );
  protected readonly switchingAutomatic = this._switchingAutomatic.asReadonly();

  // Rooms with a manual change or Boost in force (the rule of each card's Resume schedule row).
  protected readonly overrideCount = computed(() => this.rooms().filter(room => hasResumableOverride(room)).length);
  // "N rooms on manual" + Resume all from two rooms on; a single manual room has its own Resume schedule row.
  protected readonly showResumeAll = computed(() => this.overrideCount() >= 2);
  protected readonly resumingAll = this._resumingAll.asReadonly();
  // Tone of the command in flight for a room (S-02 may have sent it), shown as pending on its tile.
  protected readonly pendingTone = (roomId: string): Tone | null => this._roomCommands.pendingTone(roomId);
  protected readonly pendingTarget = (roomId: string): Target | null =>
    this._roomCommands.optimisticValue<Target>(roomId) ?? null;

  // IR-13: admins see the alert dot on the settings icon while prompts (new thermostats, data reset) are pending.
  protected readonly needsAttention = computed(
    () =>
      this._store.isAdmin()
      && (this._store.pendingSuggestions() > 0 || this._store.dataReset() !== null || this._store.notices().length > 0),
  );

  protected onModeChange(value: OptionValue): void {
    if (value === 'home' || value === 'away' || value === 'off')
      void this.changeModeAsync(value, true);
  }

  protected useAutomatic(): void {
    void this.useAutomaticAsync();
  }

  protected resumeAll(): void {
    void this.resumeAllAsync();
  }

  protected resumeRoom(room: RoomState): void {
    void this.resumeRoomAsync(room);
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

  private async resumeRoomAsync(room: RoomState): Promise<void> {
    if (!this.canAct())
      return;

    // Resume heads for the schedule: the neutral tone.
    await this._roomCommands.submit(room.room_id, {
      pendingTone: 'neutral',
      send: () => this._api.resumeRoomAsync(room.room_id),
      onRollback: () => this._toast.show({ message: this.s.home.resumeRoomFailed(room.name), tone: 'alert' }),
    });
  }

  // The caption and mode change when the server's global state arrives; the control pulses meanwhile (IR-06).
  private async useAutomaticAsync(): Promise<void> {
    if (!this.canAct() || this.modeBusy() || this._switchingAutomatic())
      return;

    this._switchingAutomatic.set(true);
    const result = await this._api.setModeAutoAsync();
    this._switchingAutomatic.set(false);
    if (result.ok)
      this._store.applyGlobalState(result.value.global_state);
    else
      this._toast.show({ message: this.s.home.useAutomaticFailed, tone: 'alert' });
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
