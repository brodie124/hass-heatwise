import { ChangeDetectionStrategy, Component, ElementRef, input, output, viewChild } from '@angular/core';
import { ButtonComponent, ButtonVariant } from '../button/button.component';
import { IconName } from '../icon/icons';

// A button that opens the file picker. The native <input type="file"> stays hidden and out of the tab order; the
// kit button is the one control (IR-20, IR-22). Emits the chosen file, or null when the picker was cancelled.
@Component({
  selector: 'hw-file-button',
  imports: [
    ButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './file-button.component.html',
  styleUrl: './file-button.component.less',
})
export class FileButtonComponent {
  private readonly _picker = viewChild.required<ElementRef<HTMLInputElement>>('picker');

  public readonly accept = input<string>('');
  public readonly variant = input<ButtonVariant>('secondary');
  public readonly icon = input<IconName | null>(null);
  public readonly disabled = input<boolean>(false);

  public readonly fileChosen = output<File | null>();

  protected open(): void {
    this._picker().nativeElement.click();
  }

  protected changed(): void {
    const element = this._picker().nativeElement;
    const file = element.files?.[0] ?? null;
    this.fileChosen.emit(file);
    // The same file can be picked again afterwards (the File object stays valid for the caller).
    element.value = '';
  }
}
