import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { IconComponent } from '../icon/icon.component';
import { OptionValue } from '../ui-types';

export interface ActionSheetItem {
  value: OptionValue;
  label: string;
  // Value shown on the right of the item (for example "2 h" or "until 22:00").
  detail?: string;
  disabled?: boolean;
}

export interface ActionSheetData {
  title: string;
  titleId: string;
  items: ActionSheetItem[];
  // The value currently chosen: its item gets a coral check mark and `aria-checked`.
  current: OptionValue | undefined;
  cancelLabel: string;
}

// Content of the action sheet: a raised group whose title line is a 13 pt tertiary text, items 56 tall with a coral
// check on the current one, then a separate Cancel group. Opened with ActionSheetService.
@Component({
  selector: 'hw-action-sheet',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './action-sheet.component.html',
  styleUrl: './action-sheet.component.less',
})
export class ActionSheetComponent {
  private readonly _ref = inject<DialogRef<{ value: OptionValue } | undefined, ActionSheetComponent>>(DialogRef);

  protected readonly strings = inject(STRINGS).kit;
  protected readonly data = inject<ActionSheetData>(DIALOG_DATA);

  protected choose(item: ActionSheetItem): void {
    if (!item.disabled)
      this._ref.close({ value: item.value });
  }

  protected cancel(): void {
    this._ref.close(undefined);
  }
}
