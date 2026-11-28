import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { ButtonComponent, HwDialogRef } from '../../../shared/ui';

export type RoomConflictChoice = 'reload' | 'overwrite';

export const ROOM_CONFLICT_TITLE_ID = 'hw-room-conflict-title';
export const ROOM_CONFLICT_MESSAGE_ID = 'hw-room-conflict-message';

// `revision_conflict` on Save (04 § Conventions): "This room was changed elsewhere" with Reload and Overwrite. Both
// lose something (the user's edits, or the other change), so Overwrite uses the destructive style and the initial
// focus is on "Keep editing" (IR-11). Closing without a choice (Escape, Back) keeps the draft.
@Component({
  selector: 'hw-room-conflict-dialog',
  imports: [
    ButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2
      class="title"
      [id]="titleId"
    >
      {{ s.conflictTitle }}
    </h2>
    <p
      class="message"
      [id]="messageId"
    >
      {{ s.conflictMessage }}
    </p>
    <div class="actions">
      <hw-button
        data-hw-initial-focus
        variant="secondary"
        (click)="choose(null)"
      >
        {{ s.conflictKeep }}
      </hw-button>
      <hw-button
        variant="secondary"
        (click)="choose('reload')"
      >
        {{ s.conflictReload }}
      </hw-button>
      <hw-button
        variant="danger"
        (click)="choose('overwrite')"
      >
        {{ s.conflictOverwrite }}
      </hw-button>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    .title {
      font-size: var(--hw-font-size-lg);
      font-weight: var(--hw-font-weight-bold);
    }

    .message {
      margin-top: var(--hw-space-3);
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: var(--hw-space-3);
      margin-top: var(--hw-space-5);
    }
  `,
})
export class RoomConflictDialogComponent {
  private readonly _ref = inject<HwDialogRef<RoomConflictChoice | null, RoomConflictDialogComponent>>(HwDialogRef);

  protected readonly s = inject(STRINGS).rooms;
  protected readonly titleId = ROOM_CONFLICT_TITLE_ID;
  protected readonly messageId = ROOM_CONFLICT_MESSAGE_ID;

  protected choose(choice: RoomConflictChoice | null): void {
    this._ref.close(choice);
  }
}
