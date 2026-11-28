import { InjectionToken } from '@angular/core';
import { EN_STRINGS } from './en/en';

export type Strings = typeof EN_STRINGS;

// IR-18 / FR-531: every user-facing string lives in ./en/*.ts and is read through this token
// (`protected readonly s = inject(STRINGS);` then `{{ s.section.key }}` or `s.section.fn(arg)`).
// A translation is another object of the same `Strings` shape provided for this token.
export const STRINGS = new InjectionToken<Strings>('hw.strings', {
  providedIn: 'root',
  factory: () => EN_STRINGS,
});
