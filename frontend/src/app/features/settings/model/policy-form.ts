import { signal } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { OverridePolicy } from '../../../core/api/models/common';
import {
  POLICY_DURATION_DEFAULT,
  POLICY_DURATION_RANGE,
  policyFromForm,
  policyToForm,
  wholeNumberInRange,
} from './settings-model';

// The type-control value of "Use household default" (stored as a null policy).
export const INHERIT = 'inherit';

// The form model of an override policy (S-05b one room, S-05c default for new rooms, FR-218): the type and, for
// `fixed_duration` only, the duration. The duration control is enabled and validated only while the type needs it,
// so a disabled control never blocks Save and is never sent. MVP types only (no always-revert, FR-219 retired).
export class PolicyForm {
  public readonly type = new FormControl<string | null>('until_next_block', {
    validators: [
      control => Validators.required(control),
    ],
  });
  public readonly duration = new FormControl<number | null>({ value: null, disabled: true });
  public readonly group = new FormGroup({ type: this.type, duration_min: this.duration });

  private readonly _typeSignal = signal<string | null>(this.type.value);
  private readonly _policy = signal<OverridePolicy>({ type: 'until_next_block' });
  private readonly _value = signal<OverridePolicy | null>({ type: 'until_next_block' });
  private readonly _valid = signal<boolean>(true);

  public readonly typeValue = this._typeSignal.asReadonly();
  // The policy the form currently describes, and whether it can be sent (signals so screens can derive `dirty`).
  public readonly policy = this._policy.asReadonly();
  // As `policy`, but `null` while "Use household default" is chosen (a room only).
  public readonly value = this._value.asReadonly();
  public readonly valid = this._valid.asReadonly();

  constructor() {
    this.type.valueChanges.subscribe(value => {
      this._typeSignal.set(value);
      this.syncDuration();
    });
    this.group.events.subscribe(() => this.refresh());
  }

  // Loads a stored policy and marks the group pristine (the form shows the saved state).
  public load(policy: OverridePolicy | null | undefined): void {
    const inherit = policy === null || policy === undefined;
    const value = inherit ? { type: INHERIT, duration_min: null } : policyToForm(policy);
    this.type.setValue(value.type);
    this.duration.setValue(value.duration_min);
    this.syncDuration();
    this.group.markAsPristine();
    this.group.markAsUntouched();
  }

  public setDisabled(disabled: boolean): void {
    if (disabled) {
      this.group.disable({ emitEvent: false });
    } else {
      this.group.enable({ emitEvent: false });
      this.syncDuration();
    }
    // `emitEvent: false` above skips `group.events`, so mirror the signals explicitly: they must never lag the form.
    this.refresh();
  }

  // What to store: `null` for "Use household default", else the policy.
  public toValue(): OverridePolicy | null {
    return this.typeValue() === INHERIT ? null : this.toPolicy();
  }

  public toPolicy(): OverridePolicy {
    const type = this.typeValue();
    switch (type) {
      case 'fixed_duration':
        return policyFromForm({ type, duration_min: this.duration.value });
      case 'until_resumed':
        return policyFromForm({ type, duration_min: null });
      default:
        return policyFromForm({ type: 'until_next_block', duration_min: null });
    }
  }

  private refresh(): void {
    this._policy.set(this.toPolicy());
    this._value.set(this.toValue());
    this._valid.set(this.group.valid);
  }

  private syncDuration(): void {
    if (this.typeValue() === 'fixed_duration') {
      this.duration.setValidators([
        wholeNumberInRange(POLICY_DURATION_RANGE.min, POLICY_DURATION_RANGE.max, 'range'),
      ]);
      if (this.duration.value === null)
        this.duration.setValue(POLICY_DURATION_DEFAULT);

      this.duration.enable();
    } else {
      this.duration.clearValidators();
      this.duration.disable();
    }
    this.duration.updateValueAndValidity();
  }
}

// What the form can express of a stored policy: a fixed duration without minutes shows the default duration, and a
// type the MVP form has no option for (always-revert, retired) shows as "until next schedule change".
function canonical(policy: OverridePolicy): { type: string; duration_min: number | null } {
  switch (policy.type) {
    case 'fixed_duration':
      return { type: policy.type, duration_min: policy.duration_min ?? POLICY_DURATION_DEFAULT };
    case 'until_resumed':
      return { type: policy.type, duration_min: null };
    default:
      return { type: 'until_next_block', duration_min: null };
  }
}

// Compares policies the way the form sees them. `undefined` (a stored policy the server left out) means the same as
// `null`: use the household default. Dirty must reflect real draft-vs-saved differences only.
export function samePolicy(a: OverridePolicy | null | undefined, b: OverridePolicy | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined)
    return (a ?? null) === (b ?? null);

  const left = canonical(a);
  const right = canonical(b);
  return left.type === right.type && left.duration_min === right.duration_min;
}
