import { Injectable, InjectionToken, inject } from '@angular/core';
import { Target, Weekday } from '../../../core/api/models/common';
import { STRINGS } from '../../../core/strings/strings';
import { DAY_MINUTES, firstWeekday, orderedWeekdays, weekdayIndex } from './time';

// The locale used for time format, weekday names and first weekday (IR-17: follows the browser). A token so tests
// and a later translation can set it.
export const SCHEDULE_LOCALE = new InjectionToken<string>('SCHEDULE_LOCALE', {
  providedIn: 'root',
  factory: () => (typeof navigator === 'undefined' ? 'en-GB' : navigator.language || 'en-GB'),
});

// Display helpers shared by the strips, the sheets and the page: time of day, target, weekday names (IR-15, IR-17).
@Injectable({ providedIn: 'root' })
export class ScheduleFormatService {
  private readonly _s = inject(STRINGS);

  public readonly locale = inject(SCHEDULE_LOCALE);

  private readonly _probe = new Intl.DateTimeFormat(this.locale, { hour: 'numeric' }).resolvedOptions();
  // 24-hour locales print two digits ("06:30", like the wire format); 12-hour locales print "6:30 AM".
  private readonly _timeFormat = new Intl.DateTimeFormat(this.locale, {
    hour: this._probe.hour12 === true ? 'numeric' : '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
  private readonly _numberFormat = new Intl.NumberFormat(this.locale, { maximumFractionDigits: 1 });

  public readonly is12Hour: boolean = this._probe.hour12 === true;
  public readonly firstDay: Weekday = firstWeekday(this.locale);
  public readonly weekdays: readonly Weekday[] = orderedWeekdays(this.firstDay);

  // 24:00 is the end of the day: shown as "24:00" in 24-hour locales and "12:00 AM" otherwise.
  public time(minutes: number): string {
    if (minutes >= DAY_MINUTES && !this.is12Hour)
      return '24:00';

    const date = new Date(Date.UTC(1970, 0, 1, 0, minutes % DAY_MINUTES));
    return this._timeFormat.format(date);
  }

  // "19.5°" or "Off": the schedule target as it is printed on a block (IR-23: the number is always there).
  public target(target: Target): string {
    return target === 'off' ? this._s.common.off : `${this._numberFormat.format(target)}°`;
  }

  // Same with the unit, for the block sheet and screen readers: "19.5 °C".
  public targetWithUnit(target: Target, unit: string): string {
    return target === 'off' ? this._s.common.off : `${this._numberFormat.format(target)} ${unit}`;
  }

  public dayLong(day: Weekday): string {
    return this.dayName(day, 'long');
  }

  public dayShort(day: Weekday): string {
    return this.dayName(day, 'short');
  }

  public dayNarrow(day: Weekday): string {
    return this.dayName(day, 'narrow');
  }

  private dayName(day: Weekday, width: 'long' | 'short' | 'narrow'): string {
    // 2024-01-01 is a Monday.
    const date = new Date(Date.UTC(2024, 0, 1 + weekdayIndex(day)));
    return new Intl.DateTimeFormat(this.locale, { weekday: width, timeZone: 'UTC' }).format(date);
  }

}
