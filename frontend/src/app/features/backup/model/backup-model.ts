import { ApiError } from '../../../core/api/api-error';
import { ImportSummary } from '../../../core/api/models/config';
import { Strings } from '../../../core/strings/strings';

// 10 IM-2: "size limit (for example 1 MiB)". The UI checks it before reading the file.
export const MAX_IMPORT_BYTES = 1024 * 1024;

// `heatwise-export-YYYY-MM-DD.json` (05 § S-09). The date is HA's local date (IR-16), so it matches the
// `exported_at` day the household sees in Home Assistant.
export function exportDate(now: Date, timeZone: string | null): string {
  const format = (zone: string | undefined): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  try {
    return format(timeZone ?? undefined);
  } catch {
    // An unknown zone name: use the device's own.
    return format(undefined);
  }
}

// Hands the export to the browser as a download. The document only exists in memory: it is never written to
// IndexedDB, localStorage or any cache (05 offline-cache rule: "export files are never cached"), and the object URL
// is revoked right after the click.
export function downloadJson(doc: Document, fileName: string, data: unknown): void {
  const blob = new Blob([
    JSON.stringify(data, null, 2),
  ], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.hidden = true;
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function')
    return file.text();

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// --- summary (10 IM-10: rooms added / updated / disabled, entities re-mapped, fields ignored) -----------------------
// 04 types the summary as an open object, so it is rendered generically: numbers, text, flags, lists and nested
// groups, as plain text (IM-7: the file and its names are untrusted input, never HTML).

export interface SummaryLine {
  label: string;
  value: string;
}

const MAX_DEPTH = 3;

function humanise(key: string): string {
  const text = key.replace(/[_-]+/g, ' ').trim();
  return text.length === 0 ? key : text.charAt(0).toUpperCase() + text.slice(1);
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function primitiveText(value: string | number | boolean, s: Strings['backup']): string {
  if (typeof value === 'boolean')
    return value ? s.summaryYes : s.summaryNo;

  return String(value);
}

export function summaryLines(summary: ImportSummary, s: Strings['backup'], prefix = '', depth = 0): SummaryLine[] {
  const lines: SummaryLine[] = [];
  for (const [
    key,
    value,
  ] of Object.entries(summary)) {
    const name = s.summaryLabels[key] ?? humanise(key);
    const label = prefix === '' ? name : `${prefix}: ${name}`;
    if (isPrimitive(value)) {
      lines.push({ label, value: primitiveText(value, s) });
    } else if (Array.isArray(value)) {
      const items: unknown[] = value;
      const text =
        items.length > 0 && items.every(isPrimitive)
          ? items.map(item => primitiveText(item, s)).join(', ')
          : String(items.length);
      lines.push({ label, value: text });
    } else if (isPlainObject(value)) {
      if (depth + 1 < MAX_DEPTH)
        lines.push(...summaryLines(value, s, label, depth + 1));
      else
        lines.push({ label, value: JSON.stringify(value) });
    }
  }

  return lines;
}

// --- violations (04: `import_invalid` carries data.violations[]; the item shape is only specified as `rule`) -------

export function describeViolation(violation: unknown): string {
  if (isPrimitive(violation))
    return String(violation);

  if (!isPlainObject(violation))
    return '';

  const rule = typeof violation['rule'] === 'string' ? violation['rule'] : '';
  const details = Object.entries(violation)
    .filter(([
      key,
      value,
    ]) => key !== 'rule' && isPrimitive(value))
    .map(([
      key,
      value,
    ]) => `${key}: ${String(value)}`);
  if (rule === '')
    return details.join(', ');

  return details.length === 0 ? rule : `${rule} (${details.join(', ')})`;
}

export function importViolationLines(error: ApiError): string[] {
  const raw = error.data?.['violations'];
  if (!Array.isArray(raw))
    return [];

  return (raw as unknown[]).map(item => describeViolation(item)).filter(line => line !== '');
}
