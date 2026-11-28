import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Room } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  OptionValue,
  SelectComponent,
  SelectOption,
  SheetHeaderComponent,
} from '../../../shared/ui';

export interface ChooseRoomSheetData {
  rooms: Room[];
  // Pre-selected room (the suggestion's target room), if any.
  roomId: string | null;
}

export const CHOOSE_ROOM_TITLE_ID = 'hw-choose-room-title';

// "Choose room…" on a new-thermostat prompt (S-06): picks the room the thermostat is added to. Closes with that
// room's UUID, or with nothing when dismissed.
@Component({
  selector: 'hw-choose-room-sheet',
  imports: [
    ButtonComponent,
    SelectComponent,
    SheetHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <hw-sheet-header
      [heading]="s.chooseRoomTitle"
      [headingId]="titleId"
    />
    @if (options().length === 0) {
      <p class="none">{{ s.chooseRoomNone }}</p>
    } @else {
      <hw-select
        [label]="s.chooseRoomLabel"
        [options]="options()"
        [value]="selected()"
        (valueChange)="selected.set($event)"
      />
      <div class="footer">
        <hw-button
          variant="primary"
          [disabled]="selected() === null"
          (click)="confirm()"
        >
          {{ s.chooseRoomConfirm }}
        </hw-button>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }

    .none {
      margin-top: var(--hw-space-3);
      color: var(--hw-text-muted);
    }

    .footer {
      display: flex;
      justify-content: flex-end;
      margin-top: var(--hw-space-4);
    }
  `,
})
export class ChooseRoomSheetComponent {
  private readonly _ref = inject<HwDialogRef<string, ChooseRoomSheetComponent>>(HwDialogRef);
  private readonly _data = inject<ChooseRoomSheetData>(HW_DIALOG_DATA);

  protected readonly s = inject(STRINGS).rooms;
  protected readonly titleId = CHOOSE_ROOM_TITLE_ID;
  protected readonly selected = signal<OptionValue>(this._data.roomId);
  protected readonly options = computed<SelectOption[]>(() =>
    this._data.rooms.map(room => ({ value: room.id, label: room.name })),
  );

  protected confirm(): void {
    const id = this.selected();
    if (typeof id === 'string')
      this._ref.close(id);
  }
}
