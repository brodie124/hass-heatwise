import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';
import { Tone } from '../ui-types';

// Small status / filter label. Always text (+ optional icon), tone is only a tint (IR-23). With `interactive` it is
// a real toggle button (aria-pressed) whose hit area is padded up to 48 px (IR-20).
@Component({
  selector: 'hw-chip',
  imports: [
    IconComponent,
    NgTemplateOutlet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './chip.component.html',
  styleUrl: './chip.component.less',
})
export class ChipComponent {
  public readonly tone = input<Tone>('neutral');
  public readonly icon = input<IconName | null>(null);
  public readonly interactive = input<boolean>(false);
  public readonly pressed = input<boolean | null>(null);
  public readonly disabled = input<boolean>(false);
}
