import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';

export interface SliderTick {
  // Stop index the tick sits on.
  index: number;
  // Track position (0..1) that overrides the stop's own, for marks that sit between stops (a divider).
  fraction?: number;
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
        [max]="range()"
        [value]="rawValue()"
        [disabled]="disabled()"
        [attr.aria-label]="label()"
        [attr.aria-valuetext]="valueText()"
        [style.--hw-slider-fill]="fill()"
        (input)="onInput($event)"
        (keydown)="onKeydown($event)"
      />
      <div
        class="ticks"
        aria-hidden="true"
      >
        @for (tick of placed(); track $index) {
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
  // Optional track position (0..1, ascending) of each stop. Without it the stops are evenly spaced. With it the
  // native range runs in 0..RESOLUTION, a drag snaps to the nearest stop and the keys step stop by stop.
  public readonly positions = input<readonly number[] | null>(null);
  public readonly disabled = input<boolean>(false);

  public readonly value = model<number>(0);

  protected readonly range = computed(() => (this.positions() === null ? this.max() : RESOLUTION));
  protected readonly fraction = computed(() => this.fractionOf(this.value()));
  protected readonly rawValue = computed(() =>
    this.positions() === null ? this.value() : this.fraction() * RESOLUTION,
  );
  protected readonly fill = computed(() => this.fraction());
  protected readonly placed = computed<PlacedTick[]>(() =>
    this.ticks().map(tick => ({ ...tick, fraction: tick.fraction ?? this.fractionOf(tick.index) })),
  );

  protected onInput(event: Event): void {
    const control = event.target as HTMLInputElement;
    const raw = Number(control.value);
    const positions = this.positions();
    if (positions === null) {
      // The native control already clamps to min/max.
      if (Number.isInteger(raw) && raw >= 0)
        this.value.set(raw);

      return;
    }

    const next = nearestStop(positions, raw / RESOLUTION);
    this.value.set(next);
    // Snap the thumb to the stop it landed on.
    control.value = String(positions[next] * RESOLUTION);
  }

  // Weighted stops: the native step no longer maps 1:1 to a stop, so the keys move by stop here.
  protected onKeydown(event: KeyboardEvent): void {
    if (this.positions() === null || this.disabled())
      return;

    const last = this.max();
    const current = this.value();
    const target = KEY_TARGETS[event.key]?.(current, last);
    if (target === undefined)
      return;

    event.preventDefault();
    this.value.set(Math.min(Math.max(target, 0), last));
  }

  private fractionOf(index: number): number {
    const positions = this.positions();
    if (positions !== null)
      return positions[Math.min(Math.max(index, 0), positions.length - 1)] ?? 0;

    return this.max() > 0 ? index / this.max() : 0;
  }
}

const RESOLUTION = 1000;
const PAGE = 5;

const KEY_TARGETS: Record<string, (current: number, last: number) => number> = {
  ArrowRight: current => current + 1,
  ArrowUp: current => current + 1,
  ArrowLeft: current => current - 1,
  ArrowDown: current => current - 1,
  PageUp: current => current + PAGE,
  PageDown: current => current - PAGE,
  Home: () => 0,
  End: (_current, last) => last,
};

// Index of the stop whose position is closest to `fraction`.
export function nearestStop(positions: readonly number[], fraction: number): number {
  let best = 0;
  for (let i = 1; i < positions.length; i++) {
    if (Math.abs(positions[i] - fraction) < Math.abs(positions[best] - fraction))
      best = i;
  }

  return best;
}
