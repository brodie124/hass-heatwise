import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';

export interface SliderTick {
  // Stop index the tick sits on.
  index: number;
  // Short text under the track; null draws only the tick mark.
  label: string | null;
  // Which side of the tick the label hangs from, so labels near the ends do not collide.
  align?: 'center' | 'end';
  // Second label row, for stops that sit too close to share one.
  row?: 0 | 1;
}

interface PlacedTick extends SliderTick {
  fraction: number;
}

// A horizontal slider over a fixed list of stops (index 0..max). It is a native range input, so arrows, Home/End and
// PageUp/PageDown work and `aria-valuetext` carries the readout; the caller decides what each index means.
@Component({
  selector: 'hw-stepped-slider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="slider">
      <input
        type="range"
        min="0"
        step="1"
        [attr.max]="max()"
        [value]="value()"
        [disabled]="disabled()"
        [attr.aria-label]="label()"
        [attr.aria-valuetext]="valueText()"
        [style.--hw-slider-fill]="fill()"
        (input)="onInput($event)"
      />
      <div
        class="ticks"
        aria-hidden="true"
      >
        @for (tick of placed(); track tick.index) {
          <span
            class="tick"
            [style.--hw-tick-pos]="tick.fraction"
          ></span>
          @if (tick.label !== null) {
            <span
              class="tick-label"
              [class.end]="tick.align === 'end'"
              [class.row2]="tick.row === 1"
              [style.--hw-tick-pos]="tick.fraction"
            >
              {{ tick.label }}
            </span>
          }
        }
      </div>
    </div>
  `,
  styleUrl: './stepped-slider.component.less',
})
export class SteppedSliderComponent {
  // Accessible name; the readout is `valueText`.
  public readonly label = input.required<string>();
  public readonly valueText = input.required<string>();
  // Highest stop index.
  public readonly max = input.required<number>();
  public readonly ticks = input<SliderTick[]>([]);
  public readonly disabled = input<boolean>(false);

  public readonly value = model<number>(0);

  protected readonly fill = computed(() => (this.max() > 0 ? this.value() / this.max() : 0));
  protected readonly placed = computed<PlacedTick[]>(() => {
    const max = this.max();
    return this.ticks().map(tick => ({ ...tick, fraction: max > 0 ? tick.index / max : 0 }));
  });

  protected onInput(event: Event): void {
    // The native control already clamps to min/max.
    const next = Number((event.target as HTMLInputElement).value);
    if (Number.isInteger(next) && next >= 0)
      this.value.set(next);
  }
}
