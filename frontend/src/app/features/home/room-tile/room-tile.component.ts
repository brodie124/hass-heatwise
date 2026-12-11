import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Target, TemperatureUnit } from '../../../core/api/models/common';
import { RoomState } from '../../../core/api/models/state';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { STRINGS } from '../../../core/strings/strings';
import {
  ChipComponent,
  HumidityComponent,
  IconComponent,
  ListRowComponent,
  PendingDotComponent,
  TileComponent,
  Tone,
} from '../../../shared/ui';
import { formatDuration, formatTarget, minutesSince } from '../../room/room-format';
import { allZonesUnavailable, isReadingStale, isRoomDisabled } from '../../room/room-status';
import { cardChip, cardStatus, hasResumableOverride } from './room-card-status';

// One room on S-01 (docs/design/redesign/screens/Home.html): name with chips and a chevron, the current temperature at
// 56/300, the status line with humidity (or the stale clock) on the right. The whole card (except the Resume row) is a
// link to the room. The card turns warm only while the room is heating (current below target, not while a change is
// pending). Manual rooms get a full-width "Resume schedule" row. The name is bound as text only (TC-05).
@Component({
  selector: 'hw-room-tile',
  imports: [
    ChipComponent,
    HumidityComponent,
    IconComponent,
    ListRowComponent,
    PendingDotComponent,
    TileComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-tile.component.html',
  styleUrl: './room-tile.component.less',
})
export class RoomTileComponent {
  protected readonly s = inject(STRINGS);

  public readonly room = input.required<RoomState>();
  public readonly unit = input<TemperatureUnit>('°C');
  public readonly now = input<number>(Date.now());
  public readonly timeZone = input<string | null>(null);
  // A command for this room is in flight (RoomCommandService.pendingTone is not null): shown as a pending change.
  public readonly pending = input<Tone | null>(null);
  // The target that command is sending (RoomCommandService optimistic value): "Setting to X°" names it, not the old target.
  public readonly pendingTarget = input<Target | null>(null);
  // Controls are live and the user may control (IR-08, FR-529): the Resume row is disabled otherwise.
  public readonly canAct = input<boolean>(false);
  // The Resume schedule row was tapped.
  public readonly resumeSchedule = output<void>();

  protected readonly link = computed(() => APP_PATHS.room(this.room().room_id));
  protected readonly disabled = computed(() => isRoomDisabled(this.room()));
  protected readonly unavailable = computed(() => !this.disabled() && allZonesUnavailable(this.room()));
  protected readonly pendingRoom = computed<RoomState>(() => {
    const room = this.room();
    const target = this.pendingTarget();
    return this.pending() !== null && target !== null ? { ...room, effective_target: target } : room;
  });
  protected readonly status = computed(() =>
    cardStatus(this.pendingRoom(), this.s, {
      unit: this.unit(),
      timeZone: this.timeZone(),
      now: this.now(),
      // A Resume command heads for the schedule (neutral tone) and sets no target; only target-setting commands
      // (override, Boost, Off) read as "Setting to X°".
      commandInFlight: this.pending() !== null && this.pending() !== 'neutral',
    }),
  );
  protected readonly chip = computed(() => cardChip(this.room(), this.s));
  // The neutral presence chip (Arriving / Away): hidden for unavailable and disabled rooms.
  protected readonly presence = computed<string | null>(() => {
    const room = this.room();
    if (this.disabled() || this.unavailable())
      return null;

    if (room.reason === 'arriving')
      return this.s.home.tileArriving;

    return room.reason === 'away' ? this.s.home.tileAway : null;
  });
  protected readonly stale = computed(
    () => !this.disabled() && !this.unavailable() && isReadingStale(this.room(), this.now()),
  );
  protected readonly staleAge = computed(() => {
    const at = this.room().current_temperature_at;
    return at === null ? '' : formatDuration(minutesSince(at, this.now()), this.s);
  });
  protected readonly current = computed(() => {
    const value = this.room().current_temperature;
    if (this.unavailable() || value === null)
      return '–';

    return formatTarget(value, this.unit(), this.s, 'fixed');
  });
  protected readonly currentMuted = computed(
    () => !this.status().hasTarget || this.stale() || this.unavailable() || this.room().current_temperature === null,
  );
  protected readonly humidity = computed<number | null>(() =>
    this.unavailable() || this.stale() || this.disabled() ? null : this.room().humidity,
  );
  // Resume schedule: whenever an override is in force and the room is enabled, whatever the chips show (Off, unavailable):
  // it is the only way to resume a room whose chip is hidden.
  protected readonly showResume = computed(() => hasResumableOverride(this.room()));

  // IR-21: one announcement per card, starting with the room name (the visible text), ending with the action.
  protected readonly accessibleName = computed(() => {
    const room = this.room();
    const status = this.status();
    const parts: string[] = [
      room.name,
      this.unavailable() || room.current_temperature === null
        ? this.s.home.noReading
        : this.s.home.currentDegrees(formatTarget(room.current_temperature, this.unit(), this.s, 'fixed').replace('°', '')),
    ];
    if (this.stale())
      parts.push(this.s.home.readingOldLabel(this.staleAge()));

    const chip = this.chip();
    if (chip !== null)
      parts.push(chip.spoken);

    const presence = room.reason === 'arriving' ? this.s.home.spokenPresenceArriving : this.s.home.spokenPresenceAway;
    if (this.presence() !== null)
      parts.push(presence);

    parts.push(`${status.lead}${status.rest}`);
    return `${this.s.home.tileLabel(parts)}. ${this.s.home.openRoom}`;
  });

  protected onResume(): void {
    this.resumeSchedule.emit();
  }
}
