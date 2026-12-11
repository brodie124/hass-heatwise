import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { OverrideEnd } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  IconButtonComponent,
  IconComponent,
  ListGroupComponent,
  ListRowComponent,
} from '../../../shared/ui';
import { MAX_DURATION_MIN, MIN_DURATION_MIN } from './end-choice';
import { KeepOption, customStart, endOf, optionOf, stepCustom } from './keep-until';

export interface KeepUntilSheetData {
  title: string;
  titleId: string;
  choice: OverrideEnd;
  // The time each choice ends at, shown on the right ("22:00"); empty when unknown.
  details: { next: string; hour: string; two_hours: string };
  // "2 h 30 min".
  formatDuration: (minutes: number) => string;
}

interface Item {
  option: Exclude<KeepOption, 'custom'>;
  label: string;
}

// The action sheet of the Room screen: Next schedule change, For 1 hour, For 2 hours, I change it, then Custom with a
// − duration + stepper (5 min to 12 h). − and + keep the sheet open; choosing Custom applies the length shown.
@Component({
  selector: 'hw-keep-until-sheet',
  imports: [
    ButtonComponent,
    IconButtonComponent,
    IconComponent,
    ListGroupComponent,
    ListRowComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './keep-until-sheet.component.html',
  styleUrl: './keep-until-sheet.component.less',
})
export class KeepUntilSheetComponent {
  private readonly _ref = inject<HwDialogRef<OverrideEnd | undefined>>(HwDialogRef);

  protected readonly data = inject<KeepUntilSheetData>(HW_DIALOG_DATA);
  protected readonly s = inject(STRINGS);
  protected readonly current = optionOf(this.data.choice);
  protected readonly customMin = signal(customStart(this.data.choice));
  protected readonly items: Item[] = [
    { option: 'next', label: this.s.room.keepNext },
    { option: 'hour', label: this.s.room.keepOneHour },
    { option: 'two_hours', label: this.s.room.keepTwoHours },
    { option: 'ever', label: this.s.room.keepIChange },
  ];

  protected detail(option: Item['option']): string {
    return option === 'ever' ? '' : this.data.details[option];
  }

  // The accessible name of a choice: its label, when it ends, and whether it is the current one.
  protected nameOf(item: Item): string {
    const parts = [
      item.label,
      this.detail(item.option),
      this.current === item.option ? this.s.room.keepSelected : '',
    ];
    return parts.filter(part => part !== '').join(', ');
  }

  protected choose(option: KeepOption): void {
    this._ref.close(endOf(option, this.customMin()));
  }

  protected shorter(): void {
    this.customMin.update(minutes => stepCustom(minutes, -1));
  }

  protected longer(): void {
    this.customMin.update(minutes => stepCustom(minutes, 1));
  }

  protected canShorter(): boolean {
    return this.customMin() > MIN_DURATION_MIN;
  }

  protected canLonger(): boolean {
    return this.customMin() < MAX_DURATION_MIN;
  }

  protected cancel(): void {
    this._ref.close(undefined);
  }
}
