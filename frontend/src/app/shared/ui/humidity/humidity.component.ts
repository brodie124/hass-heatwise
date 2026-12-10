import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { IconComponent } from '../icon/icon.component';

// Humidity readout: a 13 px droplet in the humidity colour, then the value ("48%") in tertiary. No word "humidity" in the
// visible text; the screen-reader name is "48 percent humidity".
@Component({
  selector: 'hw-humidity',
  imports: [
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span
      class="readout"
      role="img"
      [attr.aria-label]="label()"
    >
      <hw-icon name="droplet" />
      <span aria-hidden="true">{{ value() }}{{ strings.humiditySuffix }}</span>
    </span>
  `,
  styleUrl: './humidity.component.less',
})
export class HumidityComponent {
  protected readonly strings = inject(STRINGS).kit;

  // Relative humidity in percent.
  public readonly value = input.required<number>();

  protected readonly label = computed(() => this.strings.humidity(this.value()));
}
