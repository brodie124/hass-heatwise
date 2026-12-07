// Clock time for the duration readout: always 12-hour with AM/PM ("9:17 PM"), in HA's time zone, and the weekday
// only when the moment falls on a different day from `now` ("Tue 9:17 AM").
function zoneOptions(timeZone: string | null): { timeZone?: string } {
  if (timeZone === null)
    return {};

  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return { timeZone };
  } catch {
    return {};
  }
}

function dayKey(date: Date, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', ...zoneOptions(timeZone) }).format(date);
}

export function formatReadoutTime(iso: string, now: number, timeZone: string | null): string {
  const date = new Date(iso);
  const zone = zoneOptions(timeZone);
  // Newer ICU puts a narrow no-break space before AM/PM; a plain space reads and compares the same everywhere.
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, ...zone })
    .format(date)
    .replace(/\u202f/g, ' ');
  if (dayKey(date, timeZone) === dayKey(new Date(now), timeZone))
    return clock;

  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', ...zone }).format(date);
  return `${weekday} ${clock}`;
}
