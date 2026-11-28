import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { STRINGS } from '../../../core/strings/strings';
import { SelectComponent, SelectOption, TextFieldComponent } from '../../../shared/ui';
import { INHERIT, PolicyForm } from '../model/policy-form';

// The override-policy fields of S-05b (one room) and S-05c (default for new rooms): the policy type and, for a fixed
// duration, its length (FR-218). Settings-local composition of kit controls; the form logic is in `PolicyForm`.
@Component({
  selector: 'hw-policy-fields',
  imports: [
    ReactiveFormsModule,
    SelectComponent,
    TextFieldComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './policy-fields.component.html',
  styleUrl: './policy-fields.component.less',
})
export class PolicyFieldsComponent {
  protected readonly s = inject(STRINGS).settings;

  public readonly form = input.required<PolicyForm>();
  public readonly typeLabel = input<string | null>(null);
  public readonly typeHint = input<string | null>(null);
  public readonly disabled = input<boolean>(false);
  // A room offers "Use household default" as the first choice; `inheritCurrent` is what the default currently is.
  public readonly allowInherit = input<boolean>(false);
  public readonly inheritCurrent = input<string | null>(null);
  // Message from a server rejection for the duration field.
  public readonly durationServerError = input<string | null>(null);

  private readonly _ownOptions: SelectOption[] = [
    { value: 'until_next_block', label: this.s.policyUntilNextBlock },
    { value: 'fixed_duration', label: this.s.policyFixedDuration },
    { value: 'until_resumed', label: this.s.policyUntilResumed },
  ];
  protected readonly typeOptions = computed<SelectOption[]>(() => {
    if (!this.allowInherit())
      return this._ownOptions;

    const current = this.inheritCurrent();
    return [
      { value: INHERIT, label: current === null ? this.s.policyInherit : this.s.policyInheritCurrently(current) },
      ...this._ownOptions,
    ];
  });
  protected readonly durationErrors = {
    required: this.s.policyDurationRange,
    range: this.s.policyDurationRange,
  };
}
