import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { STRINGS, Strings } from '../../../core/strings/strings';
import { Tone } from '../ui-types';

export type ReadoutTarget = number | 'off' | null;
export type ReadoutUnit = '°C' | '°F';

// One display value: `23.5` becomes "23.5", °F is rounded to whole degrees (IR-04, IR-15).
function formatNumber(value: number, unit: ReadoutUnit, fixed: boolean): string {
  if (unit === '°F')
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: fixed ? 1 : 0 }).format(value);

  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: fixed ? 1 : 0,
    maximumFractionDigits: 1,
  }).format(value);
}

// The text the readout shows for the current temperature ("21.4°" or "—") and for the target ("24°", "Off"), also for a
// parent that has to put the visible text into its own accessible name (WCAG 2.5.3 Label in Name, axe
// label-content-name-mismatch): a tile's name starts with exactly what the tile shows.
export function readoutCurrentText(value: number | null, unit: ReadoutUnit, s: Strings): string {
  return value === null ? s.common.unknownTemperature : `${formatNumber(value, unit, true)}°`;
}

export function readoutTargetText(target: ReadoutTarget | undefined, unit: ReadoutUnit, s: Strings): string | null {
  if (target === null || target === undefined)
    return null;

  return target === 'off' ? s.common.off : `${formatNumber(target, unit, false)}°`;
}

// Current temperature (large) and target (smaller, bold) on one baseline: "21.4° 24°" (design decision; the angle
// brackets of the request are delimiters, not text). Values are shown as the server reports them (IR-01); `unit` is
// the server's unit symbol (IR-15) and decides rounding and the spoken form ("Current 21.4°C, target 24°C").
// The tone colours the current temperature with the solid state colour; the target stays in text colour for contrast.
// Inside `hw-tile` the tone is inherited from `--hw-tone`, so `tone` is only needed standalone. One accessible name
// for the pair (IR-21); the visible text is hidden from assistive technology so it is not read twice.
@Component({
  selector: 'hw-temperature-readout',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './temperature-readout.component.html',
  styleUrl: './temperature-readout.component.less',
  host: {
    '[attr.data-tone]': 'tone()',
  },
})
export class TemperatureReadoutComponent {
  protected readonly s = inject(STRINGS);

  public readonly current = input<number | null>(null);
  // A number, 'off' (shown as "Off"), or null/omitted for no target (nothing is shown for it).
  public readonly target = input<ReadoutTarget | undefined>(null);
  public readonly unit = input<ReadoutUnit>('°C');
  public readonly tone = input<Tone | null>(null);
  // A reading that is no longer fresh is dimmed (05 § Per-room states); the owner of the data says why in text (IR-23).
  public readonly stale = input<boolean>(false);

  protected readonly currentText = computed(() => readoutCurrentText(this.current(), this.unit(), this.s));
  protected readonly targetText = computed<string | null>(() => readoutTargetText(this.target(), this.unit(), this.s));

  protected readonly label = computed(() => {
    const current = this.current();
    const target = this.target();
    const spokenCurrent =
      current === null ? this.s.kit.readoutUnknown : `${formatNumber(current, this.unit(), true)}${this.unit()}`;
    if (target === null || target === undefined)
      return this.s.kit.readoutCurrent(spokenCurrent);

    const spokenTarget = target === 'off' ? this.s.common.off : `${formatNumber(target, this.unit(), false)}${this.unit()}`;
    return this.s.kit.readoutCurrentAndTarget(spokenCurrent, spokenTarget);
  });
}
