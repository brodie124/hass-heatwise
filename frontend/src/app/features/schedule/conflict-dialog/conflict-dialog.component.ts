import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { ButtonComponent, HwDialogRef } from '../../../shared/ui';

export type ConflictChoice = 'reload' | 'overwrite';

export const CONFLICT_TITLE_ID = 'hw-schedule-conflict-title';
export const CONFLICT_MESSAGE_ID = 'hw-schedule-conflict-message';

// revision_conflict on Save (S-03 Concurrent edits): "This schedule was changed elsewhere" with Reload and Overwrite.
// Both choices lose something (the user's edits, or the other change), so Overwrite uses the destructive style and
// the initial focus is on "Keep editing" (IR-11). Closing without a choice (Escape, Back) keeps the draft.
@Component({
  selector: 'hw-schedule-conflict-dialog',
  imports: [
    ButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './conflict-dialog.component.html',
  styleUrl: './conflict-dialog.component.less',
})
export class ConflictDialogComponent {
  private readonly _ref = inject<HwDialogRef<ConflictChoice | null, ConflictDialogComponent>>(HwDialogRef);

  protected readonly s = inject(STRINGS).schedule;
  protected readonly titleId = CONFLICT_TITLE_ID;
  protected readonly messageId = CONFLICT_MESSAGE_ID;

  protected choose(choice: ConflictChoice | null): void {
    this._ref.close(choice);
  }
}
