/** Documented findings that stay open (coverage/a11y.md). Each is matched by rule and element; nothing else is tolerated. */
import type { KnownFinding } from './probe';

/**
 * UX-1 (coverage/schedule.md) vs IR-20: a block of the day strip narrower than about 75 px (a block of under 3 hours at 360 px,
 * 1.5 hours on a desktop strip) is partly covered by the 44 px hit areas of its two boundary handles, which IR-20 asks for.
 * axe's target-size (WCAG 2.5.8, 24 px) therefore reports the covered block button. The block stays reachable through the
 * Blocks list under the strip (a different control on the same page that meets the criterion: the 2.5.8 "equivalent"
 * exception, which axe cannot see). Shrinking the handles would break IR-20 for the handles; design decision needed.
 */
export const STRIP_BLOCK_UNDER_HANDLES: KnownFinding = {
  rule: 'target-size',
  target: /\.segment:nth-child\(\d+\)[^|]*\| <button[^>]*aria-label=\"\d\d:\d\d to \d\d:\d\d|button\[(_ngcontent-ng-c\d+="")?\]:nth-child\(\d+\)|button\[aria-label="\d\d:\d\d to \d\d:\d\d, [^"]*"\]/,
  reason: 'UX-1: a narrow strip block is covered by the 44 px boundary handles; equivalent control: the Blocks list',
};

/**
 * A11Y-OPEN-7 (coverage/a11y.md), the only contrast finding of the redesign still open: the target temperature in the period
 * sheet is drawn in its band colour (design: Eco #e8896c in the light theme), which measures 2.26:1 on the sheet's #f4f1ec. Changing
 * the band colours or the numeral's colour is a design decision. Scoped to the sheet's live temperature readout; nothing else.
 */
export const PERIOD_SHEET_BAND_TEMPERATURE: KnownFinding = {
  rule: 'color-contrast',
  target: /^\.temperature\[aria-live="polite"\]/,
  reason: 'A11Y-OPEN-7: the period sheet draws its target temperature in the band colour (2.26:1 in the light theme); design decision needed',
};
