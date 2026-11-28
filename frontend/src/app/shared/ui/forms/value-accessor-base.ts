import { inject, signal } from '@angular/core';
import { ControlValueAccessor, NgControl } from '@angular/forms';

// Shared Reactive Forms plumbing for the kit's form controls. The accessor is attached through
// `NgControl.valueAccessor` (not NG_VALUE_ACCESSOR) so a control can also read its own NgControl
// (for error display) without a circular dependency.
export abstract class ValueAccessorBase<T> implements ControlValueAccessor {
  protected readonly ngControl = inject(NgControl, { self: true, optional: true });
  protected readonly cvaDisabled = signal<boolean>(false);

  protected onChange: (value: T) => void = () => undefined;
  protected onTouched: () => void = () => undefined;

  constructor() {
    if (this.ngControl)
      this.ngControl.valueAccessor = this;
  }

  public writeValue(value: T | null): void {
    this.applyValue(value);
  }

  public registerOnChange(fn: (value: T) => void): void {
    this.onChange = fn;
  }

  public registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  public setDisabledState(isDisabled: boolean): void {
    this.cvaDisabled.set(isDisabled);
  }

  protected abstract applyValue(value: T | null): void;
}
