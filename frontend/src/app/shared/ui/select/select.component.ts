import { CdkConnectedOverlay, CdkOverlayOrigin } from '@angular/cdk/overlay';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { FormControlDirective } from '../form-field/form-control.directive';
import { FormFieldComponent } from '../form-field/form-field.component';
import { ValueAccessorBase } from '../forms/value-accessor-base';
import { IconComponent } from '../icon/icon.component';
import { OptionValue, SelectOption } from '../ui-types';

let nextSelectId = 0;

// Single-select with a CDK overlay listbox. The trigger is a combobox button; the open list is focused and
// uses aria-activedescendant, arrow keys / Home / End / typeahead-free Enter / Space / Escape / Tab.
@Component({
  selector: 'hw-select',
  imports: [
    CdkConnectedOverlay,
    CdkOverlayOrigin,
    FormFieldComponent,
    FormControlDirective,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './select.component.html',
  styleUrl: './select.component.less',
})
export class SelectComponent extends ValueAccessorBase<OptionValue> {
  private readonly _injector = inject(Injector);
  private readonly _uid = nextSelectId++;
  private readonly _trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');

  protected readonly strings = inject(STRINGS).kit;
  protected readonly listId = `hw-select-list-${this._uid}`;

  public readonly label = input.required<string>();
  public readonly hint = input<string | null>(null);
  public readonly options = input.required<SelectOption[]>();
  public readonly placeholder = input<string | null>(null);
  public readonly required = input<boolean>(false);
  public readonly disabled = input<boolean>(false);
  public readonly errors = input<Record<string, string>>({});
  public readonly serverError = input<string | null>(null);

  public readonly value = model<OptionValue>(null);

  protected readonly isOpen = signal<boolean>(false);
  protected readonly activeIndex = signal<number>(-1);
  protected readonly triggerWidth = signal<number>(0);

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());
  protected readonly control = computed(() => this.ngControl?.control ?? null);
  protected readonly selected = computed(() => this.options().find(option => option.value === this.value()) ?? null);
  protected readonly activeId = computed(() => (this.activeIndex() >= 0 ? this.optionId(this.activeIndex()) : null));

  protected optionId(index: number): string {
    return `${this.listId}-option-${index}`;
  }

  protected toggle(): void {
    if (this.isOpen())
      this.close();
    else
      this.open();
  }

  protected open(): void {
    if (this.isDisabled() || this.isOpen())
      return;

    this.triggerWidth.set(this._trigger()?.nativeElement.offsetWidth ?? 0);
    const selectedIndex = this.options().findIndex(option => option.value === this.value());
    this.activeIndex.set(selectedIndex >= 0 ? selectedIndex : this.nextEnabled(-1, 1));
    this.isOpen.set(true);
    afterNextRender(() => document.getElementById(this.listId)?.focus(), { injector: this._injector });
  }

  protected close(restoreFocus = true): void {
    if (!this.isOpen())
      return;

    this.isOpen.set(false);
    this.onTouched();
    if (restoreFocus)
      this._trigger()?.nativeElement.focus();
  }

  protected pick(index: number): void {
    const option = this.options()[index];
    if (!option || option.disabled)
      return;

    this.value.set(option.value);
    this.onChange(option.value);
    this.close();
  }

  protected handleTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.open();
    }
  }

  protected handleListKeydown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowDown':
        this.activeIndex.set(this.nextEnabled(this.activeIndex(), 1));
        break;
      case 'ArrowUp':
        this.activeIndex.set(this.nextEnabled(this.activeIndex(), -1));
        break;
      case 'Home':
        this.activeIndex.set(this.nextEnabled(-1, 1));
        break;
      case 'End':
        this.activeIndex.set(this.nextEnabled(this.options().length, -1));
        break;
      case 'Enter':
      case ' ':
        this.pick(this.activeIndex());
        break;
      case 'Escape':
        this.close();
        break;
      case 'Tab':
        this.close(false);
        return;
      default:
        return;
    }

    event.preventDefault();
  }

  protected override applyValue(value: OptionValue): void {
    this.value.set(value);
  }

  private nextEnabled(from: number, step: 1 | -1): number {
    const options = this.options();
    for (let i = from + step; i >= 0 && i < options.length; i += step) {
      if (!options[i].disabled)
        return i;
    }

    return from >= 0 && from < options.length ? from : -1;
  }
}
