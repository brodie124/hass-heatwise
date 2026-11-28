import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { OverrideEnd, OverrideEndType } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import {
  ButtonComponent,
  HW_DIALOG_DATA,
  HwDialogRef,
  OptionValue,
  SegmentOption,
  SegmentedControlComponent,
  SheetHeaderComponent,
  TextFieldComponent,
} from '../../../shared/ui';
import {
  MAX_DURATION_MIN,
  MIN_DURATION_MIN,
  PRESET_DURATIONS_MIN,
  isPresetDuration,
  isValidDuration,
} from './end-choice';

export interface DurationSheetData {
  choice: OverrideEnd;
}

const CUSTOM = 'custom';

// IR-26 sheet: Until next schedule change / For … (1 h, 2 h, 3 h, Custom 15–720 min) / Until I resume. The user picks
// a draft and applies it; Escape, backdrop and Back (NAV-08) close it without a change.
@Component({
  selector: 'hw-duration-sheet',
  imports: [
    ButtonComponent,
    ReactiveFormsModule,
    SegmentedControlComponent,
    SheetHeaderComponent,
    TextFieldComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './duration-sheet.component.html',
  styleUrl: './duration-sheet.component.less',
})
export class DurationSheetComponent {
  private readonly _ref = inject<HwDialogRef<OverrideEnd>>(HwDialogRef);
  private readonly _data = inject<DurationSheetData>(HW_DIALOG_DATA);

  protected readonly s = inject(STRINGS);

  protected readonly type = signal<OptionValue>(this._data.choice.type);
  protected readonly durationKey = signal<OptionValue>(this.initialDurationKey());
  protected readonly custom = new FormControl<number | null>(this.initialCustom(), [
    control => Validators.required(control),
    Validators.min(MIN_DURATION_MIN),
    Validators.max(MAX_DURATION_MIN),
    Validators.pattern(/^\d+$/),
  ]);
  protected readonly customErrors = {
    required: this.s.room.endCustomRange,
    min: this.s.room.endCustomRange,
    max: this.s.room.endCustomRange,
    pattern: this.s.room.endCustomRange,
  };

  protected readonly typeOptions: SegmentOption[] = [
    { value: 'until_next_block', label: this.s.room.endTypeNextBlock },
    { value: 'fixed_duration', label: this.s.room.endTypeFor },
    { value: 'until_resumed', label: this.s.room.endTypeResume },
  ];
  protected readonly durationOptions: SegmentOption[] = [
    { value: '60', label: this.s.room.endDuration1h },
    { value: '120', label: this.s.room.endDuration2h },
    { value: '180', label: this.s.room.endDuration3h },
    { value: CUSTOM, label: this.s.room.endDurationCustom },
  ];

  protected readonly isFixed = computed(() => this.type() === 'fixed_duration');
  protected readonly isCustom = computed(() => this.isFixed() && this.durationKey() === CUSTOM);
  // Tracks the custom field so Apply follows its validity.
  private readonly _customValue = signal<number | null>(this.custom.value);
  protected readonly canApply = computed(() => !this.isCustom() || isValidDuration(this._customValue()));

  constructor() {
    this.custom.valueChanges.subscribe(value => this._customValue.set(value));
  }

  protected setType(value: OptionValue): void {
    this.type.set(value);
  }

  protected setDuration(value: OptionValue): void {
    this.durationKey.set(value);
    this.custom.markAsTouched();
  }

  protected apply(): void {
    if (!this.canApply())
      return;

    const type = this.type() as OverrideEndType;
    if (type !== 'fixed_duration') {
      this._ref.close({ type });
      return;
    }

    const key = this.durationKey();
    const minutes = key === CUSTOM ? this._customValue() : Number(key);
    if (isValidDuration(minutes))
      this._ref.close({ type: 'fixed_duration', duration_min: minutes });
  }

  private initialDurationKey(): OptionValue {
    const choice = this._data.choice;
    if (choice.type !== 'fixed_duration' || choice.duration_min === undefined)
      return '120';

    return isPresetDuration(choice.duration_min) ? String(choice.duration_min) : CUSTOM;
  }

  private initialCustom(): number | null {
    const choice = this._data.choice;
    if (
      choice.type === 'fixed_duration'
      && choice.duration_min !== undefined
      && !PRESET_DURATIONS_MIN.includes(choice.duration_min)
    )
      return choice.duration_min;

    return null;
  }
}
