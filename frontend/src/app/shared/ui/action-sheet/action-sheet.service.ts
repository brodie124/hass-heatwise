import { Injectable, inject } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { BottomSheetService } from '../bottom-sheet/bottom-sheet.service';
import { OptionValue } from '../ui-types';
import { ActionSheetComponent, ActionSheetData, ActionSheetItem } from './action-sheet.component';

export interface ActionSheetOptions {
  title: string;
  items: ActionSheetItem[];
  // The value currently chosen (marked with a check). Omit when nothing is chosen.
  current?: OptionValue;
  cancelLabel?: string;
}

let nextId = 0;

// Opens an action sheet for a choice ("Keep this until": Next schedule change, For 1 hour, ...). Resolves with
// `{ value }` of the chosen item, or `undefined` when cancelled (Cancel, scrim tap, Escape, Back). Wrapping the value
// lets `null` be a valid choice.
@Injectable({ providedIn: 'root' })
export class ActionSheetService {
  private readonly _sheets = inject(BottomSheetService);
  private readonly _strings = inject(STRINGS);

  public async chooseAsync(options: ActionSheetOptions): Promise<{ value: OptionValue } | undefined> {
    const titleId = `hw-action-sheet-title-${nextId++}`;
    const data: ActionSheetData = {
      title: options.title,
      titleId,
      items: options.items,
      current: options.current,
      cancelLabel: options.cancelLabel ?? this._strings.kit.cancel,
    };
    const ref = this._sheets.open<ActionSheetComponent, { value: OptionValue } | undefined, ActionSheetData>(
      ActionSheetComponent,
      { data, ariaLabelledBy: titleId, panelClass: 'hw-action-sheet-pane', autoFocus: '[aria-checked="true"], .item' },
    );
    return this._sheets.closedAsync(ref);
  }
}
