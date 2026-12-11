import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TemperatureUnit, Target } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import { HumidityComponent, IconButtonComponent, SpinnerComponent, Tone } from '../../../shared/ui';
import { formatTarget, spokenTarget } from '../room-format';
import {
  arcPath,
  buildScale,
  fractionOfIndex,
  indexFromPoint,
  indexOfTarget,
  pointOnArc,
  stepIndex,
  targetAtIndex,
} from './dial-math';

// IR-03: taps on − / +, arrow keys and wheel steps are sent 1.0 s after the last step.
export const DIAL_DEBOUNCE_MS = 1000;

// IR-06: once shown, "Applying..." stays at least this long, so a quick reply does not blink it on and off.
export const PENDING_MIN_VISIBLE_MS = 600;

const CENTER = 120;
const RADIUS = 100;
// Touch target around the thumb; matches .thumb-hit in the stylesheet.
const THUMB_HIT_PX = 48;
const DEAD_ZONE_PX = 20;

// The room's one primary control (S-02). A named slider whose positions are Off, then the room minimum to maximum in
// 0.5 °C steps (IR-04, IR-05). Dragging shows a candidate and sends nothing until release (IR-02); − / + , keys and
// wheel are debounced (IR-03). The component only reports the committed value: sending, optimism and rollback belong
// to the page (IR-06, IR-07). It sends nothing while disabled (IR-08).
@Component({
  selector: 'hw-temperature-dial',
  imports: [
    HumidityComponent,
    IconButtonComponent,
    SpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './temperature-dial.component.html',
  styleUrl: './temperature-dial.component.less',
})
export class TemperatureDialComponent {
  private readonly _destroyRef = inject(DestroyRef);
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _hideTimer: ReturnType<typeof setTimeout> | null = null;
  private _shownAt = 0;
  private _dragging = false;

  protected readonly s = inject(STRINGS);

  // The room name, used only as text (TC-05).
  public readonly name = input.required<string>();
  // The target to show: the optimistic or server target. null = unknown.
  public readonly value = input.required<Target | null>();
  public readonly min = input.required<number>();
  public readonly max = input.required<number>();
  public readonly unit = input<TemperatureUnit>('°C');
  // Status for the slider's value text, for example "Manual · until 22:00" (IR-21).
  public readonly statusText = input<string | null>(null);
  public readonly disabled = input<boolean>(false);
  // The tone of the command in flight (RoomCommandService.pendingTone), or null: the dial shows "Applying..." with a
  // spinner in a dulled version of that tone, and stays usable — a newer value replaces the one being sent (IR-06, IR-07).
  public readonly pendingTone = input<Tone | null>(null);
  public readonly tone = input<Tone>('neutral');
  // Heating (current below target): the arc and the target take the warm colours.
  public readonly heating = input<boolean>(false);
  // Small label above the target ("Set to", "Boost"); empty hides it.
  public readonly centreLabel = input<string>('');
  // The current reading under the target ("21.6° now"), the humidity beside it, and whether the reading is old.
  public readonly currentText = input<string>('');
  public readonly humidity = input<number | null>(null);
  public readonly readingStale = input<boolean>(false);
  public readonly debounceMs = input<number>(DIAL_DEBOUNCE_MS);

  // Emitted once per interaction: on release, or after the debounce.
  public readonly committed = output<Target>();

  private readonly _candidate = signal<number | null>(null);
  // The pending tone as shown: it follows pendingTone at once but is held for PENDING_MIN_VISIBLE_MS once shown.
  private readonly _shownPendingTone = signal<Tone | null>(null);

  protected readonly applyingTone = this._shownPendingTone.asReadonly();
  protected readonly applying = computed(() => this._shownPendingTone() !== null);

  protected readonly scale = computed(() => buildScale(this.min(), this.max(), this.unit()));
  protected readonly currentIndex = computed(() => indexOfTarget(this.scale(), this.value()));
  protected readonly shownIndex = computed(() => this._candidate() ?? this.currentIndex());
  protected readonly shownTarget = computed<Target | null>(() =>
    this.value() === null && this._candidate() === null ? null : targetAtIndex(this.scale(), this.shownIndex()),
  );
  protected readonly isCandidate = computed(() => this._candidate() !== null);
  protected readonly maxIndex = computed(() => this.scale().values.length);
  protected readonly display = computed(() =>
    formatTarget(this.shownTarget(), this.unit(), this.s, this.unit() === '°F' ? 'trim' : 'fixed'),
  );
  protected readonly label = computed(() => this.s.room.targetLabel(this.name()));
  protected readonly valueText = computed(() => {
    const spoken = spokenTarget(this.shownTarget(), this.unit(), this.s);
    const status = this.statusText();
    return status === null ? spoken : `${spoken}, ${status}`;
  });
  protected readonly fraction = computed(() => fractionOfIndex(this.scale(), this.shownIndex()));
  protected readonly trackPath = arcPath(CENTER, RADIUS, 0, 1);
  protected readonly valuePath = computed(() => {
    const fraction = this.fraction();
    return fraction <= 0 ? '' : arcPath(CENTER, RADIUS, 0, fraction);
  });
  protected readonly thumb = computed(() => pointOnArc(CENTER, RADIUS, this.fraction()));
  protected readonly isOff = computed(() => this.shownTarget() === 'off');
  protected readonly nowText = computed(() => this.s.room.nowReading(this.currentText()));
  protected readonly canDecrease = computed(() => !this.disabled() && this.shownIndex() > 0);
  protected readonly canIncrease = computed(() => !this.disabled() && this.shownIndex() < this.maxIndex());

  constructor() {
    // IR-08: a half-made change is dropped when controls stop being live, never sent late.
    effect(() => {
      if (this.disabled())
        untracked(() => this.discard());
    });
    effect(() => {
      const tone = this.pendingTone();
      untracked(() => this.followPending(tone));
    });
    this._destroyRef.onDestroy(() => {
      this.clearTimer();
      this.clearHideTimer();
    });
  }

  // − / + buttons (IR-03).
  protected step(delta: number): void {
    if (this.disabled())
      return;

    const next = stepIndex(this.scale(), this.shownIndex(), delta);
    if (next === this.shownIndex())
      return;

    this._candidate.set(next);
    this.restartTimer();
  }

  protected handleKeydown(event: KeyboardEvent): void {
    if (this.disabled())
      return;

    const scale = this.scale();
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        this.step(1);
        break;
      case 'ArrowDown':
      case 'ArrowLeft':
        this.step(-1);
        break;
      case 'PageUp':
        this.step(2);
        break;
      case 'PageDown':
        this.step(-2);
        break;
      case 'Home':
        this.jumpTo(1);
        break;
      case 'End':
        this.jumpTo(scale.values.length);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  // Mouse-wheel steps while the dial has focus (IR-03); the page keeps scrolling otherwise.
  protected handleWheel(event: WheelEvent): void {
    if (this.disabled() || event.deltaY === 0 || !this.hasFocus(event))
      return;

    this.step(event.deltaY < 0 ? 1 : -1);
    event.preventDefault();
  }

  protected handlePointerDown(event: PointerEvent): void {
    if (this.disabled() || (event.button !== undefined && event.button > 0))
      return;

    // Touch and pen only adjust when the gesture starts on the thumb; anywhere else the page scrolls and a tap
    // changes nothing. A mouse press still sets the value where it lands.
    const direct = event.pointerType === 'touch' || event.pointerType === 'pen';
    if (direct && !this.isOnThumb(event))
      return;

    this._dragging = true;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    this.clearTimer();
    if (!direct)
      this.moveTo(event);
  }

  protected handlePointerMove(event: PointerEvent): void {
    if (this._dragging)
      this.moveTo(event);
  }

  // IR-02: the value is sent on release.
  protected handlePointerUp(event: PointerEvent): void {
    if (!this._dragging)
      return;

    this._dragging = false;
    this.moveTo(event);
    this.commit();
  }

  protected handlePointerCancel(): void {
    if (!this._dragging)
      return;

    this._dragging = false;
    this.discard();
  }

  private followPending(tone: Tone | null): void {
    if (tone !== null) {
      this.clearHideTimer();
      if (this._shownPendingTone() === null)
        this._shownAt = Date.now();

      this._shownPendingTone.set(tone);
      return;
    }

    if (this._shownPendingTone() === null || this._hideTimer !== null)
      return;

    const remaining = PENDING_MIN_VISIBLE_MS - (Date.now() - this._shownAt);
    if (remaining <= 0) {
      this._shownPendingTone.set(null);
      return;
    }

    this._hideTimer = setTimeout(() => {
      this._hideTimer = null;
      this._shownPendingTone.set(null);
    }, remaining);
  }

  private clearHideTimer(): void {
    if (this._hideTimer !== null) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }
  }

  private hasFocus(event: Event): boolean {
    const dial = event.currentTarget as HTMLElement;
    return dial.ownerDocument.activeElement === dial;
  }

  // The thumb hit area is THUMB_HIT_PX square (a 48 px target), centred on the thumb.
  private isOnThumb(event: PointerEvent): boolean {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const scale = rect.width / (CENTER * 2);
    const thumb = this.thumb();
    const dx = event.clientX - (rect.left + thumb.x * scale);
    const dy = event.clientY - (rect.top + thumb.y * scale);
    return Math.abs(dx) <= THUMB_HIT_PX / 2 && Math.abs(dy) <= THUMB_HIT_PX / 2;
  }

  private moveTo(event: PointerEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    // A dead zone in the middle: the centre of the dial is not part of the arc.
    if (dx * dx + dy * dy < DEAD_ZONE_PX * DEAD_ZONE_PX)
      return;

    this._candidate.set(indexFromPoint(this.scale(), dx, dy));
  }

  private jumpTo(index: number): void {
    if (index === this.shownIndex())
      return;

    this._candidate.set(index);
    this.restartTimer();
  }

  private restartTimer(): void {
    this.clearTimer();
    this._timer = setTimeout(() => this.commit(), this.debounceMs());
  }

  private clearTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  private discard(): void {
    this.clearTimer();
    this._dragging = false;
    this._candidate.set(null);
  }

  // Sends the candidate unless it is the value that is already shown: a change that nets out to nothing creates no
  // override.
  private commit(): void {
    this.clearTimer();
    const candidate = this._candidate();
    this._candidate.set(null);
    if (candidate === null || this.disabled() || candidate === this.currentIndex())
      return;

    this.committed.emit(targetAtIndex(this.scale(), candidate));
  }
}
