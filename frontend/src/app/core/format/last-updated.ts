import { Strings } from '../strings/strings';

// ST-03 "Last updated 14:32" (same day, locale 12/24 h per IR-17) or "2 days ago".
export function formatLastUpdated(at: number, now: number, strings: Strings['shell'], locale?: string): string {
  const elapsed = Math.max(0, now - at);
  const minutes = Math.floor(elapsed / 60_000);
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  if (sameDay) {
    return new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return strings.hoursAgo(Math.max(1, hours));
  }
  return strings.daysAgo(Math.floor(hours / 24));
}
