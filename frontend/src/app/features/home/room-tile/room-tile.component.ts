import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TemperatureUnit } from '../../../core/api/models/common';
import { RoomState } from '../../../core/api/models/state';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { STRINGS } from '../../../core/strings/strings';
import {
  ChipComponent,
  IconComponent,
  ReadoutTarget,
  TemperatureReadoutComponent,
  TileComponent,
  Tone,
  readoutCurrentText,
  readoutTargetText,
} from '../../../shared/ui';
import { formatDuration, minutesSince, spokenTarget } from '../../room/room-format';
import {
  GlyphKind,
  allZonesUnavailable,
  isReadingStale,
  isRoomDisabled,
  roomGlyph,
  roomTone,
} from '../../room/room-status';

// One room on S-01 (05 § S-01): name, the temperature readout (current large, effective target smaller and bold on the
// same line), a flame while heating and at most one status glyph (05 § Per-room states). The whole tile is tinted with
// the room's one state tone and shows a pulsing, dulled version of the target tone while a command is in flight (IR-06,
// IR-23). Tap opens S-02. The name is bound as text only (TC-05).
@Component({
  selector: 'hw-room-tile',
  imports: [
    ChipComponent,
    IconComponent,
    TemperatureReadoutComponent,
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
  // The tone of the command in flight for this room (RoomCommandService.pendingTone), or null.
  public readonly pending = input<Tone | null>(null);

  protected readonly link = computed(() => APP_PATHS.room(this.room().room_id));
  protected readonly disabled = computed(() => isRoomDisabled(this.room()));
  protected readonly unavailable = computed(() => allZonesUnavailable(this.room()));
  // 05 § Per-room states: an "Away" / "Arriving" chip from the server reason (IR-01). It sits in the header row so the
  // tile does not grow, and carries no temperature: the readout already shows the effective (away) target.
  protected readonly presenceNote = computed<string | null>(() => {
    const room = this.room();
    if (this.disabled() || this.unavailable())
      return null;

    if (room.reason === 'arriving')
      return this.s.home.tileArriving;

    if (room.reason === 'away')
      return this.s.home.tileAway;

    return null;
  });
  protected readonly glyph = computed(() => roomGlyph(this.room()));
  protected readonly glyphLabel = computed(() => {
    const glyph = this.glyph();
    return glyph === null ? null : this.labelOf(glyph.kind);
  });
  protected readonly stale = computed(() => isReadingStale(this.room(), this.now()));
  // A disabled room shows no target (the tile says "Disabled"); otherwise the server's effective target (IR-01).
  protected readonly readoutTarget = computed<ReadoutTarget>(() =>
    this.disabled() ? null : this.room().effective_target,
  );
  // One accent per state, the same mapping the room dial uses.
  protected readonly tone = computed<Tone>(() => roomTone(this.room()));

  // IR-21: one announcement per tile. It starts with exactly the text the tile shows ("Study 21.0° 20°", "Study 21.0°
  // Disabled"), so the name contains the visible label (WCAG 2.5.3, axe label-content-name-mismatch), then says what the
  // numbers mean.
  protected readonly accessibleName = computed(() => {
    const room = this.room();
    const shown: string[] = [
      room.name,
      readoutCurrentText(room.current_temperature, this.unit(), this.s),
    ];
    const target = readoutTargetText(this.readoutTarget(), this.unit(), this.s);
    if (target !== null)
      shown.push(target);

    if (this.disabled())
      shown.push(this.s.home.disabled);

    const parts: string[] = [
      shown.join(' '),
      `${this.s.home.currentTemperature} ${this.currentSpoken()}`,
    ];
    if (this.disabled()) {
      parts.push(this.s.home.disabled);
    } else {
      parts.push(`${this.s.home.targetTemperature} ${spokenTarget(room.effective_target, this.unit(), this.s)}`);
    }

    const label = this.glyphLabel();
    if (label !== null)
      parts.push(label);

    const presence = this.presenceNote();
    if (presence !== null)
      parts.push(presence);

    if (room.heating)
      parts.push(this.s.home.heating);

    if (this.stale() && room.current_temperature_at !== null) {
      parts.push(
        this.s.home.readingStale(formatDuration(minutesSince(room.current_temperature_at, this.now()), this.s)),
      );
    }

    return this.s.home.tileLabel(parts);
  });

  private currentSpoken(): string {
    const value = this.room().current_temperature;
    return value === null ? this.s.common.unknownTemperature : spokenTarget(value, this.unit(), this.s);
  }

  private labelOf(kind: GlyphKind): string {
    switch (kind) {
      case 'unavailable':
        return this.s.home.glyphUnavailable;
      case 'manual-on-device':
        return this.s.home.glyphManualOnDevice;
      case 'manual-found-on-device':
        return this.s.home.glyphManualFoundOnDevice;
      case 'boost':
        return this.s.home.glyphBoost;
      case 'manual-in-ha':
        return this.s.home.glyphManualInHa;
      case 'manual':
        return this.s.home.glyphManual;
    }
  }
}
