import { Directive, ElementRef, Renderer2, computed, effect, inject, input } from '@angular/core';
import { STRINGS } from '../../../core/strings/strings';
import { Tone } from '../ui-types';

// `[hwPending]="tone"`: a tone, `true` (or the bare attribute) for a neutral look, `false`/null/undefined for off.
export type PendingValue = Tone | boolean | '' | null | undefined;

// IR-06 / IR-23 / IR-24: marks any element as "a command is in flight, heading to this state". It renders a
// pulsating, dulled version of the target state's colour (tint and accent, see styles/_pending.less), sets
// `aria-busy`, and adds a "Sending…" label that is visually hidden normally and shown small under
// `prefers-reduced-motion: reduce`, where there is no animation but a static dulled style with a dashed outline
// (never colour alone). It styles nothing else: layout and the element's own look are untouched.
//
//   <div [hwPending]="commands.pendingTone(roomId)">…</div>   <!-- Tone | null from RoomCommandService -->
//   <hw-tile [pending]="…">…</hw-tile>                         <!-- the tile exposes the same input -->
//
// The CSS custom properties `--hw-pending-color` (dulled state colour), `--hw-pending-tint` (pulsing background
// colour) and `--hw-pending-mix` are available to the element's own styles, e.g. the dial arc.
@Directive({
  selector: '[hwPending]',
  host: {
    '[class.hw-pending]': 'active()',
    '[attr.data-pending-tone]': 'tone()',
    '[attr.aria-busy]': 'active() ? "true" : null',
  },
})
export class PendingDirective {
  private readonly _element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _renderer = inject(Renderer2);
  private readonly _strings = inject(STRINGS);

  public readonly hwPending = input<PendingValue>(null);

  public readonly active = computed(() => {
    const value = this.hwPending();
    return value === true || typeof value === 'string';
  });

  protected readonly tone = computed<Tone | null>(() => {
    const value = this.hwPending();
    if (!this.active())
      return null;

    return typeof value === 'string' && value !== '' ? value : 'neutral';
  });

  constructor() {
    let label: HTMLElement | null = null;
    effect(() => {
      const active = this.active();
      if (active && label === null) {
        label = this._renderer.createElement('span') as HTMLElement;
        this._renderer.addClass(label, 'hw-pending-label');
        this._renderer.appendChild(label, this._renderer.createText(this._strings.kit.sending));
        this._renderer.appendChild(this._element.nativeElement, label);
      } else if (!active && label !== null) {
        this._renderer.removeChild(this._element.nativeElement, label);
        label = null;
      }
    });
  }
}
