// Shared helpers of the sheet specs (a fake page that runs the sheet's edits, DOM lookups).
import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BlockSheetData } from './block-sheet/block-sheet.component';
import { PeriodEdit } from './model/period-ops';
import { Period } from './model/periods';

export async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

export const sheet = (): HTMLElement => document.querySelector<HTMLElement>('.cdk-dialog-container') as HTMLElement;
export const button = (label: string): HTMLButtonElement =>
  sheet().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) as HTMLButtonElement;
export const buttonByText = (text: string): HTMLButtonElement | undefined =>
  Array.from(sheet().querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === text);

export const PERIODS: Period[] = [
  { start: 360, end: 480, target: 18, respectPresence: true },
  { start: 480, end: 1020, target: 21, respectPresence: true },
  { start: 1080, end: 1320, target: 19, respectPresence: false },
];

// A fake page: holds the periods and selection and runs the sheet's edits like the real page does.
export class FakePage {
  public readonly periods = signal<readonly Period[]>(PERIODS);
  public readonly index = signal<number | null>(1);
  public readonly applied: string[] = [];

  public readonly apply = (edit: (periods: readonly Period[]) => PeriodEdit | null): boolean => {
    const result = edit(this.periods());
    if (result === null)
      return false;

    this.periods.set(result.periods);
    this.index.set(result.index);
    this.applied.push('edit');
    return true;
  };

  public data(extra: Partial<BlockSheetData> = {}): BlockSheetData {
    return {
      periods: this.periods,
      index: this.index,
      apply: this.apply,
      min: 5,
      max: 25,
      unit: '°C',
      ...extra,
    };
  }
}

