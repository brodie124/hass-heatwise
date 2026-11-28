import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Suggestion } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import { ButtonComponent, IconComponent, TileComponent } from '../../../shared/ui';

// One new-thermostat prompt (S-06, 04 § New-device detection). Three shapes:
//  - add_to_room: "New thermostat in Bedroom: add to a room?" with Add to "Bedroom", Choose room…, New room, Ignore.
//  - new_room with an area: "New thermostat in Landing" with Choose room…, New room, Ignore.
//  - new_room without an area (area_id null): "New thermostat: Study TRV" with Create room "Study TRV",
//    Choose room… and Ignore (design decision: Area handling, 2026-11-22).
// The card only emits what the admin chose; the page sends the command. Names are bound as text (TC-05).
@Component({
  selector: 'hw-suggestion-card',
  imports: [
    ButtonComponent,
    IconComponent,
    TileComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './suggestion-card.component.html',
  styleUrl: './suggestion-card.component.less',
})
export class SuggestionCardComponent {
  protected readonly s = inject(STRINGS).rooms;

  public readonly suggestion = input.required<Suggestion>();
  // Name of the suggestion's target room (kind add_to_room), when known.
  public readonly targetRoomName = input<string | null>(null);
  public readonly disabled = input<boolean>(false);
  public readonly busy = input<boolean>(false);

  public readonly addToTarget = output<void>();
  public readonly chooseRoom = output<void>();
  public readonly createRoom = output<void>();
  public readonly ignore = output<void>();

  protected readonly deviceName = computed(() => {
    const suggestion = this.suggestion();
    return suggestion.device_name ?? suggestion.entity_name ?? suggestion.entity_id;
  });
  protected readonly hasArea = computed(() => this.suggestion().area_id !== null);
  protected readonly areaName = computed(() => this.suggestion().area_name ?? this.suggestion().area_id ?? '');
  protected readonly canAddToTarget = computed(
    () => this.suggestion().kind === 'add_to_room' && this.targetRoomName() !== null,
  );
  protected readonly title = computed(() => {
    if (!this.hasArea())
      return this.s.suggestionNoAreaTitle(this.deviceName());

    return this.suggestion().kind === 'add_to_room'
      ? this.s.suggestionAddToRoomTitle(this.areaName())
      : this.s.suggestionNewRoomAreaTitle(this.areaName());
  });
  // With no area the create button names the room that will be created (the device name).
  protected readonly createLabel = computed(() =>
    this.hasArea() ? this.s.newRoom : this.s.createRoomNamed(this.deviceName()),
  );
}
